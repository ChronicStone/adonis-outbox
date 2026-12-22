import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'

export default class SendInvoice implements TaskHandlerOf<'invoice.send'> {
  async run() {
    return taskDone({ messageId: 'msg_1' })
  }
}
