import { DELIVERY_UNCERTAIN, OutboxError } from '@adonis-outbox/core'
import type {
  DeliveryPatch,
  DeliveryRecipientPatch,
  DeliveryRecipientStatus,
  DeliveryStatus,
  DeliveryStore,
} from '@adonis-outbox/core'
import { and, asc, eq, exists, inArray, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { DrizzleDatabase } from './adapter.js'
import { statusColumn } from './delivery_definition.js'
import type {
  DrizzleDeliveryDefinition,
  DrizzleDeliveryRecipientTable,
  DrizzleDeliveryTable,
} from './delivery_definition.js'
import type { InferDrizzleTransaction } from './types.js'

/** A time that names no offset. Drizzle writes it in UTC. */
const WITHOUT_OFFSET = /\d\d:\d\d:\d\d(?:\.\d+)?$/u

/** A column in string mode gives a text, and the runner compares dates. */
const toDate = (value: Date | string | null) => {
  if (value === null) {
    return null
  }

  const text = String(value)

  return new Date(WITHOUT_OFFSET.test(text) ? `${text}Z` : value)
}

const attemptCountOf = (column: AnyPgColumn, attemptCount: DeliveryPatch['attemptCount']) =>
  attemptCount === 'increment' ? sql`${column} + 1` : attemptCount

/** Reads the name a table gives to a status. */
const createStatusReader = (statuses: DrizzleDeliveryDefinition['statuses']) => {
  // SAFETY: the keys of `statuses` are delivery statuses: its type allows no other.
  const names = Object.entries(statuses) as [DeliveryStatus, string | undefined][]
  const statusOf = new Map(names.map(([status, name]) => [name, status]))

  return (name: string): DeliveryStatus => {
    const status = statusOf.get(name)

    if (!status) {
      throw new OutboxError(`A delivery has the status ${name}, which its definition leaves out.`, {
        code: 'E_OUTBOX_DELIVERY_STATUS',
      })
    }

    return status
  }
}

const createDeliveries = (input: {
  db: DrizzleDatabase
  definition: DrizzleDeliveryDefinition
}) => {
  const { db } = input
  const { statuses, table } = input.definition
  const readStatus = createStatusReader(statuses)
  const statusName = table.deliveryStatus ? 'deliveryStatus' : 'status'

  const matching = ({ claimToken, id }: { id: string; claimToken?: string }) =>
    and(eq(table.id, id), claimToken === undefined ? undefined : eq(table.claimToken, claimToken))

  /** Drizzle skips an `undefined` value, and a column the table does not have. */
  const valuesOf = ({ attemptCount, status, ...columns }: DeliveryPatch): any => ({
    ...columns,
    attemptCount: attemptCountOf(table.attemptCount, attemptCount),
    [statusName]: status && statuses[status],
  })

  return {
    async lockDelivery(tx, delivery) {
      const [row]: any[] = await tx
        .select({
          status: statusColumn(table),
          claimExpiresAt: table.claimExpiresAt,
          lastError: table.lastError,
          plannedAt: table.plannedAt ?? sql`null`,
        })
        .from(table)
        .where(matching(delivery))
        .for('update')

      return row
        ? {
            status: readStatus(row.status),
            claimExpiresAt: toDate(row.claimExpiresAt),
            lastError: row.lastError,
            plannedAt: table.plannedAt ? toDate(row.plannedAt) : undefined,
          }
        : null
    },

    async updateDelivery({ patch, ...delivery }, tx = db) {
      const updated = await tx
        .update(table)
        .set(valuesOf(patch))
        .where(matching(delivery))
        .returning({ id: table.id })

      return updated.length > 0
    },
  } satisfies Partial<DeliveryStore<DrizzleDatabase>>
}

const createRecipients = (input: {
  db: DrizzleDatabase
  deliveries: DrizzleDeliveryTable
  recipients: NonNullable<DrizzleDeliveryDefinition['recipients']>
}) => {
  const { db, deliveries } = input
  const { statuses, table } = input.recipients

  const isOneOf = (wanted: readonly DeliveryRecipientStatus[]) =>
    inArray(
      table.status,
      wanted.map((status) => statuses[status]),
    )

  const isCertain = sql`${table.lastError} is distinct from ${DELIVERY_UNCERTAIN}`

  const valuesOf = ({ attemptCount, status, ...columns }: DeliveryRecipientPatch): any => ({
    ...columns,
    attemptCount: attemptCountOf(table.attemptCount, attemptCount),
    status: status && statuses[status],
  })

  return {
    async findRecipients(tx, { deliveryId, statuses: wanted }) {
      const rows: any[] = await tx
        .select({ id: table.id, lastError: table.lastError })
        .from(table)
        .where(and(eq(table.deliveryId, deliveryId), isOneOf(wanted)))
        .orderBy(asc(table.id))

      return rows
    },

    async updateRecipient(
      { claimToken, deliveryId, excludeUncertain, id, patch, statuses: wanted },
      tx = db,
    ) {
      // The lock makes a run that takes the delivery over wait for this change, or this one for it.
      const claimed = tx
        .select({ held: sql`1` })
        .from(deliveries)
        .where(and(eq(deliveries.id, deliveryId), eq(deliveries.claimToken, claimToken)))
        .for('share')

      const updated = await tx
        .update(table)
        .set(valuesOf(patch))
        .where(
          and(
            eq(table.id, id),
            eq(table.deliveryId, deliveryId),
            wanted && isOneOf(wanted),
            excludeUncertain ? isCertain : undefined,
            exists(claimed),
          ),
        )
        .returning({ id: table.id })

      return updated.length > 0
    },

    async updateRecipients(tx, { deliveryId, excludeUncertain, patch, statuses: wanted }) {
      await tx
        .update(table)
        .set(valuesOf(patch))
        .where(
          and(
            eq(table.deliveryId, deliveryId),
            isOneOf(wanted),
            excludeUncertain ? isCertain : undefined,
          ),
        )
    },
  } satisfies Partial<DeliveryStore<DrizzleDatabase>>
}

const noRecipients = () => {
  throw new OutboxError('This delivery keeps no row for its recipients.', {
    code: 'E_OUTBOX_NO_RECIPIENTS',
  })
}

/**
 * The state of one kind of delivery, in a table of the application. Give it to a `DeliveryRunner`:
 *
 * ```ts
 * const store = createDrizzleDeliveryStore({
 *   db,
 *   definition: { taskKind: 'surveys.send', table: surveyDeliveries, statuses: SURVEY_STATUSES },
 * })
 * const runner = new DeliveryRunner({ store })
 * ```
 */
export const createDrizzleDeliveryStore = <
  TDb extends DrizzleDatabase,
  TTable extends DrizzleDeliveryTable,
  TRecipients extends DrizzleDeliveryRecipientTable,
>(options: {
  db: TDb
  definition: DrizzleDeliveryDefinition<TTable, TRecipients>
}): DeliveryStore<InferDrizzleTransaction<TDb>> => {
  const { db } = options
  const definition: DrizzleDeliveryDefinition = options.definition
  const { recipients } = definition

  return {
    hasRecipients: recipients !== undefined,
    canSkip: definition.statuses.SKIPPED !== undefined,

    async transaction(run) {
      return await db.transaction(run)
    },

    ...createDeliveries({ db, definition }),
    ...(recipients
      ? createRecipients({ db, deliveries: definition.table, recipients })
      : {
          findRecipients: noRecipients,
          updateRecipient: noRecipients,
          updateRecipients: noRecipients,
        }),
  }
}
