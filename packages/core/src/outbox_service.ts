import type { OutboxAdapter, TaskInsert, TaskReleaseFilter } from './adapter.js'
import { assertTransaction } from './assert_transaction.js'
import { resolveConfig, runAfterCommit } from './config.js'
import type { OutboxConfig } from './config.js'
import {
  resolveOutboxOptions,
  TASK_ATTEMPT_OUTCOMES,
  TASK_OPERATOR_CODES,
  TASK_STATES,
} from './constants.js'
import { DeliveryRunner } from './delivery_runner.js'
import type { DefinedDeliveryRunnerConfig, DeliveryRunnerConfig } from './delivery_runner.js'
import {
  isUniqueViolation,
  OutboxError,
  OutboxTransactionRequiredError,
  TaskLiveDuplicateError,
  TaskNotFoundError,
  TaskStandingCancelError,
  TaskStateConflictError,
} from './errors.js'
import { fakeAdapter } from './fake_adapter.js'
import type { JsonRecord } from './json.js'
import { assertKnownKinds } from './known_kinds.js'
import { createMemoryAdapter } from './memory_adapter.js'
import type { MemoryAdapter, MemoryAdapterOptions } from './memory_adapter.js'
import { overrideConfig } from './overrides.js'
import type { OutboxOverrides } from './overrides.js'
import { moreActiveProgress, taskProgress } from './progress.js'
import { distinctTaskRecords, recordExtra, recordIdentity } from './record.js'
import { validateRecordedPayload } from './schema.js'
import { taskRecordChannel } from './tracing.js'
import type { TaskRecordMessage } from './tracing.js'
import type {
  AnyTaskKindDefinition,
  AnyTaskRegistry,
  OutboxTask,
  OutboxTaskAttempt,
  RecordedTask,
  TaskAttemptOutcome,
  TaskExtraColumns,
  TaskKind,
  TaskProgress,
  TaskRecordInput,
  TaskRecordInputFor,
} from './types.js'

/** An operator's action on one task. */
export interface OperatorInput {
  taskId: string
  reason: string
  actorId?: string | null
  now?: Date
}

/** The record a task works on, for a kind that says what type of record it is. */
const kindSubject = (definition: AnyTaskKindDefinition | undefined, key: string) =>
  definition?.subject === undefined ? undefined : { type: definition.subject, id: key }

/** Records tasks, and lets the application and its operators act on them. */
export class OutboxService<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TDelivery = any,
> {
  /** What this outbox was made from, for the ones `with` makes. */
  private readonly source: OutboxConfig<any, any, any, any, any>
  private readonly registry: AnyTaskRegistry
  /** Another one than the adapter of `source` between `fake` and `restore`. */
  private adapter: OutboxAdapter<TTask, TTx, TExtraInput, TExtraFilters>
  private readonly config: ReturnType<typeof resolveConfig<TTask, TTx>>

  constructor(
    config: OutboxConfig<TRegistry, TTask, TTx, TExtraInput, TExtraFilters, any, any, TDelivery>,
  ) {
    this.source = config
    this.registry = config.registry
    this.adapter = config.adapter
    this.config = resolveConfig<TTask, TTx>(config)
  }

  /**
   * Another outbox that shares everything with this one but what is given here, for a test or for a
   * part of the application. This one does not change.
   */
  with<
    TNextRegistry extends AnyTaskRegistry = TRegistry,
    TNextTask extends OutboxTask = TTask,
    TNextTx = TTx,
    TNextInput extends object = TExtraInput,
    TNextFilters extends object = TExtraFilters,
  >(
    overrides: OutboxOverrides<
      TNextRegistry,
      TNextTask,
      TNextTx,
      TNextInput,
      TNextFilters,
      TDelivery
    >,
  ): OutboxService<TNextRegistry, TNextTask, TNextTx, TNextInput, TNextFilters, TDelivery> {
    return this.derive(overrideConfig({ ...this.source, adapter: this.adapter }, overrides))
  }

  /** Makes the outbox `with` returns. A subclass overrides it to return one of its own. */
  // oxlint-disable-next-line eslint/class-methods-use-this -- a subclass uses it.
  protected derive(
    config: OutboxConfig<any, any, any, any, any>,
  ): OutboxService<any, any, any, any, any> {
    return new OutboxService(config)
  }

  /**
   * Keeps the tasks in memory instead of the database until `restore`, for a test, and returns that
   * memory to look at them. Called again, it starts from an empty one.
   *
   * The code under test may go on recording in transactions of its own database. Such a task is kept
   * at once, even if the transaction is then rolled back. Only this object changes: a worker runs the
   * tasks with `outboxWorker.with({ adapter: outbox.fake() })`.
   */
  fake(
    options: MemoryAdapterOptions<TaskExtraColumns<TTask>, TExtraFilters> = {},
  ): MemoryAdapter<TaskExtraColumns<TTask>, TExtraFilters> {
    const memory = createMemoryAdapter(options)

    this.adapter = fakeAdapter(memory, this.source.adapter)

    return memory
  }

  /** Goes back to the database after `fake`. Does nothing without it. */
  restore(): void {
    this.adapter = this.source.adapter
  }

  /**
   * A delivery runner with the options, the telemetry and the `delivery` defaults of this outbox.
   * What is given here wins, and a `telemetry` given here replaces the whole one of the outbox.
   *
   * It takes the `store` of the delivery, or its `definition` to have it kept in the database of the
   * outbox.
   */
  createDeliveryRunner<TDeliveryTx = TTx, TReceipt = unknown>(
    config: DeliveryRunnerConfig<TDeliveryTx, TReceipt>,
  ): DeliveryRunner<TDeliveryTx, TReceipt>
  createDeliveryRunner<TReceipt = unknown>(
    config: DefinedDeliveryRunnerConfig<TDelivery, TTx, TReceipt>,
  ): DeliveryRunner<TTx, TReceipt>
  createDeliveryRunner(
    config: DefinedDeliveryRunnerConfig | DeliveryRunnerConfig<any, any>,
  ): DeliveryRunner<any, any> {
    const { delivery } = this.source

    const defaults = {
      ...config,
      options: resolveOutboxOptions(config.options, this.config.options),
      telemetry: config.telemetry ?? this.config.telemetry,
      mayHaveLeft: config.mayHaveLeft ?? delivery?.mayHaveLeft?.bind(delivery),
    }

    const onMessageSent = config.onMessageSent ?? delivery?.onMessageSent?.bind(delivery)

    if ('store' in config) {
      return new DeliveryRunner({ ...defaults, store: config.store, onMessageSent })
    }

    const { definition } = config

    return new DeliveryRunner({
      ...defaults,
      store: this.deliveryStore(definition),
      onMessageSent: onMessageSent && ((event) => onMessageSent({ ...event, definition })),
    })
  }

  private deliveryStore(definition: TDelivery) {
    const { createDeliveryStore } = this.source

    if (!createDeliveryStore) {
      throw new OutboxError(
        'This outbox cannot keep a delivery from its `definition`. Give the runner a `store`, or the driver a `createDeliveryStore`.',
        { code: 'E_DELIVERY_STORE_NOT_CONFIGURED' },
      )
    }

    return createDeliveryStore(definition)
  }

  /**
   * Records a task, or merges it into the live one with the same kind and key. With `tx`, the
   * task exists only if that transaction commits.
   */
  async record<TKind extends TaskKind<TRegistry>>(
    input: TaskRecordInputFor<TRegistry, TExtraInput, TKind>,
    options: { tx?: TTx; now?: Date } = {},
  ): Promise<RecordedTask<TKind>> {
    // SAFETY: an input typed by its kind is a `TaskRecordInput` whose payload is typed too.
    const record = input as TaskRecordInput
    const [task] = await this.recordAll([record], options)

    if (!task) {
      throw new Error(`Task ${record.kind}:${record.key} could not be recorded.`)
    }

    // SAFETY: a recorded task has the kind of its record, which is `TKind`.
    return task as RecordedTask<TKind>
  }

  /**
   * Records a task in the caller's transaction. Throws `OutboxTransactionRequiredError`, before any
   * query, when `tx` is missing or is the database itself.
   */
  async recordIn<TKind extends TaskKind<TRegistry>>(
    tx: TTx,
    input: TaskRecordInputFor<TRegistry, TExtraInput, TKind>,
  ): Promise<RecordedTask<TKind>> {
    // `record` would take it for a task that joins no transaction.
    if (tx === undefined) {
      throw new OutboxTransactionRequiredError()
    }

    return await this.record(input, { tx })
  }

  async recordStandalone<TKind extends TaskKind<TRegistry>>(
    input: TaskRecordInputFor<TRegistry, TExtraInput, TKind>,
  ): Promise<RecordedTask<TKind>> {
    return await this.record(input)
  }

  /**
   * Records tasks of any kinds, all or none. Two inputs with the same kind and key become one, so
   * the answer may be shorter than the input.
   */
  async recordMany(
    inputs: readonly TaskRecordInputFor<TRegistry, TExtraInput>[],
    options: { tx?: TTx; now?: Date } = {},
  ): Promise<RecordedTask<TaskKind<TRegistry>>[]> {
    // SAFETY: an input typed by its kind is a `TaskRecordInput` whose payload is typed too.
    const recorded = await this.recordAll(inputs as readonly TaskRecordInput[], options)

    // SAFETY: recorded tasks have the kinds of their records, which are the registry's.
    return recorded as RecordedTask<TaskKind<TRegistry>>[]
  }

  /**
   * Records what `findMissing` finds, batch after batch, until it returns less than a full one.
   * Each batch must leave out what the previous ones recorded.
   */
  async recordMissing(
    findMissing: (limit: number) => Promise<readonly TaskRecordInputFor<TRegistry, TExtraInput>[]>,
    options: { batchSize?: number } = {},
  ): Promise<number> {
    const batchSize = options.batchSize ?? this.config.options.reconcileBatchSize
    let recorded = 0

    while (true) {
      const missing = await findMissing(batchSize)

      const batch = await this.recordMany(
        missing.map((record) => ({ ...record, createdBy: record.createdBy ?? 'reconcile' })),
      )

      recorded += batch.length

      if (missing.length < batchSize) {
        return recorded
      }
    }
  }

  /**
   * Lets waiting tasks run now because what they waited for happened, and makes the running ones
   * run once more. Needs at least one filter besides `kind`; an empty list matches nothing. With
   * `tx`, they are only released if that transaction commits.
   */
  async release(
    input: Omit<TaskReleaseFilter<TExtraFilters>, 'kind'> & { kind: TaskKind<TRegistry> },
    options: { tx?: TTx; now?: Date } = {},
  ): Promise<number> {
    if (options.tx !== undefined) {
      assertTransaction(this.adapter, options.tx, 'leave `tx` out')
    }

    const { extraFilters, keys, subjectIds, subjectType } = input

    const scopes: unknown[] = [
      ...[keys, subjectType, subjectIds].filter((scope) => scope !== null),
      // A null here is a filter: the tasks whose column is empty.
      ...Object.values(extraFilters ?? {}),
    ].filter((scope) => scope !== undefined)

    if (scopes.length === 0 || scopes.some((scope) => Array.isArray(scope) && scope.length === 0)) {
      return 0
    }

    const released = await this.adapter.releaseTasks(
      { ...input, now: options.now ?? new Date() },
      options.tx,
    )

    if (released > 0) {
      await this.wakeWorkers(options.tx)
    }

    return released
  }

  /** The most active open task of each subject. A subject without one is absent from the map. */
  async progress(input: {
    subjectType: string
    subjectIds: readonly string[]
    kinds: readonly TaskKind<TRegistry>[]
    now?: Date
  }): Promise<Map<string, TaskProgress>> {
    const progress = new Map<string, TaskProgress>()

    if (input.subjectIds.length === 0 || input.kinds.length === 0) {
      return progress
    }

    const now = input.now ?? new Date()

    for (const task of await this.adapter.findSubjectTasks({
      subjectType: input.subjectType,
      subjectIds: input.subjectIds,
      kinds: input.kinds,
    })) {
      const next = taskProgress({ task, now })

      if (next && task.subjectId) {
        progress.set(task.subjectId, moreActiveProgress(progress.get(task.subjectId), next))
      }
    }

    return progress
  }

  /**
   * The caller is about to answer "accepted": from then on a refusal reaches the requester. False
   * when the task has ended, or a refusal was already decided without the requester: the caller
   * answers with the outcome instead.
   */
  async accept(taskId: string): Promise<boolean> {
    return await this.adapter.transaction(async (tx) => {
      const task = await this.adapter.lockTask(tx, { taskId })
      const open = task?.state === TASK_STATES.QUEUED || task?.state === TASK_STATES.RUNNING

      if (!task || !open || (task.payload.refused ?? null) !== null) {
        return false
      }

      await this.adapter.mergePayload(tx, { taskId, values: { accepted: true } })

      return true
    })
  }

  /**
   * A task refused or failed after it may have been answered "accepted". Under the task's row
   * lock, either the caller was told "accepted" and `tell` runs in this transaction, or the
   * refusal is recorded so the caller's own answer carries it: one of the two always happens.
   */
  async refuse<TTold>(input: {
    taskId: string
    reason: string
    tell: (tx: TTx) => Promise<TTold>
  }): Promise<{ told: false } | { told: true; value: TTold }> {
    return await this.adapter.transaction(async (tx) => {
      const task = await this.adapter.lockTask(tx, { taskId: input.taskId })

      if (task?.payload.accepted === true) {
        return { told: true, value: await input.tell(tx) }
      }

      if (task) {
        await this.adapter.mergePayload(tx, {
          taskId: input.taskId,
          values: { refused: input.reason },
        })
      }

      return { told: false }
    })
  }

  /** Runs a failed, cancelled or skipped task again, with its handler's `requeue`, or not at all. */
  async requeue(input: OperatorInput): Promise<TTask> {
    const now = input.now ?? new Date()

    const requeued = await this.operate(input, now, async (tx, task) => {
      if (
        task.state !== TASK_STATES.FAILED &&
        task.state !== TASK_STATES.CANCELLED &&
        task.state !== TASK_STATES.SKIPPED
      ) {
        throw new TaskStateConflictError(task.state)
      }

      const updated = await this.adapter.updateTask(tx, {
        taskId: task.id,
        patch: {
          state: TASK_STATES.QUEUED,
          runAt: now,
          attempts: 0,
          consecutiveFailures: 0,
          dirty: false,
          waitReason: null,
          code: null,
          settledAt: null,
          updatedAt: now,
        },
      })

      await this.config.handlers.requeue(task, tx)

      return {
        updated,
        outcome: TASK_ATTEMPT_OUTCOMES.REQUEUED,
        code: TASK_OPERATOR_CODES.REQUEUE,
      }
    })

    await this.wakeWorkers()

    return requeued
  }

  /** Ends a queued task. Its handler's `abandon` runs once that is committed. */
  async cancel(input: OperatorInput): Promise<TTask> {
    const now = input.now ?? new Date()

    const cancelled = await this.operate(input, now, async (tx, task) => {
      if (task.state !== TASK_STATES.QUEUED) {
        throw new TaskStateConflictError(task.state)
      }

      if (task.standing) {
        throw new TaskStandingCancelError()
      }

      return {
        updated: await this.adapter.updateTask(tx, {
          taskId: task.id,
          patch: {
            state: TASK_STATES.CANCELLED,
            settledAt: now,
            code: TASK_OPERATOR_CODES.CANCEL,
            updatedAt: now,
          },
        }),
        outcome: TASK_ATTEMPT_OUTCOMES.CANCELLED,
        code: TASK_OPERATOR_CODES.CANCEL,
      }
    })

    await this.abandon(cancelled)
    await this.notifyCancelled(cancelled, input, now)

    return cancelled
  }

  /** Clears a failed task from the open failures. It was already abandoned when it failed. */
  async ignore(input: OperatorInput): Promise<TTask> {
    const now = input.now ?? new Date()

    const ignored = await this.operate(input, now, async (tx, task) => {
      if (task.state !== TASK_STATES.FAILED) {
        throw new TaskStateConflictError(task.state)
      }

      return {
        updated: await this.adapter.updateTask(tx, {
          taskId: task.id,
          patch: {
            state: TASK_STATES.CANCELLED,
            code: TASK_OPERATOR_CODES.IGNORE,
            updatedAt: now,
          },
        }),
        outcome: TASK_ATTEMPT_OUTCOMES.CANCELLED,
        code: TASK_OPERATOR_CODES.IGNORE,
      }
    })

    await this.notifyCancelled(ignored, input, now)

    return ignored
  }

  /** Runs a queued task without waiting for its time, and without spending a retry. */
  async runNow(input: OperatorInput): Promise<TTask> {
    const now = input.now ?? new Date()

    const hurried = await this.operate(input, now, async (tx, task) => {
      if (task.state !== TASK_STATES.QUEUED) {
        throw new TaskStateConflictError(task.state)
      }

      return {
        updated: await this.adapter.updateTask(tx, {
          taskId: task.id,
          patch: { runAt: now, waitReason: null, updatedAt: now },
        }),
        outcome: TASK_ATTEMPT_OUTCOMES.REQUEUED,
        code: TASK_OPERATOR_CODES.RUN_NOW,
      }
    })

    await this.wakeWorkers()

    return hurried
  }

  /** Whether a worker, of this lane when one is given, showed itself lately. */
  async workerOnline(options: { lane?: string; now?: Date } = {}): Promise<boolean> {
    const now = options.now ?? new Date()

    const seenAfter = new Date(now.getTime() - this.config.options.workerStaleMs)

    return await this.adapter.hasWorker(
      options.lane === undefined ? { seenAfter } : { seenAfter, lane: options.lane },
    )
  }

  /** Deletes the closed tasks past their retention. Failed ones are kept longer. */
  async purgeSettled(
    options: {
      settledRetentionMs?: number
      failedRetentionMs?: number
      batchSize?: number
      now?: Date
    } = {},
  ): Promise<{ purgedSettled: number; purgedFailed: number }> {
    const defaults = this.config.options
    const now = (options.now ?? new Date()).getTime()
    const limit = options.batchSize ?? defaults.purgeBatchSize

    return {
      purgedSettled: await this.purge({
        states: [TASK_STATES.DONE, TASK_STATES.SKIPPED, TASK_STATES.CANCELLED],
        settledBefore: new Date(now - (options.settledRetentionMs ?? defaults.settledRetentionMs)),
        limit,
      }),
      purgedFailed: await this.purge({
        states: [TASK_STATES.FAILED],
        settledBefore: new Date(now - (options.failedRetentionMs ?? defaults.failedRetentionMs)),
        limit,
      }),
    }
  }

  /** Runs the `abandon` of a task's handler. It never throws: the task has already ended. */
  async abandon(task: TTask): Promise<void> {
    await this.config.handlers.abandon(task)
  }

  /** Throws `TaskNotFoundError` when there is no such task. */
  async getTask(taskId: string): Promise<TTask> {
    const task = await this.adapter.findTask(taskId)

    if (!task) {
      throw new TaskNotFoundError()
    }

    return task
  }

  /** The task's last attempts and operator actions, newest first. */
  async getAttempts(
    taskId: string,
    options: { limit?: number } = {},
  ): Promise<OutboxTaskAttempt[]> {
    return await this.adapter.findAttempts({
      taskId,
      limit: options.limit ?? this.config.options.historyLimit,
    })
  }

  private async recordAll(
    inputs: readonly TaskRecordInput[],
    options: { tx?: TTx; now?: Date },
  ): Promise<RecordedTask[]> {
    if (options.tx !== undefined) {
      assertTransaction(this.adapter, options.tx)
    }

    if (inputs.length === 0) {
      return []
    }

    assertKnownKinds(
      this.registry,
      inputs.map((input) => input.kind),
    )

    const message: TaskRecordMessage = { records: inputs, transactional: options.tx !== undefined }

    return await taskRecordChannel.tracePromise(async () => {
      const now = options.now ?? new Date()

      // Before any query, so a refused payload never breaks the caller's transaction.
      const checked = await Promise.all(
        inputs.map(async (input) => ({
          ...input,
          payload: await validateRecordedPayload({
            kind: input.kind,
            schema: this.registry[input.kind]?.payload,
            payload: input.payload,
          }),
        })),
      )

      const records = this.inserts(distinctTaskRecords(checked, { now }), now)
      const recorded = await this.insertAll({ records, now, tx: options.tx })

      message.recorded = recorded

      return recorded
    }, message)
  }

  private inserts(
    records: readonly (TaskRecordInput & { payload: JsonRecord })[],
    now: Date,
  ): TaskInsert<TExtraInput>[] {
    const traceId = this.config.telemetry.getCorrelationId()
    const cause = this.config.telemetry.getActiveCause(traceId)

    return records.map((record) => {
      const definition = this.registry[record.kind]
      const subject = record.subject ?? kindSubject(definition, record.key)

      return {
        kind: record.kind,
        key: record.key,
        payload: record.payload,
        runAt: record.runAt ?? now,
        subjectType: subject?.type ?? null,
        subjectId: subject?.id ?? null,
        serialKey:
          record.serialKey === undefined ? (definition?.serialKey ?? null) : record.serialKey,
        causedBy: record.causedBy ?? cause,
        createdBy: record.createdBy ?? 'system',
        traceId,
        // SAFETY: what the engine does not own in a record is what `TExtraInput` declares.
        extra: recordExtra(record) as TExtraInput,
      }
    })
  }

  private async insertAll(input: {
    records: TaskInsert<TExtraInput>[]
    now: Date
    tx: TTx | undefined
  }): Promise<RecordedTask[]> {
    const { records, now, tx } = input
    const size = this.config.options.recordBatchSize

    if (tx === undefined && records.length > size) {
      return await this.adapter.transaction((own) => this.insertAll({ records, now, tx: own }))
    }

    // Locked in one order across every chunk, so two batches that share their work never deadlock.
    const ordered = records.toSorted((left, right) =>
      recordIdentity(left) < recordIdentity(right) ? -1 : 1,
    )

    const inserted = new Map<string, RecordedTask>()

    for (let offset = 0; offset < ordered.length; offset += size) {
      const chunk = await this.adapter.insertTasks(
        {
          records: ordered.slice(offset, offset + size),
          stickyPayloadKeys: this.config.options.stickyPayloadKeys,
          now,
        },
        tx,
      )

      for (const task of chunk) {
        inserted.set(recordIdentity(task), task)
      }
    }

    const recorded = records.flatMap((record) => inserted.get(recordIdentity(record)) ?? [])

    for (const task of recorded) {
      this.config.telemetry.addSpanEvent('task.recorded', {
        'task.id': task.id,
        'task.key': task.key,
      })
    }

    if (records.some((record) => record.runAt <= now)) {
      await this.wakeWorkers(tx)
    }

    return recorded
  }

  /**
   * Wakes idle workers so they claim the task now instead of at their next poll.
   *
   * In a transaction the notification is only sent once it commits, and a failure fails the
   * transaction together with the change, so nothing is half done and a retry cannot repeat it. On
   * its own the change is already committed: a failed notification must not make the call throw (the
   * caller would retry, and record the task twice), so it is only logged. Polling still picks the
   * task up.
   */
  private async wakeWorkers(tx?: TTx) {
    const { notifyChannel } = this.config.options

    if (tx !== undefined) {
      await this.adapter.notify(notifyChannel, tx)

      return
    }

    try {
      await this.adapter.notify(notifyChannel)
    } catch (error) {
      this.config.telemetry.log({
        level: 'warn',
        message: 'Workers were not woken for a task that is due: they find it at their next poll.',
        error: this.config.telemetry.sanitizeError(error),
      })
    }
  }

  /** Changes one task under its row lock and files who did it, in one transaction. */
  private async operate(
    input: OperatorInput,
    now: Date,
    change: (
      tx: TTx,
      task: TTask,
    ) => Promise<{ updated: TTask; outcome: TaskAttemptOutcome; code: string }>,
  ): Promise<TTask> {
    try {
      return await this.adapter.transaction(async (tx) => {
        const task = await this.adapter.lockTask(tx, { taskId: input.taskId })

        if (!task) {
          throw new TaskNotFoundError()
        }

        const { updated, outcome, code } = await change(tx, task)

        await this.adapter.insertAttempts(tx, [
          {
            taskId: task.id,
            number: task.runs,
            outcome,
            code,
            error: null,
            result: null,
            workerId: null,
            actorId: input.actorId ?? null,
            reason: input.reason,
            traceId: this.config.telemetry.getCorrelationId(),
            startedAt: now,
            endedAt: now,
          },
        ])

        return updated
      })
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new TaskLiveDuplicateError({ cause: error })
      }

      throw error
    }
  }

  private async notifyCancelled(task: TTask, input: OperatorInput, now: Date) {
    const { handlers, hooks, telemetry } = this.config

    if (!hooks.onCancelled) {
      return
    }

    await runAfterCommit(
      telemetry,
      { hook: 'onCancelled', fields: { task: { id: task.id, kind: task.kind } } },
      async () =>
        hooks.onCancelled?.({
          task: await handlers.typedOrStored(task),
          actorId: input.actorId ?? null,
          reason: input.reason,
          now,
        }),
    )
  }

  private async purge(input: Parameters<typeof this.adapter.purgeTasks>[0]) {
    let purged = 0

    while (true) {
      const batch = await this.adapter.purgeTasks(input)

      if (batch === 0) {
        return purged
      }

      purged += batch
    }
  }
}
