export * from '@adonis-outbox/core'

export { configure } from './configure.js'

export { defineConfig } from './define_config.js'

export { drivers } from './drivers.js'

export { lazyHandler } from './lazy_handler.js'

export type {
  InferOutboxConfig,
  OutboxConfig,
  OutboxRecordInput,
  OutboxTaskOf,
  RegisteredTask,
  TaskHandlerOf,
} from './types.js'

export { stubsRoot } from '../stubs/main.js'
