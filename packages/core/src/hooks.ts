import type { SwitchChangeContext } from './outbox_switches.js'
import type { TaskSettlement } from './settlement.js'
import type { OutboxTask, TaskLeaseLostOutcome, TaskOutcome } from './types.js'

export interface SettledContext<TTask> {
  /** The task as it is once settled. */
  task: TTask
  /** What the outcome changed. `next.state` is `QUEUED` when the task runs again. */
  next: TaskSettlement
  outcome: TaskOutcome
  now: Date
}

export interface ReclaimedContext<TTask> {
  /** The tasks as they were when their lease ran out, `workerId` included. */
  expired: TTask[]
  /** The same tasks once reclaimed. */
  settled: TTask[]
  /** Those that had no retry left. */
  failedTasks: TTask[]
  now: Date
}

export interface ExhaustedContext<TTask> {
  task: TTask
  outcome: TaskOutcome | TaskLeaseLostOutcome
  now: Date
}

export interface CancelledContext<TTask> {
  task: TTask
  actorId: string | null
  reason: string
  now: Date
}

/**
 * Where an application joins the life of its tasks: alerts, notices, follow-up records.
 *
 * An `InTx` hook runs in the transaction that settles the task: when it throws, the settlement is
 * rolled back and the task runs again once its lease ends. What it returns reaches the hook that
 * runs after commit as `txResult`. A hook that runs after commit cannot undo anything, so an error
 * there is only logged.
 */
export interface OutboxLifecycleHooks<
  TTask = OutboxTask,
  TTx = unknown,
  TSettledTxResult = unknown,
  TReclaimedTxResult = unknown,
> {
  onSettledInTx?: (tx: TTx, context: SettledContext<TTask>) => Promise<TSettledTxResult>
  /** `txResult` is `undefined` when there is no `onSettledInTx`. */
  onSettled?: (
    context: SettledContext<TTask> & { txResult: TSettledTxResult },
  ) => void | Promise<void>
  onReclaimedInTx?: (tx: TTx, context: ReclaimedContext<TTask>) => Promise<TReclaimedTxResult>
  onReclaimed?: (
    context: ReclaimedContext<TTask> & { txResult: TReclaimedTxResult },
  ) => void | Promise<void>
  /**
   * A task ended `FAILED` for good: its retries are used up, its handler answered `taskFail`, or
   * its last lease was lost. Runs after commit, once for each task.
   */
  onExhausted?: (context: ExhaustedContext<TTask>) => void | Promise<void>
  /** An operator cancelled a queued task or ignored a failed one. `task.code` says which. */
  onCancelled?: (context: CancelledContext<TTask>) => void | Promise<void>
  /**
   * An operator enabled, disabled or reset a switch. Runs once the change is stored, when the
   * `OutboxSwitches` has this hook as its `onChanged`.
   */
  onSwitchChanged?: (context: SwitchChangeContext) => void | Promise<void>
}

/** Types the hooks of a registry while inferring what the `InTx` hooks return. */
export const defineHooks =
  <TTask = OutboxTask, TTx = unknown>() =>
  <TSettledTxResult = undefined, TReclaimedTxResult = undefined>(
    hooks: OutboxLifecycleHooks<TTask, TTx, TSettledTxResult, TReclaimedTxResult>,
  ): OutboxLifecycleHooks<TTask, TTx, TSettledTxResult, TReclaimedTxResult> =>
    hooks
