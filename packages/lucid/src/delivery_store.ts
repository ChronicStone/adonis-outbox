import {
  DELIVERY_RECIPIENT_STATUSES,
  DELIVERY_STATUSES,
  DELIVERY_UNCERTAIN,
  OutboxError,
} from '@adonis-outbox/core'
import type {
  DeliveryRecipientPatch,
  DeliveryRecipientStatus,
  DeliveryRow,
  DeliveryStatus,
  DeliveryStore,
} from '@adonis-outbox/core'
import { runSql, toDate } from './client.js'
import type { LucidClient, TransactionOf, TransactionSource } from './client.js'
import { columnName } from './naming.js'
import type { ColumnNaming } from './naming.js'
import { joinSql, quoteIdentifier, quoteQualified, rawSql, sql } from './sql.js'
import type { SqlBinding, SqlFragment } from './sql.js'

const DELIVERY_COLUMNS = [
  'id',
  'status',
  'attemptCount',
  'claimToken',
  'claimedAt',
  'claimExpiresAt',
  'lastError',
  'sentAt',
  'updatedAt',
] as const

const RECIPIENT_COLUMNS = [
  'id',
  'deliveryId',
  'status',
  'attemptCount',
  'lastError',
  'sentAt',
  'updatedAt',
] as const

type DeliveryColumn = (typeof DELIVERY_COLUMNS)[number]

type RecipientColumn = (typeof RECIPIENT_COLUMNS)[number]

export interface DeliveryTable {
  table: string
  /** Left out, the `search_path` of the connection applies. */
  schemaName?: string
  /**
   * The columns whose name does not follow `columnNaming`, as they are in the database.
   * `plannedAt` and `skippedAt` are only used when they are named here.
   */
  columns?: Partial<Record<DeliveryColumn | 'plannedAt' | 'skippedAt', string>>
  /**
   * The statuses the table names otherwise. `SKIPPED: null` says it has none: a delivery that
   * reaches nobody then ends `SENT` or `FAILED`.
   */
  statuses?: Partial<Record<Exclude<DeliveryStatus, 'SKIPPED'>, string>> & {
    SKIPPED?: string | null
  }
}

export interface DeliveryRecipientTable {
  table: string
  schemaName?: string
  columns?: Partial<Record<RecipientColumn, string>>
  statuses?: Partial<Record<DeliveryRecipientStatus, string>>
}

/** Where one kind of delivery keeps its state. */
export interface LucidDeliveryDefinition {
  deliveries: DeliveryTable
  /** The table with a row for each person a delivery reaches, if there is one. */
  recipients?: DeliveryRecipientTable
  /** Defaults to `snake_case`. */
  columnNaming?: ColumnNaming
}

export interface LucidDeliveryStoreOptions<TClient = LucidClient> extends LucidDeliveryDefinition {
  /** The client given to `createLucidAdapter`, so a requeue resets the delivery with its task. */
  db: TClient
}

/** Maps the statuses of the engine to those of a table, and back. */
const createStatuses = <TStatus extends string>(names: Record<TStatus, string | null>) => {
  const entries = Object.entries<string | null>(names).flatMap(([status, name]) =>
    // SAFETY: the entries are those of `names`.
    name === null ? [] : [[status as TStatus, name] as const],
  )

  const fromTable = new Map(entries.map(([status, name]) => [name, status]))

  if (fromTable.size < entries.length) {
    throw new OutboxError(
      'Two delivery statuses share one name, so they could not be told apart.',
      {
        code: 'E_OUTBOX_DELIVERY_STATUS',
      },
    )
  }

  return {
    write: (status: TStatus) => {
      const name = names[status]

      if (name === null) {
        throw new OutboxError(`The delivery table has no status for ${status}.`, {
          code: 'E_OUTBOX_DELIVERY_STATUS',
        })
      }

      return name
    },
    read: (name: string) => {
      const status = fromTable.get(name)

      if (!status) {
        throw new OutboxError(`The delivery status ${name} is not mapped in \`statuses\`.`, {
          code: 'E_OUTBOX_DELIVERY_STATUS',
        })
      }

      return status
    },
  }
}

const nameColumns = <TColumn extends string>(
  properties: readonly TColumn[],
  input: { naming: ColumnNaming | undefined; names: Partial<Record<TColumn, string>> | undefined },
) =>
  // SAFETY: the entries are made from `properties`, so every one of them is there.
  Object.fromEntries(
    properties.map((property) => [
      property,
      rawSql(quoteIdentifier(input.names?.[property] ?? columnName(property, input.naming))),
    ]),
  ) as Record<TColumn, SqlFragment>

const optionalColumn = (name: string | undefined) =>
  name === undefined ? undefined : rawSql(quoteIdentifier(name))

/** What a patch changes, for the columns the table has. */
const patchColumns = (
  columns: Partial<Record<string, SqlFragment>>,
  patch: { attemptCount?: number | 'increment' } & Partial<Record<string, SqlBinding>>,
) =>
  joinSql(
    Object.entries(patch).flatMap(([property, value]) => {
      const column = columns[property]

      if (!column || value === undefined) {
        return []
      }

      return property === 'attemptCount' && value === 'increment'
        ? [sql`${column} = ${column} + 1`]
        : [sql`${column} = ${value}`]
    }),
    ', ',
  )

/** The recipients half of the store. A store without them never has it called. */
const createRecipients = (
  db: LucidClient,
  options: { recipients: DeliveryRecipientTable; columnNaming: ColumnNaming | undefined },
) => {
  const { recipients } = options
  const table = rawSql(quoteQualified(recipients.schemaName, recipients.table))
  const statuses = createStatuses({ ...DELIVERY_RECIPIENT_STATUSES, ...recipients.statuses })

  const columns = nameColumns(RECIPIENT_COLUMNS, {
    naming: options.columnNaming,
    names: recipients.columns,
  })

  const update = async (
    input: {
      where: SqlFragment[]
      statuses?: readonly DeliveryRecipientStatus[]
      excludeUncertain?: boolean
    },
    { status, ...patch }: DeliveryRecipientPatch,
    tx: LucidClient | undefined,
  ) => {
    const where = [...input.where]

    if (input.statuses) {
      where.push(sql`${columns.status} = any(${input.statuses.map(statuses.write)})`)
    }

    if (input.excludeUncertain) {
      where.push(sql`${columns.lastError} is distinct from ${DELIVERY_UNCERTAIN}`)
    }

    const changes = patchColumns(columns, {
      ...patch,
      status: status && statuses.write(status),
    })

    const { rowCount } = await runSql(
      tx ?? db,
      sql`update ${table} set ${changes} where ${joinSql(where, ' and ')}`,
    )

    return (rowCount ?? 0) > 0
  }

  return { columns, statuses, table, update }
}

/**
 * Keeps the state of one kind of delivery in the application's own table, for `DeliveryRunner`.
 *
 * ```ts
 * const store = createLucidDeliveryStore({
 *   db,
 *   deliveries: { table: 'email_delivery', columns: { plannedAt: 'send_at' } },
 *   recipients: { table: 'email_delivery_recipient' },
 * })
 * ```
 */
export function createLucidDeliveryStore<TClient extends LucidClient>(
  options: LucidDeliveryStoreOptions<TClient>,
): DeliveryStore<TransactionOf<TClient>>
/** The same with its transaction typed by hand. */
export function createLucidDeliveryStore<TTx>(
  options: LucidDeliveryStoreOptions<LucidClient & TransactionSource<NoInfer<TTx>>>,
): DeliveryStore<TTx>
export function createLucidDeliveryStore(options: LucidDeliveryStoreOptions): DeliveryStore<any> {
  const { columnNaming, db, deliveries } = options
  const table = rawSql(quoteQualified(deliveries.schemaName, deliveries.table))
  const statuses = createStatuses({ ...DELIVERY_STATUSES, ...deliveries.statuses })

  const columns = {
    ...nameColumns(DELIVERY_COLUMNS, { naming: columnNaming, names: deliveries.columns }),
    plannedAt: optionalColumn(deliveries.columns?.plannedAt),
    skippedAt: optionalColumn(deliveries.columns?.skippedAt),
  }

  const people = options.recipients
    ? createRecipients(db, { recipients: options.recipients, columnNaming })
    : null

  const requirePeople = () => {
    if (!people) {
      throw new OutboxError('This delivery store has no recipients table.', {
        code: 'E_OUTBOX_DELIVERY_RECIPIENTS',
      })
    }

    return people
  }

  const matches = ({ id, claimToken }: { id: string; claimToken?: string }) =>
    claimToken === undefined
      ? sql`${columns.id} = ${id}`
      : sql`${columns.id} = ${id} and ${columns.claimToken} = ${claimToken}`

  return {
    hasRecipients: people !== null,
    canSkip: deliveries.statuses?.SKIPPED !== null,

    transaction: (run) => db.transaction(run),

    lockDelivery: async (tx, input) => {
      const { rows } = await runSql<Omit<DeliveryRow, 'status'> & { status: string }>(
        tx,
        sql`select ${columns.status} as "status", ${columns.claimExpiresAt} as "claimExpiresAt",
            ${columns.lastError} as "lastError", ${columns.plannedAt ?? null} as "plannedAt"
          from ${table} where ${matches(input)} for update`,
      )

      const [row] = rows

      if (!row) {
        return null
      }

      return {
        status: statuses.read(row.status),
        claimExpiresAt: toDate(row.claimExpiresAt),
        lastError: row.lastError,
        plannedAt: columns.plannedAt && toDate(row.plannedAt ?? null),
      }
    },

    updateDelivery: async ({ patch: { status, ...patch }, ...input }, tx) => {
      const changes = patchColumns(columns, { ...patch, status: status && statuses.write(status) })

      const { rowCount } = await runSql(
        tx ?? db,
        sql`update ${table} set ${changes} where ${matches(input)}`,
      )

      return (rowCount ?? 0) > 0
    },

    findRecipients: async (tx, input) => {
      const recipients = requirePeople()
      const names = input.statuses.map(recipients.statuses.write)

      const { rows } = await runSql<{ id: number | string; lastError: string | null }>(
        tx,
        sql`select ${recipients.columns.id} as "id", ${recipients.columns.lastError} as "lastError"
          from ${recipients.table}
          where ${recipients.columns.deliveryId} = ${input.deliveryId}
            and ${recipients.columns.status} = any(${names})
          order by ${recipients.columns.id}`,
      )

      return rows.map((row) => ({ id: String(row.id), lastError: row.lastError }))
    },

    updateRecipient: async ({ claimToken, deliveryId, id, patch, ...input }, tx) => {
      const recipients = requirePeople()

      return await recipients.update(
        {
          ...input,
          where: [
            sql`${recipients.columns.id} = ${id}`,
            sql`${recipients.columns.deliveryId} = ${deliveryId}`,
            // The lock makes a run that takes the delivery over wait for this change, or this one for it.
            sql`exists (
              select 1 from ${table} where ${matches({ id: deliveryId, claimToken })} for share
            )`,
          ],
        },
        patch,
        tx,
      )
    },

    updateRecipients: async (tx, { deliveryId, patch, ...input }) => {
      const recipients = requirePeople()

      await recipients.update(
        { ...input, where: [sql`${recipients.columns.deliveryId} = ${deliveryId}`] },
        patch,
        tx,
      )
    },
  }
}
