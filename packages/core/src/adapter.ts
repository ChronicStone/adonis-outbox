import type { JsonRecord } from './json.js'
import type { TaskKindCount } from './overview.js'
import type {
  DeliveryRecipientStatus,
  DeliveryStatus,
  OutboxTask,
  OutboxTaskAttempt,
  OutboxTaskColumns,
  RecordedTask,
  TaskState,
} from './types.js'

/** A checked task, ready to insert. `extra` holds the application's own columns. */
export interface TaskInsert<TExtraInput extends object = Record<never, never>> {
  kind: string
  key: string
  payload: JsonRecord
  runAt: Date
  subjectType: string | null
  subjectId: string | null
  serialKey: string | null
  causedBy: string | null
  createdBy: string
  traceId: string | null
  extra: TExtraInput
}

export interface StandingTaskInsert {
  kind: string
  key: string
  serialKey: string | null
  runAt: Date
  createdBy: string
}

/** The columns the engine changes on an existing task. An absent column keeps its value. */
export type TaskPatch = Partial<
  Pick<
    OutboxTaskColumns<JsonRecord, unknown>,
    | 'attempts'
    | 'claimToken'
    | 'code'
    | 'consecutiveFailures'
    | 'dirty'
    | 'lastOkAt'
    | 'leaseUntil'
    | 'result'
    | 'runAt'
    | 'settledAt'
    | 'state'
    | 'updatedAt'
    | 'waitReason'
    | 'workerId'
  >
>

export type TaskAttemptInsert = Omit<OutboxTaskAttempt, 'id'>

export interface TaskReleaseFilter<TExtraFilters extends object = Record<never, never>> {
  kind: string
  keys?: readonly string[]
  subjectType?: string
  subjectIds?: readonly string[]
  /** Filters on the application's own columns. */
  extraFilters?: TExtraFilters
}

/** An open task, as far as its progress is concerned. */
export type SubjectTask = Pick<OutboxTaskColumns, 'runAt' | 'state' | 'subjectId' | 'waitReason'>

/** The last of an unbroken run of failures for one kind and key, with no newer task after it. */
export interface OpenFailure {
  id: string
  kind: string
  /** Consecutive failed tasks of this kind and key. */
  failures: number
}

export interface HourlyAttempts {
  kind: string
  /** The UTC hour, as `YYYY-MM-DDTHH:00:00Z`. */
  hour: string
  succeeded: number
  failed: number
}

export interface DailyAttempts {
  kind: string
  /** The local day, as `YYYY-MM-DD`. */
  day: string
  succeeded: number
  failed: number
  lastAt: Date
}

/**
 * The database behind the engine. An adapter only stores and locks: every decision about where a
 * task goes stays in the core.
 *
 * - A method whose last parameter is an optional `tx` runs on its own connection without it.
 * - A method that takes `tx` first is always called inside `transaction()`.
 * - A unique violation is thrown as is, or as a `cause`, so `isUniqueViolation` recognises it.
 *
 * `TTask` is the row, `TTx` the transaction handle, `TExtraInput` the application columns a record
 * may set, and `TExtraFilters` the filters `release` accepts on them.
 */
export interface OutboxAdapter<
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
> {
  /** Runs `run` in one transaction: committed when it resolves, rolled back when it throws. */
  transaction: <T>(run: (tx: TTx) => Promise<T>) => Promise<T>

  /**
   * Whether this is a transaction, nested ones included, and not the database itself. Left out, a
   * caller that records outside its transaction by mistake is not told.
   */
  isTransaction?: (tx: TTx) => boolean

  /** `select pg_notify(channel, payload)`, with an empty payload when none is given. */
  notify: (channel: string, tx?: TTx, payload?: string) => Promise<void>

  // Recording

  /**
   * Inserts the tasks. A live task (`QUEUED` or `RUNNING`) with the same kind and key is updated
   * instead: it takes the new payload plus its own non-null `stickyPayloadKeys`, the earliest
   * `runAt`, `updatedAt = now`, and `dirty = true` when it is running. Its other columns stay,
   * except the application columns the adapter was told to merge.
   *
   * The engine never passes two records with the same kind and key.
   */
  insertTasks: (
    input: {
      records: readonly TaskInsert<TExtraInput>[]
      stickyPayloadKeys: readonly string[]
      now: Date
    },
    tx?: TTx,
  ) => Promise<RecordedTask[]>

  /** Inserts standing tasks, leaving a live task with the same kind and key untouched. */
  insertStanding: (input: { tasks: readonly StandingTaskInsert[]; now: Date }) => Promise<void>

  /**
   * For the matching tasks: a `QUEUED` one that waits (`waitReason` set, `runAt > now`) runs at
   * `now` with its `waitReason` cleared, and a `RUNNING` one becomes `dirty`. Returns how many.
   */
  releaseTasks: (
    input: TaskReleaseFilter<TExtraFilters> & { now: Date },
    tx?: TTx,
  ) => Promise<number>

  // Single tasks

  findTask: (taskId: string) => Promise<TTask | null>
  /** The tasks with these ids, in any order. */
  findTasks: (taskIds: readonly string[]) => Promise<TTask[]>
  /** Newest first, by `startedAt` then `id`. */
  findAttempts: (input: { taskId: string; limit: number }) => Promise<OutboxTaskAttempt[]>

  /**
   * Locks one task (`FOR UPDATE`), or returns null when it is gone. With a `claimToken`, only a
   * `RUNNING` task that still holds this token matches.
   */
  lockTask: (tx: TTx, input: { taskId: string; claimToken?: string }) => Promise<TTask | null>
  updateTask: (tx: TTx, input: { taskId: string; patch: TaskPatch }) => Promise<TTask>
  /** Merges keys into the payload (`payload || values`), and changes no other column. */
  mergePayload: (tx: TTx, input: { taskId: string; values: JsonRecord }) => Promise<void>
  insertAttempts: (tx: TTx, attempts: readonly TaskAttemptInsert[]) => Promise<void>

  // Claims

  /**
   * Claims the due `QUEUED` task of `kinds` that comes first by `runAt` then `id`, skipping locked
   * rows and any whose `serialKey` a `RUNNING` task holds. The claimed row becomes `RUNNING` with
   * the given token, lease and worker, `runs + 1`, `lastRunAt = now` and no `waitReason`.
   *
   * Two workers may race for one serial key: the unique violation is thrown and the engine reads
   * it as "nothing to claim".
   */
  claimTask: (input: {
    kinds: readonly string[]
    claimToken: string
    leaseUntil: Date
    workerId: string
    now: Date
  }) => Promise<TTask | null>
  /** False when the task is not `RUNNING` with this token anymore. */
  extendLease: (input: { taskId: string; claimToken: string; leaseUntil: Date }) => Promise<boolean>
  /** Whether the task is `RUNNING` with this token and a lease past `leaseAfter`. */
  holdsLease: (input: { taskId: string; claimToken: string; leaseAfter: Date }) => Promise<boolean>
  /**
   * Locks at most `limit` `RUNNING` tasks whose lease ended before `now`, the longest lost first,
   * skipping locked rows.
   */
  lockExpired: (tx: TTx, input: { now: Date; limit: number }) => Promise<TTask[]>

  // Workers

  /** Inserts the worker, or updates its `lanes` and `seenAt`. */
  saveWorker: (input: { id: string; lanes: readonly string[]; now: Date }) => Promise<void>
  deleteWorker: (id: string) => Promise<void>
  deleteStaleWorkers: (input: { seenBefore: Date }) => Promise<void>
  /** Whether a worker, of this lane when one is given, was seen after `seenAfter`. */
  hasWorker: (input: { seenAfter: Date; lane?: string }) => Promise<boolean>

  // Retention

  /** Deletes at most `limit` tasks in these states settled before `settledBefore`, with their attempts. */
  purgeTasks: (input: {
    states: readonly TaskState[]
    settledBefore: Date
    limit: number
  }) => Promise<number>

  // Overview

  /** The open tasks of these subjects and kinds. */
  findSubjectTasks: (input: {
    subjectType: string
    subjectIds: readonly string[]
    kinds: readonly string[]
  }) => Promise<SubjectTask[]>
  /** Counts the `QUEUED` and `RUNNING` tasks by kind, state and standing flag. */
  countByKind: (input: { now: Date }) => Promise<TaskKindCount[]>
  /** The live standing tasks. */
  findStandingTasks: () => Promise<TTask[]>
  /**
   * The `FAILED` one-off tasks with no newer task of the same kind and key, last settled first.
   * `failures` counts the failed tasks of that kind and key created since the last one that ended
   * another way.
   */
  findOpenFailures: () => Promise<OpenFailure[]>
  /** Engine attempts (operator actions and waits left out) ended since `since`, by kind and UTC hour. */
  attemptsByHour: (input: { since: Date }) => Promise<HourlyAttempts[]>
  /** The same, by kind and day of `timeZone`. */
  attemptsByDay: (input: { since: Date; timeZone: string }) => Promise<DailyAttempts[]>
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

/** A message, as one consumer sees it. */
export interface InboxMessage {
  consumer: string
  messageId: string
}

/** Where `OutboxInbox` keeps the messages each consumer has processed. */
export interface InboxStore<TTx = unknown> {
  /** Whether this is a transaction, nested ones included, and not the database itself. */
  isTransaction?: (tx: TTx) => boolean
  /**
   * Files the message in the transaction of the caller, unless it is there already (`ON CONFLICT DO
   * NOTHING`). True when it was not. While another transaction is filing the same message, it waits
   * for that one to end.
   */
  claim: (tx: TTx, input: InboxMessage & { processedAt: Date }) => Promise<boolean>
  has: (input: InboxMessage) => Promise<boolean>
  /** Files the message on its own connection. False when it was there already. */
  record: (input: InboxMessage & { processedAt: Date }) => Promise<boolean>
  /** Deletes at most `limit` messages processed before `processedBefore`, the oldest first. */
  purge: (input: { processedBefore: Date; limit: number }) => Promise<number>
}

// ---------------------------------------------------------------------------
// Deliveries
// ---------------------------------------------------------------------------

export interface DeliveryRow {
  status: DeliveryStatus
  claimExpiresAt: Date | null
  lastError: string | null
  /** `undefined` when the table has no such column: the delivery is then always due. */
  plannedAt?: Date | null
}

export interface DeliveryPatch {
  status?: DeliveryStatus
  /** `'increment'` adds one to the stored count. */
  attemptCount?: number | 'increment'
  claimToken?: string | null
  claimedAt?: Date | null
  claimExpiresAt?: Date | null
  lastError?: string | null
  sentAt?: Date | null
  /** Ignored by a table without the column. */
  skippedAt?: Date | null
  updatedAt: Date
}

export interface DeliveryRecipientPatch {
  status?: DeliveryRecipientStatus
  attemptCount?: number | 'increment'
  lastError?: string | null
  sentAt?: Date | null
  updatedAt: Date
}

/**
 * Where one kind of delivery keeps its state. The store maps the application's own table, columns
 * and status names to these ones.
 */
export interface DeliveryStore<TTx = unknown> {
  /** Whether the delivery keeps a row for each person it reaches. */
  readonly hasRecipients: boolean
  /** Whether the delivery's own status can be `SKIPPED`. */
  readonly canSkip: boolean

  transaction: <T>(run: (tx: TTx) => Promise<T>) => Promise<T>
  /** Locks the delivery (`FOR UPDATE`). With a `claimToken`, only a delivery that holds it matches. */
  lockDelivery: (tx: TTx, input: { id: string; claimToken?: string }) => Promise<DeliveryRow | null>
  /** False when no row matched. */
  updateDelivery: (
    input: { id: string; claimToken?: string; patch: DeliveryPatch },
    tx?: TTx,
  ) => Promise<boolean>

  // Called only when `hasRecipients` is true.

  /** The recipients in one of these statuses, by `id`. */
  findRecipients: (
    tx: TTx,
    input: { deliveryId: string; statuses: readonly DeliveryRecipientStatus[] },
  ) => Promise<{ id: string; lastError: string | null }[]>
  /**
   * Updates one recipient of the delivery, if the delivery still holds `claimToken`. The delivery is
   * locked against a takeover until the transaction ends (`FOR SHARE`). With `statuses`, only a
   * recipient in one of them matches, and with `excludeUncertain`, only one whose `lastError` is not
   * `DELIVERY_UNCERTAIN`. False when nothing matched.
   */
  updateRecipient: (
    input: {
      id: string
      deliveryId: string
      claimToken: string
      statuses?: readonly DeliveryRecipientStatus[]
      excludeUncertain?: boolean
      patch: DeliveryRecipientPatch
    },
    tx?: TTx,
  ) => Promise<boolean>
  /**
   * Updates every recipient of the delivery in one of `statuses`. With `excludeUncertain`, leaves
   * those whose `lastError` is `DELIVERY_UNCERTAIN` alone.
   */
  updateRecipients: (
    tx: TTx,
    input: {
      deliveryId: string
      statuses: readonly DeliveryRecipientStatus[]
      excludeUncertain?: boolean
      patch: DeliveryRecipientPatch
    },
  ) => Promise<void>
}
