import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class RemindInvoices implements TaskHandlerOf<'invoice.remind'> {
  async run() {
    return taskDone()
  }
}
