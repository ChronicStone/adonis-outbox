import 'reflect-metadata'
// oxlint-disable-next-line typescript/consistent-type-imports -- `@inject()` reads the classes at runtime.
import {
  OutboxFence,
  OutboxInbox,
  OutboxOverview,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
} from '@adonis-outbox/core'
import { inject } from '@adonisjs/core'

/** A service of an application that asks for the outbox by its classes. */
@inject()
export default class Operations {
  constructor(
    readonly outbox: OutboxService,
    readonly worker: OutboxWorker,
    readonly fence: OutboxFence,
    readonly overview: OutboxOverview,
    readonly inbox: OutboxInbox,
    readonly switches: OutboxSwitches,
  ) {}
}
