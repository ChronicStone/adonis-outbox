import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class CheckSite implements TaskHandlerOf<'site.check'> {
  async run() {
    return taskDone()
  }
}
