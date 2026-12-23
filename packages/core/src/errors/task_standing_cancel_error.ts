import { OutboxError } from './outbox_error.js'

export class TaskStandingCancelError extends OutboxError {
  constructor() {
    super('A recurring clock cannot be cancelled. Disable its switch instead.', {
      code: 'E_TASK_STANDING_CANCEL',
      status: 409,
    })
    this.name = 'TaskStandingCancelError'
  }
}
