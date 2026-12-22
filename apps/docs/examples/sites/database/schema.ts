import { pgTable, text, uuid } from 'drizzle-orm/pg-core'

export const organizations = pgTable('organization', {
  id: uuid().defaultRandom().primaryKey(),
})

export const sites = pgTable('site', {
  id: uuid().defaultRandom().primaryKey(),
})

export const users = pgTable('user', {
  id: text().primaryKey(),
})
