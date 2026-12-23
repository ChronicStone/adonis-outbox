import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { text, uuid } from 'drizzle-orm/pg-core'
import { accounts, users } from '#database/schema'

export const outboxSchema = createOutboxSchema({
  extraTaskColumns: {
    accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    notifyUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
})

export const {
  tasks,
  taskAttempts,
  taskWorkers,
  inbox,
  switches,
  taskStateEnum,
  taskAttemptOutcomeEnum,
} = outboxSchema
