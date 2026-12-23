import { defineConfig } from '../../../src/define_config.js'
import { drivers } from '../../../src/drivers.js'
import type { InferOutboxConfig } from '../../../src/index.js'
import { switches } from './switches.js'
import { tasks } from './tasks.js'
import type { ExtraColumns } from './tasks.js'

const outboxConfig = defineConfig({
  driver: drivers.memory<ExtraColumns>(),
  tasks,
  switches: switches.custom(() => import('./switch_store.js'), { writable: true }),
})

export default outboxConfig

declare module '../../../src/index.js' {
  // oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type -- what an application writes.
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
