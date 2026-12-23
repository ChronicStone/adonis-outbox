import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

const timestamptz = () => timestamp({ withTimezone: true })

/** The flags the app already had, with a row for each switch. */
export const featureFlags = pgTable('feature_flags', {
  key: text().primaryKey(),
  enabled: boolean(),
  until: timestamptz(),
  reason: text(),
  actorId: text(),
  updatedAt: timestamptz(),
  revision: text(),
})
