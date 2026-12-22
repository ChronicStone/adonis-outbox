import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class PublishSite implements TaskHandlerOf<'site.publish'> {
  async run() {
    return taskDone()
  }
}
