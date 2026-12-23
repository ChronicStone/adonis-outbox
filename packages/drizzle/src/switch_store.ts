import { randomUUID } from 'node:crypto'
import { OutboxError } from '@adonis-outbox/core'
import type { SwitchReadValue, WritableSwitchStore } from '@adonis-outbox/core'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { DrizzleDatabase } from './adapter.js'
import type { OutboxSwitchTable } from './schema.js'

export interface DrizzleSwitchStoreOptions<TDb extends DrizzleDatabase = DrizzleDatabase> {
  db: TDb
  /** What `createOutboxSchema` returned. Only its `switches` is read. */
  schema: { readonly switches: OutboxSwitchTable }
}

/** Postgres refuses to compare a `uuid` with anything else, and any text may come from a request. */
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu

/**
 * Keeps what operators said of the switches in the `switches` table of its schema:
 *
 * ```ts
 * const switches = new OutboxSwitches({
 *   ...defineSwitches({ mailer: {} }),
 *   store: createDrizzleSwitchStore({ db, schema: outboxSchema }),
 *   notify: () => adapter.notify(notifyChannel, undefined, SWITCHES_NOTIFY_PAYLOAD),
 * })
 * ```
 */
export const createDrizzleSwitchStore = <TKey extends string = string>(
  options: DrizzleSwitchStoreOptions,
): WritableSwitchStore<TKey> => {
  const { db } = options
  const { switches } = options.schema

  const recordColumns = {
    enabled: switches.enabled,
    until: switches.until,
    reason: switches.reason,
    actorId: switches.actorId,
    updatedAt: switches.updatedAt,
    revision: switches.revision,
  }

  return {
    source: 'database',

    async read(keys, { signal }) {
      signal.throwIfAborted()

      if (keys.length === 0) {
        return new Map()
      }

      const rows = await db
        .select({ key: switches.key, ...recordColumns })
        .from(switches)
        .where(inArray(switches.key, [...keys]))

      const records = new Map(rows.map(({ key, ...record }) => [key, record]))

      return new Map(
        keys.map((key): [TKey, SwitchReadValue] => [key, records.get(key) ?? 'default']),
      )
    },

    async write(key, { ifRevision, ...change }) {
      const values = {
        enabled: change.enabled,
        until: change.until ?? null,
        reason: change.reason,
        actorId: change.actorId ?? null,
        updatedAt: sql`clock_timestamp()`,
        revision: randomUUID(),
      }

      // One statement each, so nothing can change the row between the check and the write.
      const upsert = () =>
        db
          .insert(switches)
          .values({ key, ...values })
          .onConflictDoUpdate({ target: switches.key, set: values })
          .returning(recordColumns)

      const insert = () =>
        db
          .insert(switches)
          .values({ key, ...values })
          .onConflictDoNothing({ target: switches.key })
          .returning(recordColumns)

      const update = async (revision: string) =>
        UUID.test(revision)
          ? await db
              .update(switches)
              .set(values)
              .where(and(eq(switches.key, key), eq(switches.revision, revision)))
              .returning(recordColumns)
          : []

      const write = async () => {
        if (ifRevision === undefined) {
          return await upsert()
        }

        return ifRevision === null ? await insert() : await update(ifRevision)
      }

      const [record] = await write()

      if (!record) {
        throw new OutboxError(`The switch ${key} was changed in the meantime.`, {
          code: 'E_SWITCH_CONFLICT',
          status: 409,
        })
      }

      return record
    },
  }
}
