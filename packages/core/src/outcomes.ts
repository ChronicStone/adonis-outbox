import { TASK_ATTEMPT_OUTCOMES } from './constants.js'
import type {
  TaskAgainOutcome,
  TaskDoneOutcome,
  TaskFailOutcome,
  TaskOutcome,
  TaskRetryOutcome,
  TaskSkipOutcome,
  TaskWaitOutcome,
} from './types.js'

/** The work is finished. */
export function taskDone(): TaskDoneOutcome<never>
export function taskDone<const TResult>(result: TResult): TaskDoneOutcome<TResult>
export function taskDone<TResult>(result?: TResult): TaskDoneOutcome<TResult> {
  return result === undefined
    ? { type: TASK_ATTEMPT_OUTCOMES.DONE }
    : { type: TASK_ATTEMPT_OUTCOMES.DONE, result }
}

/** This run went well and the task has more to do at `at`. */
export const taskAgain = <const TResult = never>(input: {
  at: Date
  result?: TResult
}): TaskAgainOutcome<TResult> => ({ type: TASK_ATTEMPT_OUTCOMES.AGAIN, ...input })

/** This run failed and the next step of the retry ladder may work. */
export const taskRetry = <const TResult = never>(input: {
  code: string
  error?: string
  result?: TResult
}): TaskRetryOutcome<TResult> => ({ type: TASK_ATTEMPT_OUTCOMES.RETRY, ...input })

/** Something else has to happen first. Waiting never spends a retry. */
export const taskWait = (input: { reason: string; until: Date }): TaskWaitOutcome => ({
  type: TASK_ATTEMPT_OUTCOMES.WAIT,
  ...input,
})

/** There is nothing to do anymore. */
export const taskSkip = (reason: string): TaskSkipOutcome => ({
  type: TASK_ATTEMPT_OUTCOMES.SKIP,
  reason,
})

/** This run failed and trying again would not help. */
export const taskFail = (input: { code: string; error?: string }): TaskFailOutcome => ({
  type: TASK_ATTEMPT_OUTCOMES.FAIL,
  ...input,
})

const TASK_EVENT_OUTCOMES = {
  [TASK_ATTEMPT_OUTCOMES.DONE]: 'succeeded',
  [TASK_ATTEMPT_OUTCOMES.AGAIN]: 'succeeded',
  [TASK_ATTEMPT_OUTCOMES.WAIT]: 'skipped',
  [TASK_ATTEMPT_OUTCOMES.SKIP]: 'skipped',
  [TASK_ATTEMPT_OUTCOMES.RETRY]: 'failed',
  [TASK_ATTEMPT_OUTCOMES.FAIL]: 'failed',
} as const satisfies Record<TaskOutcome['type'], string>

export type TaskEventOutcome = 'succeeded' | 'skipped' | 'failed'

export const taskEventOutcome = (outcome: TaskOutcome<any>): TaskEventOutcome =>
  TASK_EVENT_OUTCOMES[outcome.type]
