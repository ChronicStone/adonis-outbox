import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class RefreshRates implements TaskHandlerOf<'rates.refresh'> {
  async run() {
    return taskDone()
  }
}
