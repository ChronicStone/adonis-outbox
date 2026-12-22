import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class PurgeOutbox implements TaskHandlerOf<'outbox.purge'> {
  async run() {
    return taskDone()
  }
}
