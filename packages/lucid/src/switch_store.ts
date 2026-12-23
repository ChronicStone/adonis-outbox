import { randomUUID } from 'node:crypto'
import { OutboxError } from '@adonis-outbox/core'
import type { SwitchReadValue, SwitchRecord, WritableSwitchStore } from '@adonis-outbox/core'
import { runSql, toDate } from './client.js'
import type { LucidClient } from './client.js'
import { resolveSchema } from './schema.js'
import type { LucidSwitchTableOptions, OutboxSwitchColumns } from './schema.js'
import { quoteIdentifier, rawSql, sql } from './sql.js'
import type { SqlFragment } from './sql.js'

/** The options given to `createOutboxTables` or `createOutboxSwitchTable`, with the client. */
export interface LucidSwitchStoreOptions extends LucidSwitchTableOptions {
  /** A `Knex` instance, the Lucid `db` service, or one of its connections. */
  db: LucidClient
}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu

const toRecord = (row: OutboxSwitchColumns): SwitchRecord => ({
  enabled: row.enabled,
  until: toDate(row.until),
  reason: row.reason,
  actorId: row.actorId,
  updatedAt: toDate(row.updatedAt),
  revision: row.revision,
})

/**
 * Keeps the switches in the table of `createOutboxTables` or `createOutboxSwitchTable`, where
 * operators can change them:
 *
 * ```ts
 * const switches = new OutboxSwitches({
 *   definitions,
 *   store: createLucidSwitchStore({ db }),
 * })
 * ```
 *
 * It never reads from a replica, which could still say that a switch is on once it was turned off.
 */
export const createLucidSwitchStore = <TKey extends string = string>(
  options: LucidSwitchStoreOptions,
): WritableSwitchStore<TKey> => {
  const { db } = options
  const { columns, tables } = resolveSchema(options)
  const switches = rawSql(tables.switches)
  const keyColumn = rawSql(columns.switches.key)
  const enabledColumn = rawSql(columns.switches.enabled)
  const untilColumn = rawSql(columns.switches.until)
  const reasonColumn = rawSql(columns.switches.reason)
  const actorIdColumn = rawSql(columns.switches.actorId)
  const updatedAtColumn = rawSql(columns.switches.updatedAt)
  const revisionColumn = rawSql(columns.switches.revision)

  const selection = rawSql(
    Object.entries(columns.switches)
      .map(([property, quoted]) => `${quoted} as ${quoteIdentifier(property)}`)
      .join(', '),
  )

  const query = async (statement: SqlFragment) => {
    // Runs on the client that writes, whatever `db` is.
    const { rows } = await runSql<OutboxSwitchColumns>(db, statement)

    return rows
  }

  return {
    source: 'database',

    read: async (keys, { signal }) => {
      if (keys.length === 0) {
        return new Map()
      }

      signal.throwIfAborted()

      const rows = await query(
        sql`select ${selection} from ${switches} where ${keyColumn} = any(${keys}::text[])`,
      )

      const records = new Map(rows.map((row) => [row.key, toRecord(row)]))

      return new Map<TKey, SwitchReadValue>(keys.map((key) => [key, records.get(key) ?? 'default']))
    },

    // Each branch is one statement, so nobody can write between the check and the change.
    write: async (key, { actorId = null, enabled, ifRevision, reason, until = null }) => {
      const revision = randomUUID()

      const insert = sql`insert into ${switches} (${keyColumn}, ${enabledColumn}, ${untilColumn},
          ${reasonColumn}, ${actorIdColumn}, ${updatedAtColumn}, ${revisionColumn})
        values (${key}, ${enabled}, ${until}, ${reason}, ${actorId}, clock_timestamp(), ${revision})`

      const change = async () => {
        if (ifRevision === undefined) {
          return await query(
            sql`${insert} on conflict (${keyColumn}) do update set
                ${enabledColumn} = excluded.${enabledColumn},
                ${untilColumn} = excluded.${untilColumn},
                ${reasonColumn} = excluded.${reasonColumn},
                ${actorIdColumn} = excluded.${actorIdColumn},
                ${updatedAtColumn} = clock_timestamp(),
                ${revisionColumn} = excluded.${revisionColumn}
              returning ${selection}`,
          )
        }

        if (ifRevision === null) {
          return await query(
            sql`${insert} on conflict (${keyColumn}) do nothing returning ${selection}`,
          )
        }

        // Postgres would fail on it, where it is only a revision that no switch has.
        if (!UUID.test(ifRevision)) {
          return []
        }

        return await query(
          sql`update ${switches} set
              ${enabledColumn} = ${enabled},
              ${untilColumn} = ${until},
              ${reasonColumn} = ${reason},
              ${actorIdColumn} = ${actorId},
              ${updatedAtColumn} = clock_timestamp(),
              ${revisionColumn} = ${revision}
            where ${keyColumn} = ${key} and ${revisionColumn} = ${ifRevision}
            returning ${selection}`,
        )
      }

      const [row] = await change()

      if (!row) {
        throw new OutboxError(`The switch ${key} was changed in the meantime.`, {
          code: 'E_SWITCH_CONFLICT',
          status: 409,
        })
      }

      return toRecord(row)
    },
  }
}
