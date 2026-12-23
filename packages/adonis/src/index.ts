export * from '@adonis-outbox/core'

export { configure } from './configure.js'

export { defineConfig } from './define_config.js'

export { drivers } from './drivers.js'

export { lazyHandler } from './lazy_handler.js'

// Takes the place of the one of `core`, which knows no driver.
export { defineSwitches } from './switches.js'

export type {
  AdonisSwitchCatalog,
  CustomSwitchStore,
  CustomWritableSwitchStore,
  SwitchStoreModule,
  SwitchStoreSource,
} from './switches.js'

export type {
  FromApp,
  InferOutboxConfig,
  NoDeliveryDefinition,
  OutboxConfig,
  OutboxConfigTypes,
  OutboxDriver,
  OutboxDriverProvider,
  OutboxLane,
  OutboxListenUrl,
  OutboxRecordInput,
  OutboxSwitchProvider,
  OutboxTaskOf,
  RegisteredDeliveryDefinition,
  RegisteredExtraFilters,
  RegisteredExtraInput,
  RegisteredOutboxInbox,
  RegisteredOutboxOverview,
  RegisteredOutboxService,
  RegisteredOutboxSwitches,
  RegisteredOutboxWorker,
  RegisteredSwitchesWritable,
  RegisteredSwitchKey,
  RegisteredTask,
  RegisteredTaskRow,
  RegisteredTasks,
  RegisteredTx,
  TaskHandlerOf,
  TasksRecordedEvent,
} from './types.js'

/**
 * The outbox of this application. `config/outbox.ts` fills it in, and everything the container
 * hands out is then typed by it:
 *
 * ```ts
 * declare module 'adonis-outbox' {
 *   interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
 * }
 * ```
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type -- only declaration merging can fill it in.
export interface OutboxRegistry {}

export { stubsRoot } from '../stubs/main.js'
