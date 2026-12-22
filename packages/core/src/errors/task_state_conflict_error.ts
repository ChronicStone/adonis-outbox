import type { TaskState } from '../types.js'
import { OutboxError } from './outbox_error.js'

export class TaskStateConflictError extends OutboxError {
  readonly state: TaskState

  constructor(state: TaskState) {
    super(`The task is ${state} and cannot be changed this way.`, {
      code: 'E_TASK_STATE_CONFLICT',
      status: 409,
    })
    this.name = 'TaskStateConflictError'
    this.state = state
  }
}
