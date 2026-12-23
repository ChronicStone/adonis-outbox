import { boolean, pgTable, text, uuid } from 'drizzle-orm/pg-core'

export const organizations = pgTable('organization', {
  id: uuid().defaultRandom().primaryKey(),
})

export const sites = pgTable('site', {
  id: uuid().defaultRandom().primaryKey(),
})

export const users = pgTable('user', {
  id: text().primaryKey(),
})

/** The flags the app already had. */
export const featureFlags = pgTable('feature_flag', {
  key: text().primaryKey(),
  enabled: boolean().notNull(),
})
