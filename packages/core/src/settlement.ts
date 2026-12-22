import {
  DEFAULT_OUTBOX_OPTIONS,
  DEFAULT_RETRY_LADDER_MS,
  TASK_ATTEMPT_OUTCOMES,
  TASK_ENGINE_CODES,
  TASK_STATES,
} from './constants.js'
import { taskEventOutcome } from './outcomes.js'
import { nextClockRun, retryDelayMs } from './schedule.js'
import type {
  OutboxTaskColumns,
  TaskAgainOutcome,
  TaskClock,
  TaskDoneOutcome,
  TaskFailOutcome,
  TaskOutcome,
  TaskRetryOutcome,
  TaskSkipOutcome,
} from './types.js'

interface SettledFields {
  attempts?: number
  consecutiveFailures?: number
  dirty?: boolean
  waitReason?: string
  code?: string | null
  lastOkAt?: Date
  /** Absent when the saved result must be left alone. */
  result?: unknown
}

export interface QueuedSettlement extends SettledFields {
  state: typeof TASK_STATES.QUEUED
  runAt: Date
}

export interface ClosedSettlement extends SettledFields {
  state: typeof TASK_STATES.DONE | typeof TASK_STATES.SKIPPED | typeof TASK_STATES.FAILED
  settledAt: Date
}

/** The columns an outcome changes. A column that is absent keeps its value. */
export type TaskSettlement = QueuedSettlement | ClosedSettlement

export interface SettleTaskInput {
  task: Pick<
    OutboxTaskColumns<unknown, unknown>,
    'attempts' | 'consecutiveFailures' | 'dirty' | 'standing'
  >
  outcome: TaskOutcome<any>
  definition: { clock?: TaskClock; retryLadderMs?: readonly number[] }
  now: Date
  /** The ladder of a kind that declares none. */
  retryLadderMs?: readonly number[]
  standingRetryCapMs?: number
  /** The random share of a retry delay, from 0 (the default) to below 1. */
  retryJitter?: number
  /** Gives a number from 0 to 1. Defaults to `Math.random`. */
  random?: () => number
}

/** When a task runs again whatever its outcome says: it was recorded meanwhile, or it has a clock. */
interface NextRuns {
  /** Now, for a task recorded again while it was running. */
  rerun: Date | null
  /** The next tick, for a standing task. */
  clockRun: Date | null
}

/** A run that went well, or a skipped tick of a clock. */
const settleSuccess = (
  outcome: TaskDoneOutcome<any> | TaskAgainOutcome<any> | TaskSkipOutcome,
  input: NextRuns & { now: Date },
): TaskSettlement => {
  const { clockRun, now, rerun } = input
  const skipped = outcome.type === TASK_ATTEMPT_OUTCOMES.SKIP
  const runAt = rerun ?? (outcome.type === TASK_ATTEMPT_OUTCOMES.AGAIN ? outcome.at : clockRun)
  const result: unknown = skipped ? null : (outcome.result ?? null)
  const code = skipped ? outcome.reason : null

  return runAt
    ? {
        state: TASK_STATES.QUEUED,
        runAt,
        attempts: 0,
        consecutiveFailures: 0,
        dirty: false,
        code,
        lastOkAt: now,
        result,
      }
    : { state: TASK_STATES.DONE, settledAt: now, code, lastOkAt: now, result }
}

/** The delay, less a random part of its `retryJitter` share. Never longer than the delay itself. */
const jittered = (
  delay: number,
  { random = Math.random, retryJitter = 0 }: Pick<SettleTaskInput, 'random' | 'retryJitter'>,
) =>
  retryJitter > 0
    ? Math.min(delay, Math.max(1, Math.round(delay * (1 - retryJitter + random() * retryJitter))))
    : delay

/** A failed run: the next step of the ladder, the next tick at the latest, or the end. */
const settleFailure = (
  outcome: TaskRetryOutcome<any> | TaskFailOutcome,
  input: SettleTaskInput & NextRuns,
): TaskSettlement => {
  const { clockRun, definition, now, rerun, task } = input
  const ladder = definition.retryLadderMs ?? input.retryLadderMs ?? DEFAULT_RETRY_LADDER_MS
  const failure = { consecutiveFailures: task.consecutiveFailures + 1, code: outcome.code }
  const retries = outcome.type === TASK_ATTEMPT_OUTCOMES.RETRY
  const kept: Pick<SettledFields, 'result'> = {}

  if (retries && outcome.result !== undefined) {
    kept.result = outcome.result
  }

  if (clockRun) {
    const cap = input.standingRetryCapMs ?? DEFAULT_OUTBOX_OPTIONS.standingRetryCapMs
    const delay = jittered(Math.min(retryDelayMs(task.attempts, ladder) ?? cap, cap), input)

    return {
      state: TASK_STATES.QUEUED,
      runAt: rerun ?? new Date(Math.min(now.getTime() + delay, clockRun.getTime())),
      attempts: Math.min(task.attempts + 1, ladder.length),
      dirty: false,
      ...failure,
      ...kept,
    }
  }

  if (rerun) {
    return { state: TASK_STATES.QUEUED, runAt: rerun, dirty: false, ...failure, ...kept }
  }

  const delay = retries ? retryDelayMs(task.attempts, ladder) : null

  return delay === null
    ? { state: TASK_STATES.FAILED, settledAt: now, ...failure }
    : {
        state: TASK_STATES.QUEUED,
        runAt: new Date(now.getTime() + jittered(delay, input)),
        attempts: task.attempts + 1,
        ...failure,
        ...kept,
      }
}

/**
 * Where an outcome sends a task. Pure: the same input always gives the same settlement, unless
 * `retryJitter` spreads its retries.
 */
export const settleTask = (input: SettleTaskInput): TaskSettlement => {
  const { task, outcome, definition, now } = input
  const clockRun = task.standing && definition.clock ? nextClockRun(definition.clock, now) : null
  const rerun = task.dirty ? now : null

  switch (outcome.type) {
    case TASK_ATTEMPT_OUTCOMES.DONE:
    case TASK_ATTEMPT_OUTCOMES.AGAIN: {
      return settleSuccess(outcome, { clockRun, now, rerun })
    }

    case TASK_ATTEMPT_OUTCOMES.WAIT: {
      return {
        state: TASK_STATES.QUEUED,
        runAt: rerun ?? outcome.until,
        waitReason: outcome.reason,
        dirty: false,
      }
    }

    case TASK_ATTEMPT_OUTCOMES.SKIP: {
      if (clockRun) {
        return settleSuccess(outcome, { clockRun, now, rerun })
      }

      return rerun
        ? { state: TASK_STATES.QUEUED, runAt: rerun, attempts: 0, dirty: false }
        : { state: TASK_STATES.SKIPPED, settledAt: now, code: outcome.reason }
    }

    default: {
      return settleFailure(outcome, { ...input, clockRun, rerun })
    }
  }
}

/**
 * Where a lost lease sends a task: back to the queue at once, or to `FAILED` when a one-off task
 * has no retry left. A task whose runs keep killing their worker stops this way, unless it was
 * recorded again meanwhile: that work never ran.
 */
export const settleLostLease = (input: {
  task: Pick<
    OutboxTaskColumns<unknown, unknown>,
    'attempts' | 'consecutiveFailures' | 'dirty' | 'standing'
  >
  now: Date
  retryLadderMs?: readonly number[]
}) => {
  const { task, now } = input
  const ladder = input.retryLadderMs ?? DEFAULT_RETRY_LADDER_MS
  const exhausted = !task.standing && !task.dirty && task.attempts >= ladder.length

  return {
    state: exhausted ? TASK_STATES.FAILED : TASK_STATES.QUEUED,
    settledAt: exhausted ? now : null,
    attempts: Math.min(task.attempts + 1, ladder.length),
    consecutiveFailures: task.consecutiveFailures + 1,
    // The next run reads the payload recorded meanwhile, so one more would repeat it.
    dirty: false,
    runAt: now,
    code: TASK_ENGINE_CODES.LEASE_LOST,
  }
}

export interface SettlementEvent {
  name: 'wait' | 'retry.scheduled'
  attributes: Record<string, string | number>
}

/** The span event that says when a task runs next, for a wait or a scheduled retry. */
export const settlementEvent = (input: {
  outcome: TaskOutcome<any>
  next: TaskSettlement
}): SettlementEvent | null => {
  const { outcome, next } = input

  if (next.state !== TASK_STATES.QUEUED) {
    return null
  }

  const runAt = next.runAt.toISOString()

  if (outcome.type === TASK_ATTEMPT_OUTCOMES.WAIT) {
    return {
      name: 'wait',
      attributes: { 'task.wait_reason': outcome.reason, 'task.run_at': runAt },
    }
  }

  if (taskEventOutcome(outcome) === 'failed' && 'code' in outcome) {
    const attributes: SettlementEvent['attributes'] = {
      'task.code': outcome.code,
      'task.run_at': runAt,
    }

    if (next.attempts !== undefined) {
      attributes['task.retry_attempts'] = next.attempts
    }

    return { name: 'retry.scheduled', attributes }
  }

  return null
}
