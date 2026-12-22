import { OutboxError } from './outbox_error.js'

export class TaskLiveDuplicateError extends OutboxError {
  constructor(options: { cause?: unknown } = {}) {
    super('Another live task already runs this work.', {
      code: 'E_TASK_LIVE_DUPLICATE',
      status: 409,
      cause: options.cause,
    })
    this.name = 'TaskLiveDuplicateError'
  }
}
