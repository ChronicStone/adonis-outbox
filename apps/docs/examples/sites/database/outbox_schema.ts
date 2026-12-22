import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { text, uuid } from 'drizzle-orm/pg-core'
import { organizations, sites, users } from '#database/schema'

export const outboxSchema = createOutboxSchema({
  tableNames: { tasks: 'task', attempts: 'task_attempt', workers: 'task_worker' },
  extraTaskColumns: {
    orgId: uuid().references(() => organizations.id, { onDelete: 'set null' }),
    siteId: uuid().references(() => sites.id, { onDelete: 'set null' }),
    notifyUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
})
