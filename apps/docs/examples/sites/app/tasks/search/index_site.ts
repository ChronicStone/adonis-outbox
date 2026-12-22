import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class IndexSite implements TaskHandlerOf<'search.index'> {
  async run() {
    return taskDone()
  }
}
