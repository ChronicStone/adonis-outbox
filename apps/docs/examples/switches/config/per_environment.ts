/** The registry of "Pick one per environment": only running tells whether it can be written. */
import app from '@adonisjs/core/services/app'
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import env from '#start/env'
import { switches } from '#start/switches'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema }),
  tasks,
  switches: app.inProduction
    ? switches.database()
    : switches.env({ mailer: env.get('MAILER_ENABLED'), crm: env.get('CRM_ENABLED') }),
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
