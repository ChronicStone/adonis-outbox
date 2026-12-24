import type { StandardSchemaV1 } from '@standard-schema/spec'
import type {
  DELIVERY_RECIPIENT_STATUSES,
  DELIVERY_STATUSES,
  TASK_ATTEMPT_OUTCOMES,
  TASK_ENGINE_CODES,
  TASK_PROGRESS_PHASES,
  TASK_STATES,
} from './constants.js'
import type { JsonRecord } from './json.js'

type ValueOf<TObject> = TObject[keyof TObject]

export type TaskState = ValueOf<typeof TASK_STATES>

export type TaskAttemptOutcome = ValueOf<typeof TASK_ATTEMPT_OUTCOMES>

export type TaskProgressPhase = ValueOf<typeof TASK_PROGRESS_PHASES>

export type DeliveryStatus = ValueOf<typeof DELIVERY_STATUSES>

export type DeliveryRecipientStatus = ValueOf<typeof DELIVERY_RECIPIENT_STATUSES>

/** Any Standard Schema v1: VineJS, Zod, Valibot, ArkType, or `unchecked<T>()`. */
export type AnySchema = StandardSchemaV1<any, any>

/** A payload is stored as a JSON object, because the engine keeps its own markers beside it. */
export type PayloadSchema = StandardSchemaV1<any, object | undefined>

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** The columns every task has, whatever the adapter adds to them. */
export interface OutboxTaskColumns<TPayload = JsonRecord, TResult = JsonRecord> {
  id: string
  kind: string
  key: string
  state: TaskState
  /** A task re-armed by its kind's clock instead of being closed. */
  standing: boolean
  subjectType: string | null
  subjectId: string | null
  /** Two tasks sharing a serial key never run at the same time. */
  serialKey: string | null
  runAt: Date
  /** Steps of the retry ladder already spent. */
  attempts: number
  /** Times the task was claimed. */
  runs: number
  consecutiveFailures: number
  claimToken: string | null
  leaseUntil: Date | null
  workerId: string | null
  /** Recorded again while it was running, so it runs once more. */
  dirty: boolean
  waitReason: string | null
  code: string | null
  payload: TPayload
  /** Read back from JSON: a `Date` in a stored result is an ISO string. */
  result: TResult | null
  causedBy: string | null
  createdBy: string
  traceId: string | null
  lastRunAt: Date | null
  lastOkAt: Date | null
  createdAt: Date
  updatedAt: Date
  settledAt: Date | null
}

/** A task, with its payload, its result and the application's own columns typed. */
export type OutboxTask<
  TPayload = JsonRecord,
  TResult = JsonRecord,
  TExtra extends object = Record<never, never>,
> = OutboxTaskColumns<TPayload, TResult> & TExtra

/** The application's own columns of a task row. */
export type TaskExtraColumns<TTask extends OutboxTask> = Omit<TTask, keyof OutboxTaskColumns>

export interface OutboxTaskAttempt {
  id: string
  taskId: string
  /** The task's `runs` when the attempt was made. */
  number: number
  outcome: TaskAttemptOutcome
  code: string | null
  error: string | null
  result: unknown
  workerId: string | null
  /** The operator behind a requeue, a cancel, an ignore or a run now. */
  actorId: string | null
  reason: string | null
  traceId: string | null
  startedAt: Date
  endedAt: Date
}

export interface TaskProgress {
  phase: TaskProgressPhase
  at: Date | null
  reason: string | null
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

export interface TaskDoneOutcome<TResult = JsonRecord> {
  type: typeof TASK_ATTEMPT_OUTCOMES.DONE
  result?: TResult
}

export interface TaskAgainOutcome<TResult = JsonRecord> {
  type: typeof TASK_ATTEMPT_OUTCOMES.AGAIN
  at: Date
  result?: TResult
}

export interface TaskRetryOutcome<TResult = JsonRecord> {
  type: typeof TASK_ATTEMPT_OUTCOMES.RETRY
  code: string
  error?: string
  /** Saved on the task with the retry: what a partly done run must not lose. */
  result?: TResult
}

export interface TaskWaitOutcome {
  type: typeof TASK_ATTEMPT_OUTCOMES.WAIT
  reason: string
  until: Date
}

export interface TaskSkipOutcome {
  type: typeof TASK_ATTEMPT_OUTCOMES.SKIP
  reason: string
}

export interface TaskFailOutcome {
  type: typeof TASK_ATTEMPT_OUTCOMES.FAIL
  code: string
  error?: string
}

/** What a handler answers, with its result typed. */
export type TaskOutcome<TResult = JsonRecord> =
  | TaskDoneOutcome<TResult>
  | TaskAgainOutcome<TResult>
  | TaskRetryOutcome<TResult>
  | TaskWaitOutcome
  | TaskSkipOutcome
  | TaskFailOutcome

/** What the engine files when a worker stopped extending its lease. No handler returns it. */
export interface TaskLeaseLostOutcome {
  type: typeof TASK_ATTEMPT_OUTCOMES.LEASE_LOST
  code: typeof TASK_ENGINE_CODES.LEASE_LOST
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export interface TaskRunContext {
  /** Aborted with a `TaskLeaseLostError` once this attempt may no longer own the task. */
  signal: AbortSignal
  /** Throws `TaskLeaseLostError` unless this attempt still owns the task. Call it before each external write. */
  fence: () => Promise<void>
  workerId: string
}

export interface TaskHandler<TTask = OutboxTask, TTx = any, TResult = any> {
  run: (task: TTask, context: TaskRunContext) => Promise<TaskOutcome<TResult>>
  /** Runs after commit once the task is `FAILED` or `CANCELLED` for good. */
  abandon?: (task: TTask) => Promise<void>
  /** Puts what the task works on back to work, in the transaction of the requeue itself. */
  requeue?: (task: TTask, tx: TTx) => Promise<void>
}

export type TaskHandlerConstructor<TTask = any, TTx = any, TResult = any> = new (
  ...args: any[]
) => TaskHandler<TTask, TTx, TResult>

export type TaskHandlerFunction<TTask = OutboxTask, TResult = any> = (
  task: TTask,
  context: TaskRunContext,
) => Promise<TaskOutcome<TResult>>

export type TaskHandlerLoader<TTask = any, TTx = any, TResult = any> = () => Promise<{
  default: TaskHandlerConstructor<TTask, TTx, TResult>
}>

export type TaskHandlerInput<TTask = any, TTx = any, TResult = any> =
  | TaskHandlerLoader<TTask, TTx, TResult>
  | TaskHandlerConstructor<TTask, TTx, TResult>
  | TaskHandler<TTask, TTx, TResult>
  | TaskHandlerFunction<TTask, TResult>

/** Builds a handler class. AdonisJS passes `(constructor) => app.container.make(constructor)`. */
export type HandlerResolver = <THandler extends TaskHandler<any, any, any>>(
  constructor: new (...args: any[]) => THandler,
) => THandler | Promise<THandler>

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

/**
 * When a standing task runs again: after an interval, or at a local time that follows daylight saving,
 * each day or on one day of the month. A month too short for `monthlyOn` runs on its last day.
 */
export type TaskClock =
  | { every: number }
  | { dailyAt: string; timeZone: string }
  | { monthlyOn: number; at: string; timeZone: string }

/**
 * Without switches, a kind says nothing. As soon as an application has some, every kind names the one
 * that can hold it, or says with `false` that none does.
 */
export type TaskSwitchContract<TSwitch extends string = never> = [TSwitch] extends [never]
  ? { switch?: undefined }
  : { switch: TSwitch | false }

type SchemaInput<TSchema> = TSchema extends AnySchema
  ? StandardSchemaV1.InferInput<TSchema>
  : JsonRecord

type SchemaOutput<TSchema> = TSchema extends AnySchema
  ? StandardSchemaV1.InferOutput<TSchema>
  : JsonRecord

/**
 * What a handler may return for a result: the same shape, arrays read-only, because `taskDone`
 * keeps the literal types of what it is given.
 */
export type ReturnedResult<T> = unknown extends T
  ? T
  : { readonly [K in keyof T]: ReturnedResult<T[K]> }

/** The task a kind's own handler receives, before the kind has a name. */
export type TaskOfSchemas<
  TPayload,
  TResult,
  TExtra extends object = Record<never, never>,
> = OutboxTask<SchemaOutput<TPayload>, SchemaOutput<TResult>, TExtra>

/** What a kind declares besides its switch. */
export interface TaskKindFields<
  TPayload extends PayloadSchema | undefined = PayloadSchema | undefined,
  TResult extends AnySchema | undefined = AnySchema | undefined,
  TTx = any,
  TExtra extends object = Record<never, never>,
> {
  /**
   * Checked when the task is recorded and again when it runs. What it returns is stored as JSON,
   * so the schema must accept its own output (`z.coerce.date()`, not `z.date()`).
   */
  payload?: TPayload
  /** Checked when the handler returns a result with `DONE`, `AGAIN` or `RETRY`. */
  result?: TResult
  /** Makes a worker keep one standing task of this kind, re-armed after each run. */
  clock?: TaskClock
  /**
   * The type of record a task of this kind works on. The id of that record is the `key` of the task,
   * so a task recorded under another name gives its own `subject`. A standing task has none.
   */
  subject?: string
  /** The serial key of the standing task, and of a recorded task that gives none. */
  serialKey?: string
  /** Replaces the default retry ladder for this kind. */
  retryLadderMs?: readonly number[]
  handler: TaskHandlerInput<
    TaskOfSchemas<TPayload, TResult, TExtra>,
    TTx,
    ReturnedResult<SchemaInput<TResult>>
  >
}

export type TaskKindDefinition<
  TPayload extends PayloadSchema | undefined = PayloadSchema | undefined,
  TResult extends AnySchema | undefined = AnySchema | undefined,
  TSwitch extends string = never,
  TTx = any,
  TExtra extends object = Record<never, never>,
> = TaskKindFields<TPayload, TResult, TTx, TExtra> & TaskSwitchContract<TSwitch>

/** A definition whose schemas and handler types are not looked at. */
export interface AnyTaskKindDefinition {
  payload?: AnySchema
  result?: AnySchema
  clock?: TaskClock
  subject?: string
  serialKey?: string
  retryLadderMs?: readonly number[]
  handler: TaskHandlerInput<any, any, any>
  switch?: string | false
}

export type AnyTaskRegistry = Record<string, AnyTaskKindDefinition>

export type TaskKind<TRegistry> = keyof TRegistry & string

/** Every switch the kinds of a registry name. */
export type TaskSwitch<TRegistry> = {
  [K in keyof TRegistry]: TRegistry[K] extends { switch?: infer TSwitch }
    ? Extract<TSwitch, string>
    : never
}[keyof TRegistry]

// ---------------------------------------------------------------------------
// Inference
// ---------------------------------------------------------------------------

type SchemaOf<TDefinition, TField extends 'payload' | 'result'> = TDefinition extends {
  [K in TField]?: infer TSchema
}
  ? Extract<TSchema, AnySchema>
  : never

type InferSchemaInput<TSchema> = [TSchema] extends [never]
  ? JsonRecord
  : StandardSchemaV1.InferInput<Extract<TSchema, AnySchema>>

type InferSchemaOutput<TSchema> = [TSchema] extends [never]
  ? JsonRecord
  : StandardSchemaV1.InferOutput<Extract<TSchema, AnySchema>>

/** What a caller passes as the payload of this kind. */
export type InferPayloadInput<TDefinition> = InferSchemaInput<SchemaOf<TDefinition, 'payload'>>

/** What the handler reads as `task.payload`. */
export type InferPayloadOutput<TDefinition> = InferSchemaOutput<SchemaOf<TDefinition, 'payload'>>

/** What the handler passes to `taskDone(...)`. */
export type InferResultInput<TDefinition> = InferSchemaInput<SchemaOf<TDefinition, 'result'>>

/** What `task.result` holds once settled. */
export type InferResultOutput<TDefinition> = InferSchemaOutput<SchemaOf<TDefinition, 'result'>>

/** A task of one kind of the registry. */
export type OutboxTaskFor<
  TRegistry,
  TKind extends TaskKind<TRegistry>,
  TExtra extends object = Record<never, never>,
> = Omit<
  OutboxTaskColumns<InferPayloadOutput<TRegistry[TKind]>, InferResultOutput<TRegistry[TKind]>>,
  'kind'
> & { kind: TKind } & TExtra

/** Any task of the registry, narrowed by its `kind`. */
export type AnyOutboxTaskFor<TRegistry, TExtra extends object = Record<never, never>> = {
  [K in TaskKind<TRegistry>]: OutboxTaskFor<TRegistry, K, TExtra>
}[TaskKind<TRegistry>]

/** The handler interface a class implements for one kind of the registry. */
export type TaskHandlerFor<
  TRegistry,
  TKind extends TaskKind<TRegistry>,
  TTx = unknown,
  TExtra extends object = Record<never, never>,
> = TaskHandler<
  OutboxTaskFor<TRegistry, TKind, TExtra>,
  TTx,
  ReturnedResult<InferResultInput<TRegistry[TKind]>>
>

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

export interface TaskRecordBase {
  /** Names the piece of work: one live task exists per kind and key. */
  key: string
  /** Who asked. Left out, `'system'`, or `'reconcile'` when `recordMissing` records it. */
  createdBy?: string
  /** Not before this time. Now, when left out or `null`. */
  runAt?: Date | null
  /** Left out, it is the `subject` of the kind with the `key` as its id, or none. */
  subject?: { type: string; id: string }
  /** Left out, the kind's own serial key applies. `null` gives the task none. */
  serialKey?: string | null
  /** Left out, the active cause is used. */
  causedBy?: string | null
}

/** A task to record, whatever its kind. */
export interface TaskRecordInput extends TaskRecordBase {
  kind: string
  payload?: object
}

type PayloadField<TDefinition> = [SchemaOf<TDefinition, 'payload'>] extends [never]
  ? { payload?: JsonRecord }
  : undefined extends InferPayloadInput<TDefinition>
    ? { payload?: InferPayloadInput<TDefinition> }
    : { payload: InferPayloadInput<TDefinition> }

/**
 * A task to record, typed by its `kind`. `payload` is required as soon as the kind's schema does
 * not accept `undefined`.
 */
export type TaskRecordInputFor<
  TRegistry,
  TExtraInput extends object = Record<never, never>,
  TKind extends TaskKind<TRegistry> = TaskKind<TRegistry>,
> = {
  [K in TKind]: TaskRecordBase & { kind: K } & PayloadField<TRegistry[K]> & TExtraInput
}[TKind]

/** The keys of a record input the engine owns. Every other key belongs to the application. */
export type TaskRecordKey = keyof TaskRecordInput

export interface RecordedTask<TKind extends string = string> {
  id: string
  kind: TKind
  key: string
  state: TaskState
  dirty: boolean
  /** False when the record was merged into a task that was already live. */
  created: boolean
}

// ---------------------------------------------------------------------------
// Backlog
// ---------------------------------------------------------------------------

/** One task kind in a worker's queue sample, as backlog gauges report it. */
export interface TaskBacklogPoint {
  kind: string
  due: number
  scheduled: number
  running: number
  held: number
  oldestDueSeconds: number
}
