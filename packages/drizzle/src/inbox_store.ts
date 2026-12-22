import type { InboxMessage, InboxStore } from '@adonis-outbox/core'
import { and, asc, eq, is, lt, sql } from 'drizzle-orm'
import { PgAsyncTransaction } from 'drizzle-orm/pg-core'
import type { DrizzleDatabase } from './adapter.js'
import type { OutboxInboxTable } from './schema.js'
import type { InferDrizzleTransaction } from './types.js'

export interface DrizzleInboxStoreOptions<TDb extends DrizzleDatabase = DrizzleDatabase> {
  db: TDb
  /** What `createOutboxSchema` returned. Only its `inbox` is read. */
  schema: { readonly inbox: OutboxInboxTable }
}

/**
 * Keeps the messages an application has processed in the `inbox` table of its schema:
 *
 * ```ts
 * const inbox = new OutboxInbox({ store: createDrizzleInboxStore({ db, schema: outboxSchema }) })
 * ```
 */
export const createDrizzleInboxStore = <TDb extends DrizzleDatabase>(
  options: DrizzleInboxStoreOptions<TDb>,
): InboxStore<InferDrizzleTransaction<TDb>> => {
  const db: DrizzleDatabase = options.db
  const { inbox } = options.schema

  const insert = async (
    connection: DrizzleDatabase,
    { consumer, messageId, processedAt }: InboxMessage & { processedAt: Date },
  ) => {
    // Waits for a transaction that is inserting the same message, then sees how it ended.
    const inserted = await connection
      .insert(inbox)
      .values({ consumer, messageId, processedAt })
      .onConflictDoNothing({ target: [inbox.consumer, inbox.messageId] })
      .returning({ messageId: inbox.messageId })

    return inserted.length > 0
  }

  return {
    isTransaction: (tx) => is(tx, PgAsyncTransaction),
    claim: insert,
    record: (message) => insert(db, message),

    async has({ consumer, messageId }) {
      const found = await db
        .select({ messageId: inbox.messageId })
        .from(inbox)
        .where(and(eq(inbox.consumer, consumer), eq(inbox.messageId, messageId)))
        .limit(1)

      return found.length > 0
    },

    async purge({ limit, processedBefore }) {
      const old = db
        .$with('old')
        .as(
          db
            .select({ consumer: inbox.consumer, messageId: inbox.messageId })
            .from(inbox)
            .where(lt(inbox.processedAt, processedBefore))
            .orderBy(asc(inbox.processedAt))
            .limit(limit)
            .for('update', { skipLocked: true }),
        )

      const purged = await db
        .with(old)
        .delete(inbox)
        .where(
          sql`(${inbox.consumer}, ${inbox.messageId}) in ${db
            .select({ consumer: old.consumer, messageId: old.messageId })
            .from(old)}`,
        )
        .returning({ messageId: inbox.messageId })

      return purged.length
    },
  }
}
