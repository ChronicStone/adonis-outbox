import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class PurgeInbox implements TaskHandlerOf<'inbox.purge'> {
  async run() {
    return taskDone()
  }
}
