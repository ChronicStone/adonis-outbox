import 'reflect-metadata'
import { taskDone } from '@adonis-outbox/core'
import type { MemoryTransaction } from '@adonis-outbox/core'
import { inject } from '@adonisjs/core'
import type { OutboxTaskOf, TaskHandlerOf } from '../../../src/types.js'
// oxlint-disable-next-line typescript/consistent-type-imports -- `@inject()` reads the class at runtime.
import Mailer from './mailer.js'

@inject()
export default class SendMail implements TaskHandlerOf<'mail.send'> {
  constructor(private readonly mailer: Mailer) {}

  async run(task: OutboxTaskOf<'mail.send'>) {
    const messageId = await this.mailer.send(task.payload.to)

    return taskDone({ messageId: `${messageId}:${task.accountId ?? 'nobody'}` })
  }

  async requeue(_task: OutboxTaskOf<'mail.send'>, _tx: MemoryTransaction): Promise<void> {
    await this.mailer.send('requeued')
  }
}
