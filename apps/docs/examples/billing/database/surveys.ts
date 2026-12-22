import { DELIVERY_RECIPIENT_STATUSES } from 'adonis-outbox'
import { integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { deliveryStatusEnum } from '#database/invoice_emails'

const timestamptz = () => timestamp({ withTimezone: true })

export const recipientStatusEnum = pgEnum('recipient_status', DELIVERY_RECIPIENT_STATUSES)

export const surveys = pgTable('survey', {
  id: uuid().defaultRandom().primaryKey(),
  status: deliveryStatusEnum().notNull().default('PLANNED'),
  attemptCount: integer().notNull().default(0),
  claimToken: uuid(),
  claimedAt: timestamptz(),
  claimExpiresAt: timestamptz(),
  lastError: text(),
  sentAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})

export const surveyPeople = pgTable('survey_person', {
  id: uuid().defaultRandom().primaryKey(),
  deliveryId: uuid()
    .notNull()
    .references(() => surveys.id),
  status: recipientStatusEnum().notNull().default('PENDING'),
  attemptCount: integer().notNull().default(0),
  lastError: text(),
  sentAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})
