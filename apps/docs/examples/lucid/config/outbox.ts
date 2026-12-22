import '@adonisjs/lucid/database_provider'
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxOptions } from '#database/outbox_options'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.lucid({ schema: outboxOptions }),
  tasks,
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
