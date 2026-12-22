import { isObject } from './json.js'

export { OutboxError } from './errors/outbox_error.js'

export { OutboxTransactionRequiredError } from './errors/outbox_transaction_required_error.js'

export { OutboxValidationError } from './errors/outbox_validation_error.js'

export type { OutboxValidationPhase } from './errors/outbox_validation_error.js'

export { TaskLeaseLostError } from './errors/task_lease_lost_error.js'

export { TaskLiveDuplicateError } from './errors/task_live_duplicate_error.js'

export { TaskNotFoundError } from './errors/task_not_found_error.js'

export { TaskStandingCancelError } from './errors/task_standing_cancel_error.js'

export { TaskStateConflictError } from './errors/task_state_conflict_error.js'

const UNIQUE_VIOLATION = '23505'
const MAX_CAUSE_DEPTH = 10

/** Whether Postgres refused a duplicate, however deep the ORM wrapped its error. */
export const isUniqueViolation = (cause: unknown): boolean => {
  let current = cause

  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (!isObject(current)) {
      return false
    }

    if (current.code === UNIQUE_VIOLATION) {
      return true
    }

    current = current.cause
  }

  return false
}

export const toError = (cause: unknown): Error =>
  cause instanceof Error ? cause : new Error(String(cause), { cause })
