import { OutboxError } from './outbox_error.js'

export class TaskLeaseLostError extends OutboxError {
  constructor() {
    super('The task lease was lost, so this attempt stopped.', {
      code: 'E_TASK_LEASE_LOST',
      status: 409,
    })
    this.name = 'TaskLeaseLostError'
  }
}
