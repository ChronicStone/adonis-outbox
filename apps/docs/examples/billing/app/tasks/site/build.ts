import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class BuildSite implements TaskHandlerOf<'site.build'> {
  async run() {
    return taskDone()
  }
}
