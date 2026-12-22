import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class SendReceipt implements TaskHandlerOf<'receipt.send'> {
  async run() {
    return taskDone()
  }
}
