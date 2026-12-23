import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const orders = pgTable('orders', {
  id: uuid().defaultRandom().primaryKey(),
  orgId: text().notNull(),
  email: text().notNull(),
  totalCents: integer().notNull(),
  status: text({ enum: ['PENDING', 'CONFIRMED', 'EXPIRED'] })
    .notNull()
    .default('PENDING'),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
})

/** The outbox tables, with a column of our own on every task. */
export const outboxSchema = createOutboxSchema({
  extraTaskColumns: { orgId: text() },
})

/** drizzle-kit reads exported tables and enums: an application exports them so it migrates them. */
export const {
  tasks,
  taskAttempts,
  taskWorkers,
  inbox,
  switches,
  taskStateEnum,
  taskAttemptOutcomeEnum,
} = outboxSchema
