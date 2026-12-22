import { OutboxError } from './outbox_error.js'

export class TaskNotFoundError extends OutboxError {
  constructor(message = 'The task was not found.') {
    super(message, { code: 'E_TASK_NOT_FOUND', status: 404 })
    this.name = 'TaskNotFoundError'
  }
}
