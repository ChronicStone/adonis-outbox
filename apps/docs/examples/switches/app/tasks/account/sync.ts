import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class SyncAccount implements TaskHandlerOf<'account.sync'> {
  async run() {
    return taskDone()
  }
}
