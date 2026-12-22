import type { InboxMessage, InboxStore } from '@adonis-outbox/core'
import { isTransactionClient, runSql } from './client.js'
import type { LucidClient, TransactionOf, TransactionSource } from './client.js'
import { resolveSchema } from './schema.js'
import type { LucidOutboxSchemaOptions } from './schema.js'
import { rawSql, sql } from './sql.js'
import type { SqlFragment } from './sql.js'

/** The options given to `createOutboxTables`, with the client. */
export interface LucidInboxStoreOptions<TClient = LucidClient> extends LucidOutboxSchemaOptions {
  /** A `Knex` instance, the Lucid `db` service, or one of its connections. */
  db: TClient
}

const execute = async (client: LucidClient, statement: SqlFragment) => {
  const { rowCount } = await runSql(client, statement)

  return rowCount ?? 0
}

/**
 * Keeps the messages an application has processed, in the inbox table of `createOutboxTables`:
 *
 * ```ts
 * const inbox = new OutboxInbox({ store: createLucidInboxStore({ db }) })
 * ```
 */
export function createLucidInboxStore<TClient extends LucidClient>(
  options: LucidInboxStoreOptions<TClient>,
): InboxStore<TransactionOf<TClient>>
/** The same with its transaction typed by hand. */
export function createLucidInboxStore<TTx>(
  options: LucidInboxStoreOptions<LucidClient & TransactionSource<NoInfer<TTx>>>,
): InboxStore<TTx>
export function createLucidInboxStore(options: LucidInboxStoreOptions): InboxStore<any> {
  const { db } = options
  const { columns, tables } = resolveSchema(options)
  const inbox = rawSql(tables.inbox)
  const consumerColumn = rawSql(columns.inbox.consumer)
  const messageIdColumn = rawSql(columns.inbox.messageId)
  const processedAtColumn = rawSql(columns.inbox.processedAt)

  const insert = async (
    client: LucidClient,
    { consumer, messageId, processedAt }: InboxMessage & { processedAt: Date },
  ) => {
    // Waits for a transaction that is inserting the same message, then sees how it ended.
    const inserted = await execute(
      client,
      sql`insert into ${inbox} (${consumerColumn}, ${messageIdColumn}, ${processedAtColumn})
        values (${consumer}, ${messageId}, ${processedAt})
        on conflict (${consumerColumn}, ${messageIdColumn}) do nothing
        returning ${messageIdColumn}`,
    )

    return inserted > 0
  }

  return {
    isTransaction: isTransactionClient,
    claim: insert,
    record: (message) => insert(db, message),

    has: async ({ consumer, messageId }) => {
      const found = await execute(
        db,
        sql`select 1 from ${inbox}
          where ${consumerColumn} = ${consumer} and ${messageIdColumn} = ${messageId}`,
      )

      return found > 0
    },

    purge: ({ limit, processedBefore }) =>
      execute(
        db,
        sql`with old as (
            select ${consumerColumn} as consumer, ${messageIdColumn} as message_id from ${inbox}
            where ${processedAtColumn} < ${processedBefore}
            order by ${processedAtColumn}
            limit ${limit}
            for update skip locked
          )
          delete from ${inbox} as purged using old
          where purged.${consumerColumn} = old.consumer and purged.${messageIdColumn} = old.message_id`,
      ),
  }
}
