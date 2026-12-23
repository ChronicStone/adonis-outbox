import type {
  AnyOutboxTaskFor,
  AnyTaskRegistry,
  CancelledContext,
  DeliveryDefaults,
  DeliveryStore,
  ExhaustedContext,
  InboxStore,
  LaneDeferral,
  OutboxAdapter,
  OutboxFence,
  OutboxInbox,
  OutboxLifecycleHooks,
  OutboxOptions,
  OutboxOverview,
  OutboxService,
  OutboxTask,
  OutboxTaskFor,
  OutboxTelemetry,
  OutboxWorker,
  OutboxWorkerConfig,
  ReclaimedContext,
  RecordedTask,
  SettledContext,
  SwitchProvider,
  TaskExtraColumns,
  TaskHandlerFor,
  TaskKind,
  TaskRecordInputFor,
} from '@adonis-outbox/core'
import type { ApplicationService, ConfigProvider } from '@adonisjs/core/types'
import type { OutboxRegistry } from './index.js'

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** What a driver gives the outbox: its database, and where to listen for new tasks. */
export interface OutboxDriver<
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TDelivery = any,
> {
  adapter: OutboxAdapter<TTask, TTx, TExtraInput, TExtraFilters>
  /** Where `OutboxInbox` keeps the messages it processed. Without it, only the inbox is refused. */
  inboxStore?: InboxStore<TTx>
  /**
   * Keeps the state of a delivery in the same database, from its definition. Without it,
   * `createDeliveryRunner` needs a `store`.
   */
  createDeliveryStore?: (definition: TDelivery) => DeliveryStore<TTx>
  /**
   * Postgres URL a worker listens on, so it claims a task as soon as it is recorded. It needs a
   * direct connection, not a transaction-mode pooler. Without it, workers only poll. A function is
   * asked again at each reconnection.
   */
  listenUrl?: OutboxListenUrl
}

/** Stands for the definition of a delivery where the driver has no `createDeliveryStore`. */
export interface NoDeliveryDefinition {
  readonly 'This driver keeps no deliveries: give the runner a `store`.': never
}

export type OutboxListenUrl = string | NonNullable<OutboxWorkerConfig['getListenUrl']>

/** A driver resolved once the application has booted, as the `drivers` helpers return it. */
export type OutboxDriverProvider<
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TDelivery = any,
> = ConfigProvider<OutboxDriver<TTask, TTx, TExtraInput, TExtraFilters, TDelivery>>

/** A value, or a function that builds it from the booted application. */
export type FromApp<TValue> = TValue | ((app: ApplicationService) => TValue | Promise<TValue>)

/** A named worker profile, picked with `node ace outbox:run --lane=<name>`. */
export interface OutboxLane<TKind extends string = string> {
  /** The only kinds this worker claims. Defaults to all of them. */
  kinds?: readonly TKind[]
  /** Kinds this worker never claims. */
  exclude?: readonly TKind[]
  concurrency?: number
  /** Leaves kinds to the workers of another lane, for as long as one of them is online. */
  deferWhenOnline?: readonly LaneDeferral<TKind>[]
}

/** The types an outbox configuration holds, under the names `OutboxRegistry` reads. */
export interface OutboxConfigTypes<
  TRegistry extends AnyTaskRegistry,
  TTask extends OutboxTask,
  TTx,
  TExtraInput extends object,
  TExtraFilters extends object,
  TDelivery = any,
> {
  tasks: TRegistry
  task: TTask
  tx: TTx
  extraInput: TExtraInput
  extraFilters: TExtraFilters
  delivery: TDelivery
}

/** What `config/outbox.ts` exports. Build it with `defineConfig`, which infers every parameter. */
export interface OutboxConfig<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TSettledTxResult = any,
  TReclaimedTxResult = any,
  TDelivery = any,
> {
  driver: OutboxDriverProvider<TTask, TTx, TExtraInput, TExtraFilters, TDelivery>
  /** Every task kind of the application, from `defineTasks`. */
  tasks: TRegistry
  /** Says which switches are on. Left out, they all are. */
  switches?: FromApp<SwitchProvider>
  hooks?: FromApp<
    OutboxLifecycleHooks<
      AnyOutboxTaskFor<TRegistry, TaskExtraColumns<TTask>>,
      TTx,
      TSettledTxResult,
      TReclaimedTxResult
    >
  >
  /** Left out, what the engine recovers from by itself goes to the application's logger. */
  telemetry?: FromApp<Partial<OutboxTelemetry<TTask>>>
  options?: Partial<OutboxOptions>
  /** What every runner of `outbox.createDeliveryRunner` does, unless it is given its own. */
  delivery?: FromApp<DeliveryDefaults<TDelivery>>
  lanes?: Record<string, OutboxLane<TaskKind<TRegistry>>>
  /** Never set: it only carries the types to `InferOutboxConfig`. */
  readonly '~types'?: OutboxConfigTypes<
    TRegistry,
    TTask,
    TTx,
    TExtraInput,
    TExtraFilters,
    TDelivery
  >
}

// ---------------------------------------------------------------------------
// The application's own types
// ---------------------------------------------------------------------------

/** The types a configuration was built with. */
export type InferOutboxConfig<TConfig extends { readonly '~types'?: object }> = NonNullable<
  TConfig['~types']
>

export type RegisteredTasks = OutboxRegistry extends { tasks: infer T extends AnyTaskRegistry }
  ? T
  : AnyTaskRegistry

/** A task row, with the application's own columns. */
export type RegisteredTaskRow = OutboxRegistry extends { task: infer T extends OutboxTask }
  ? T
  : OutboxTask

export type RegisteredTx = OutboxRegistry extends { tx: infer T } ? T : unknown

export type RegisteredExtraInput = OutboxRegistry extends { extraInput: infer T extends object }
  ? T
  : Record<never, never>

export type RegisteredExtraFilters = OutboxRegistry extends {
  extraFilters: infer T extends object
}
  ? T
  : Record<never, never>

/** What `outbox.createDeliveryRunner` takes as the `definition` of a delivery. */
export type RegisteredDeliveryDefinition = OutboxRegistry extends { delivery: infer T } ? T : any

export type RegisteredOutboxService = OutboxService<
  RegisteredTasks,
  RegisteredTaskRow,
  RegisteredTx,
  RegisteredExtraInput,
  RegisteredExtraFilters,
  RegisteredDeliveryDefinition
>

export type RegisteredOutboxWorker = OutboxWorker<
  RegisteredTasks,
  RegisteredTaskRow,
  RegisteredTx,
  RegisteredExtraInput,
  RegisteredExtraFilters
>

export type RegisteredOutboxInbox = OutboxInbox<RegisteredTx>

export type RegisteredOutboxOverview = OutboxOverview<RegisteredTasks, RegisteredTaskRow>

/** Any task of the application, narrowed by its `kind`. */
export type RegisteredTask = AnyOutboxTaskFor<RegisteredTasks, TaskExtraColumns<RegisteredTaskRow>>

/** The task a handler of this kind receives. */
export type OutboxTaskOf<TKind extends TaskKind<RegisteredTasks>> = OutboxTaskFor<
  RegisteredTasks,
  TKind,
  TaskExtraColumns<RegisteredTaskRow>
>

/** What `outbox.record` takes, for one kind or for any of them. */
export type OutboxRecordInput<TKind extends TaskKind<RegisteredTasks> = TaskKind<RegisteredTasks>> =
  TaskRecordInputFor<RegisteredTasks, RegisteredExtraInput, TKind>

/** The interface a handler class of this kind implements. */
export type TaskHandlerOf<TKind extends TaskKind<RegisteredTasks>> = TaskHandlerFor<
  RegisteredTasks,
  TKind,
  RegisteredTx,
  TaskExtraColumns<RegisteredTaskRow>
>

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export interface TasksRecordedEvent {
  tasks: readonly RecordedTask<TaskKind<RegisteredTasks>>[]
  /** The caller's transaction decides whether these tasks exist, and it has not committed yet. */
  transactional: boolean
}

declare module '@adonisjs/core/types' {
  interface ContainerBindings {
    outbox: RegisteredOutboxService
    'outbox.worker': RegisteredOutboxWorker
    'outbox.fence': OutboxFence
    'outbox.overview': RegisteredOutboxOverview
    'outbox.inbox': RegisteredOutboxInbox
  }

  interface EventsList {
    'outbox:recorded': TasksRecordedEvent
    'outbox:settled': SettledContext<RegisteredTask>
    'outbox:reclaimed': ReclaimedContext<RegisteredTask>
    'outbox:exhausted': ExhaustedContext<RegisteredTask>
    'outbox:cancelled': CancelledContext<RegisteredTask>
  }
}
