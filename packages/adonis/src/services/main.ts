import type { OutboxFence } from '@adonis-outbox/core'
import app from '@adonisjs/core/services/app'
import type {
  RegisteredOutboxOverview,
  RegisteredOutboxService,
  RegisteredOutboxWorker,
} from '../types.js'

// The container only gives them once the application has booted, after this module has loaded.
/* oxlint-disable import/no-mutable-exports -- live bindings, as every AdonisJS service exports. */

/** Records tasks, and lets operators act on them. */
let outbox: RegisteredOutboxService

/** Not started: `node ace outbox:run` does it. */
let outboxWorker: RegisteredOutboxWorker

let outboxFence: OutboxFence

let outboxOverview: RegisteredOutboxOverview

await app.booted(async () => {
  outbox = await app.container.make('outbox')
  outboxWorker = await app.container.make('outbox.worker')
  outboxFence = await app.container.make('outbox.fence')
  outboxOverview = await app.container.make('outbox.overview')
})

export { outbox as default, outbox, outboxFence, outboxOverview, outboxWorker }
