import 'reflect-metadata'
import { createMemorySwitchStore } from '@adonis-outbox/core'
import type { SwitchReadOptions, SwitchWriteInput, WritableSwitchStore } from '@adonis-outbox/core'
import { inject } from '@adonisjs/core'
import type { outboxSwitches } from '../../../src/service.js'
import type { RegisteredOutboxService, RegisteredSwitchKey } from '../../../src/types.js'
// oxlint-disable-next-line typescript/consistent-type-imports -- `@inject()` reads the class at runtime.
import Mailer from './mailer.js'

/**
 * A store whose own types come from the outbox it is configured in. The configuration would be
 * circular if it read them, so `config.ts` compiles only as long as `switches.custom` does not.
 */
@inject()
export default class AppSwitchStore implements WritableSwitchStore<RegisteredSwitchKey> {
  readonly source = 'app'
  readonly #memory = createMemorySwitchStore<RegisteredSwitchKey>()

  constructor(readonly mailer: Mailer) {}

  /** Inferred from the services, as a real one would be. */
  async held(outbox: RegisteredOutboxService, switches: typeof outboxSwitches) {
    return { switches: await switches.list(), task: await outbox.getTask('none') }
  }

  async read(keys: readonly RegisteredSwitchKey[], options: SwitchReadOptions) {
    return await this.#memory.read(keys, options)
  }

  async write(key: RegisteredSwitchKey, change: SwitchWriteInput) {
    return await this.#memory.write(key, change)
  }
}
