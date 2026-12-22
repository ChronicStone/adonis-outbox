import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

export const accounts = pgTable('accounts', {
  id: uuid().defaultRandom().primaryKey(),
})

export const users = pgTable('users', {
  id: text().primaryKey(),
})

export const invoices = pgTable('invoices', {
  id: uuid().defaultRandom().primaryKey(),
  accountId: uuid().references(() => accounts.id),
  paymentIntentId: text(),
  status: text({ enum: ['draft', 'sending', 'sent', 'not_sent', 'paid'] })
    .notNull()
    .default('draft'),
  sentAt: timestamp({ withTimezone: true }),
})
