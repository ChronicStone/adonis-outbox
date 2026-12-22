import { taskDone } from '@adonis-outbox/core'
import type { TaskOutcome } from '@adonis-outbox/core'
import type { OutboxTaskOf, TaskHandlerOf } from '../../../src/types.js'

export default class BuildReport implements TaskHandlerOf<'report.build'> {
  async run(task: OutboxTaskOf<'report.build'>): Promise<TaskOutcome> {
    return taskDone({ year: task.payload.day.getFullYear() })
  }
}
