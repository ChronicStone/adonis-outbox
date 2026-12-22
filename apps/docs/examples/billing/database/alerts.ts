import { pgTable, text, uuid } from 'drizzle-orm/pg-core'

export const alerts = pgTable('alerts', {
  id: uuid().defaultRandom().primaryKey(),
  taskId: uuid().notNull(),
  code: text(),
})
