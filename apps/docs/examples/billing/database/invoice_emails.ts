import { DELIVERY_STATUSES } from 'adonis-outbox'
import { integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { invoices } from '#database/schema'

const timestamptz = () => timestamp({ withTimezone: true })

export const deliveryStatusEnum = pgEnum('delivery_status', DELIVERY_STATUSES)

export const invoiceEmails = pgTable('invoice_email', {
  id: uuid().defaultRandom().primaryKey(),
  invoiceId: uuid()
    .notNull()
    .references(() => invoices.id),
  recipient: text().notNull(),
  status: deliveryStatusEnum().notNull().default('PLANNED'),
  attemptCount: integer().notNull().default(0),
  claimToken: uuid(),
  claimedAt: timestamptz(),
  claimExpiresAt: timestamptz(),
  lastError: text(),
  sentAt: timestamptz(),
  skippedAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})
