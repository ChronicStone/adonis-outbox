import { randomUUID } from 'node:crypto'
import type { OutboxAdapter } from './adapter.js'
import { assertClocks, assertWorkerOptions, resolveConfig, runAfterCommit } from './config.js'
import type { OutboxConfig } from './config.js'
import {
  SWITCHES_NOTIFY_PAYLOAD,
  TASK_ATTEMPT_OUTCOMES,
  TASK_ENGINE_CODES,
  TASK_STATES,
} from './constants.js'
import { emitsEvents } from './emits_events.js'
import {
  isUniqueViolation,
  OutboxError,
  OutboxValidationError,
  TaskLeaseLostError,
} from './errors.js'
import type { ExhaustedContext, SettledContext } from './hooks.js'
import { assertKnownKinds } from './known_kinds.js'
import { NotificationListener } from './listener.js'
import { noop } from './noop.js'
import { OutboxFence } from './outbox_fence.js'
import { Outage } from './outage.js'
import { switchStateAt } from './outbox_switches.js'
import type { SwitchEffectiveState, SwitchStatus } from './outbox_switches.js'
import { taskEventOutcome, taskFail, taskRetry } from './outcomes.js'
import { overrideConfig } from './overrides.js'
import type { OutboxWorkerOverrides } from './overrides.js'
import { summarizeKinds, taskBacklogPoints } from './overview.js'
import type { LaneDeferral } from './pools.js'
import { nextClockRun } from './schedule.js'
import { storedJson, validateSchema } from './schema.js'
import { settleLostLease, settlementEvent, settleTask } from './settlement.js'
import type { TaskSettlement } from './settlement.js'
import { kindsBySwitch, switchKeyOf } from './switch_keys.js'
import type { OutboxEvent, TelemetryAttributes } from './telemetry.js'
import { taskExecuteChannel, taskReclaimChannel, taskSettleChannel } from './tracing.js'
import type { TaskExecuteMessage, TaskReclaimMessage, TaskSettleMessage } from './tracing.js'
import type {
  AnyTaskKindDefinition,
  AnyTaskRegistry,
  OutboxTask,
  TaskKind,
  TaskOutcome,
} from './types.js'

export interface OutboxWorkerConfig<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TSettledTxResult = any,
  TReclaimedTxResult = any,
> extends OutboxConfig<
  TRegistry,
  TTask,
  TTx,
  TExtraInput,
  TExtraFilters,
  TSettledTxResult,
  TReclaimedTxResult
> {
  /** Defaults to `worker-<pid>-<random>`. */
  workerId?: string
  /**
   * Postgres URL to `LISTEN` on. It needs a direct connection, not a transaction-mode pooler.
   * Without it, or without `getListenUrl`, the worker only polls.
   */
  listenUrl?: string
  /** Resolved again at each reconnection. */
  getListenUrl?: () => string | Promise<string>
}

/** Kind names, or a part of the registry such as the one `resolveWorkerKinds` returns. */
export type KindSelection<TRegistry> = readonly TaskKind<TRegistry>[] | Partial<TRegistry>

export interface WorkerStartOptions<TRegistry> {
  /** The kinds this worker claims. Defaults to all of them. */
  kinds?: KindSelection<TRegistry>
  concurrency?: number
  /** What this worker announces, for the workers that defer to it. */
  lanes?: readonly string[]
  deferWhenOnline?: readonly LaneDeferral[]
}

type WorkerState = 'idle' | 'running' | 'stopped'

/** How far a run got: reading its payload, in its handler, or checking its result. */
type RunStage = 'payload' | 'handler' | 'result'

const isRead = (status: SwitchStatus) => status.state !== 'unavailable'

/** What a worker knows of the switches of its registry. */
interface SwitchReading {
  /** What it goes by. A switch that could not be read is there too, as `switchOnError` says. */
  states: ReadonlyMap<string, SwitchEffectiveState>
  /** Those that could not be read. */
  unread: ReadonlySet<string>
  error: OutboxError | null
  /** When it must be read again, by the clock of this process. */
  expiresAt: number
}

/** How often a claim is tried when another worker takes the serial key first. */
const CLAIM_ATTEMPTS = 3

/** The attributes of a run's span. */
const spanAttributes = (task: OutboxTask, workerId: string) => {
  const attributes: TelemetryAttributes = {
    'task.id': task.id,
    'task.kind': task.kind,
    'task.attempt': task.attempts + 1,
    'task.key': task.key,
    'task.run': task.runs,
    'task.worker_id': workerId,
  }

  if (task.subjectType) {
    attributes['task.subject.type'] = task.subjectType
  }

  if (task.subjectId) {
    attributes['task.subject.id'] = task.subjectId
  }

  if (task.causedBy) {
    attributes['task.caused_by'] = task.causedBy
  }

  return attributes
}

interface TaskEventFields {
  id: string
  kind: string
  key: string
  run: number
  attempt: number
  causedBy?: string
  subject?: { type: string; id: string }
}

/** The task of a run, as its wide event names it. */
const taskEventFields = (task: OutboxTask) => {
  const fields: TaskEventFields = {
    id: task.id,
    kind: task.kind,
    key: task.key,
    run: task.runs,
    attempt: task.attempts + 1,
  }

  if (task.causedBy) {
    fields.causedBy = task.causedBy
  }

  if (task.subjectType && task.subjectId) {
    fields.subject = { type: task.subjectType, id: task.subjectId }
  }

  return fields
}

interface OutcomeEventFields {
  type: TaskOutcome['type']
  code?: string
  reason?: string
}

/** What a handler answered, without its result. */
const outcomeEventFields = (outcome: TaskOutcome<any>) => {
  const fields: OutcomeEventFields = { type: outcome.type }

  if ('code' in outcome) {
    fields.code = outcome.code
  }

  if ('reason' in outcome) {
    fields.reason = outcome.reason
  }

  return fields
}

/** The same, for the span of the run. */
const outcomeAttributes = (outcome: TaskOutcome<any>) => {
  const attributes: TelemetryAttributes = { 'task.outcome': outcome.type }

  if ('code' in outcome) {
    attributes['task.code'] = outcome.code
  }

  if ('reason' in outcome) {
    attributes['task.wait_reason'] = outcome.reason
  }

  return attributes
}

/** The outcome with its result as the schema returns it, once sure it can be stored. */
const checkOutcome = async (
  definition: AnyTaskKindDefinition,
  kind: string,
  outcome: TaskOutcome<any>,
): Promise<TaskOutcome<any>> => {
  if (!taskEventOutcome(outcome)) {
    throw new TypeError(`The handler of ${kind} did not return a task outcome.`)
  }

  if (!('result' in outcome) || outcome.result === undefined) {
    return outcome
  }

  const context = { kind, phase: 'result' as const }

  const result: unknown = definition.result
    ? await validateSchema(definition.result, outcome.result, context)
    : outcome.result

  if (result !== undefined) {
    storedJson(result, context)
  }

  return { ...outcome, result }
}

const withoutNullBytes = (text: string) => text.replaceAll('\0', '')

/** The outcome without the null bytes Postgres refuses in a text. Its result was checked already. */
const storableOutcome = (outcome: TaskOutcome<any>): TaskOutcome<any> => {
  const storable = { ...outcome }

  if ('code' in storable) {
    storable.code = withoutNullBytes(storable.code)
  }

  if ('reason' in storable) {
    storable.reason = withoutNullBytes(storable.reason)
  }

  if ('error' in storable && storable.error) {
    storable.error = withoutNullBytes(storable.error)
  }

  return storable
}

/**
 * Claims due tasks and runs their handlers.
 *
 * Any number of workers may run at once. A task belongs to the claim token it was given, so a
 * worker that stalled past its lease can neither write (`fence`) nor settle a task another worker
 * took over. Whatever kinds it claims, every worker also arms the clocks, samples the backlog and
 * takes back lost tasks for the whole registry.
 */
export class OutboxWorker<
  TRegistry extends AnyTaskRegistry = AnyTaskRegistry,
  TTask extends OutboxTask = OutboxTask,
  TTx = unknown,
  TExtraInput extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
  TSettledTxResult = any,
  TReclaimedTxResult = any,
> {
  readonly workerId: string

  /** What this worker was made from, for the ones `with` makes. */
  private readonly source: OutboxWorkerConfig<any, any, any, any, any>
  private readonly registry: AnyTaskRegistry
  private readonly adapter: OutboxAdapter<TTask, TTx, TExtraInput, TExtraFilters>
  private readonly config: ReturnType<typeof resolveConfig<TTask, TTx>>
  private readonly fence: OutboxFence
  private readonly listener: NotificationListener | null
  private readonly samplesBacklog: boolean
  private readonly pollOutage: Outage
  private readonly switchOutage: Outage
  /** Every switch the registry names. */
  private readonly switchKeys: readonly string[]
  /** Aborted by `stop()`, so a store that hangs does not hold it. */
  private readonly stopping = new AbortController()
  /** The tasks whose run failed to settle and whose event says so. */
  private readonly reportedRuns = new WeakSet<TTask>()

  private readonly active = new Set<Promise<void>>()
  private readonly laneCache = new Map<string, { online: boolean; readAt: number }>()
  private switchCache: SwitchReading | null = null
  /** The read of the switches under way, which the callers that accept a cached one share. */
  private switchRead: Promise<SwitchReading> | null = null
  /** Goes up when the switches change or are read again. An older read is then not kept. */
  private switchGeneration = 0
  /** What each switch said when it was last read, for `switchOnError: 'lastKnown'`. */
  private readonly lastKnown = new Map<string, SwitchStatus>()
  private concurrency: number
  private lanes: readonly string[] = []
  private deferrals: readonly LaneDeferral[] = []
  private state: WorkerState = 'idle'
  private loop: Promise<void> | null = null
  private wake: (() => void) | null = null
  private woken = false
  /** Set when due tasks may have been left because every slot was taken. */
  private saturated = false

  constructor(
    config: OutboxWorkerConfig<
      TRegistry,
      TTask,
      TTx,
      TExtraInput,
      TExtraFilters,
      TSettledTxResult,
      TReclaimedTxResult
    >,
  ) {
    const { listenUrl } = config
    const getListenUrl = config.getListenUrl ?? (listenUrl ? () => listenUrl : null)

    this.source = config
    this.workerId = config.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`
    this.registry = config.registry
    this.adapter = config.adapter
    this.config = resolveConfig<TTask, TTx>(config)
    assertWorkerOptions(this.config.options)
    assertClocks(this.registry)
    this.concurrency = this.config.options.concurrency
    this.fence = new OutboxFence({ adapter: config.adapter, options: config.options })
    this.samplesBacklog = config.telemetry?.reportBacklog !== undefined
    this.pollOutage = new Outage({
      telemetry: this.config.telemetry,
      operation: 'tasks.poll',
      level: 'error',
      fields: { workerId: this.workerId },
      recovered: 'Every step of the worker works again.',
    })
    this.switchKeys = [...kindsBySwitch(this.registry).keys()]
    this.switchOutage = new Outage({
      telemetry: this.config.telemetry,
      operation: 'tasks.switches',
      level: 'error',
      fields: { workerId: this.workerId },
      recovered: 'The switches can be read again.',
    })
    this.listener = getListenUrl
      ? new NotificationListener({
          url: getListenUrl,
          options: this.config.options,
          telemetry: this.config.telemetry,
          workerId: this.workerId,
          onNotify: (payload) => {
            if (payload === SWITCHES_NOTIFY_PAYLOAD) {
              this.forgetSwitches()
            }

            this.wakeUp()
          },
        })
      : null
  }

  /**
   * Another worker that shares everything with this one but what is given here, for a test or for a
   * part of the registry. It has a name of its own, and is not started.
   */
  with<
    TNextRegistry extends AnyTaskRegistry = TRegistry,
    TNextTask extends OutboxTask = TTask,
    TNextTx = TTx,
    TNextInput extends object = TExtraInput,
    TNextFilters extends object = TExtraFilters,
  >(
    overrides: OutboxWorkerOverrides<TNextRegistry, TNextTask, TNextTx, TNextInput, TNextFilters>,
  ): OutboxWorker<TNextRegistry, TNextTask, TNextTx, TNextInput, TNextFilters> {
    const { getListenUrl, listenUrl, workerId: _, ...shared } = this.source

    const listensElsewhere =
      overrides.listenUrl !== undefined || overrides.getListenUrl !== undefined

    return this.derive(
      overrideConfig(listensElsewhere ? shared : { ...shared, getListenUrl, listenUrl }, {
        ...overrides,
        getListenUrl: overrides.getListenUrl ?? undefined,
      }),
    )
  }

  /** Makes the worker `with` returns. A subclass overrides it to return one of its own. */
  // oxlint-disable-next-line eslint/class-methods-use-this -- a subclass uses it.
  protected derive(
    config: OutboxWorkerConfig<any, any, any, any, any>,
  ): OutboxWorker<any, any, any, any, any> {
    return new OutboxWorker(config)
  }

  /** Starts polling. A worker runs once: after `stop()`, make a new one. */
  start(options: WorkerStartOptions<TRegistry> = {}): void {
    if (this.state === 'stopped') {
      throw new OutboxError('A stopped worker cannot start again. Create another one.', {
        code: 'E_WORKER_STOPPED',
      })
    }

    if (this.state === 'running') {
      return
    }

    const kinds = this.select(options.kinds)
    const concurrency = options.concurrency ?? this.config.options.concurrency

    assertWorkerOptions({ ...this.config.options, concurrency })

    this.state = 'running'
    this.concurrency = concurrency
    this.lanes = options.lanes ?? []
    this.deferrals = options.deferWhenOnline ?? []
    this.loop = this.poll(kinds)
    this.listener?.start()
  }

  /** Leaves the list of workers and stops claiming, then waits for the running handlers. */
  async stop(): Promise<void> {
    this.state = 'stopped'
    this.stopping.abort(new Error('The worker stopped.'))
    this.wakeUp()

    // First, so the workers that defer to this one stop leaving it tasks it will not claim.
    await this.leave()
    await this.listener?.stop()
    await this.loop
    // The loop may have been announcing this worker while it left.
    await this.leave()
    await Promise.allSettled(this.active)
  }

  /** On an error the worker is forgotten later, once it was not seen for a while. */
  private async leave() {
    await this.adapter.deleteWorker(this.workerId).catch(noop)
  }

  /** Says this worker is online, with its lanes, and forgets the workers gone for long. */
  async markPresent(options: { now?: Date } = {}): Promise<void> {
    const now = options.now ?? new Date()

    await this.adapter.saveWorker({ id: this.workerId, lanes: this.lanes, now })
    await this.adapter.deleteStaleWorkers({
      seenBefore: new Date(now.getTime() - this.config.options.workerRetentionMs),
    })
  }

  /** Makes sure every kind with a clock has its standing task. */
  async ensureStanding(options: { now?: Date } = {}): Promise<void> {
    const now = options.now ?? new Date()

    const tasks = Object.entries(this.registry).flatMap(([kind, definition]) =>
      definition.clock
        ? [
            {
              kind,
              key: kind,
              serialKey: definition.serialKey ?? null,
              runAt: nextClockRun(definition.clock, now),
              createdBy: 'clock',
            },
          ]
        : [],
    )

    if (tasks.length > 0) {
      await this.adapter.insertStanding({ tasks, now })
    }
  }

  /**
   * Claims and runs due tasks, one after the other, and returns how many. Reads the switches and
   * the online lanes afresh, and throws `E_SWITCH_UNAVAILABLE` when a switch it needs cannot be
   * read. With `background`, runs them side by side without waiting for them and trusts what it
   * read a few seconds ago, as the polling loop does.
   *
   * The switches are checked again before each claim, so one turned off stops the tasks left as soon
   * as `switchCacheMs` allows.
   */
  async processDue(
    options: {
      kinds?: KindSelection<TRegistry>
      now?: Date
      limit?: number
      background?: boolean
      deferWhenOnline?: readonly LaneDeferral[]
    } = {},
  ): Promise<number> {
    const direct = !options.background

    const candidates = await this.withoutDeferred(this.select(options.kinds), {
      deferrals: options.deferWhenOnline ?? this.deferrals,
      fresh: direct,
    })

    const limit = options.limit ?? 100
    let processed = 0

    while (processed < limit && this.state !== 'stopped') {
      if (this.active.size >= this.concurrency) {
        this.saturated = true
        break
      }

      const syntheticNow = options.now !== undefined
      const now = options.now ?? new Date()

      const kinds = await this.enabledKinds(candidates, {
        cache: !syntheticNow,
        fresh: syntheticNow || (direct && processed === 0),
        throwOnError: direct,
        now,
      })

      const task = await this.claim({ kinds, now })

      if (!task) {
        break
      }

      const run = this.run({ task, now: options.now })

      if (!options.background) {
        await run
      }

      processed += 1
    }

    return processed
  }

  /**
   * Takes back the tasks whose worker stopped extending their lease. They are queued again, or
   * `FAILED` once a one-off task has no retry left. Returns how many there were. Each batch of
   * `reclaimBatchSize` is a transaction of its own, with its own hooks.
   */
  async reclaimExpired(options: { now?: Date } = {}): Promise<number> {
    const now = options.now ?? new Date()
    const message: TaskReclaimMessage = { workerId: this.workerId }

    return await taskReclaimChannel.tracePromise(async () => {
      const reclaimed: TTask[] = []

      while (true) {
        const batch = await this.reclaimBatch(now)

        reclaimed.push(...batch)
        message.expired = reclaimed

        if (batch.length < this.config.options.reclaimBatchSize) {
          return reclaimed.length
        }
      }
    }, message)
  }

  private async reclaimBatch(now: Date): Promise<TTask[]> {
    const { expired, settled, failedTasks, stored, txResult } = await this.reclaim(now)
    const { handlers, hooks, telemetry } = this.config

    if (expired.length === 0) {
      return expired
    }

    if (hooks.onReclaimed) {
      await runAfterCommit(
        telemetry,
        { hook: 'onReclaimed', fields: { workerId: this.workerId } },
        () => hooks.onReclaimed?.({ expired, settled, failedTasks, txResult, now }),
      )
    }

    for (const [index, task] of failedTasks.entries()) {
      await handlers.abandon(stored[index] ?? task)
      await this.reportExhausted({
        task,
        outcome: {
          type: TASK_ATTEMPT_OUTCOMES.LEASE_LOST,
          code: TASK_ENGINE_CODES.LEASE_LOST,
        },
        now,
      })
    }

    await telemetry.runWithEvent(
      {
        operation: 'tasks.reclaim',
        workerId: this.workerId,
        reclaimed: {
          total: expired.length,
          requeued: expired.length - failedTasks.length,
          failed: failedTasks.length,
          lostWorkers: [...new Set(expired.map((task) => task.workerId))],
        },
        outcome: 'succeeded',
      },
      noop,
    )

    return expired
  }

  private async reclaim(now: Date) {
    const { handlers, hooks, options } = this.config

    const typed = (tasks: TTask[]) =>
      hooks.onReclaimedInTx || hooks.onReclaimed || hooks.onExhausted
        ? Promise.all(tasks.map((task) => handlers.typedOrStored(task)))
        : tasks

    return await this.adapter.transaction(async (tx) => {
      const lost = await this.adapter.lockExpired(tx, { now, limit: options.reclaimBatchSize })

      if (lost.length === 0) {
        return { expired: [], settled: [], failedTasks: [], stored: [], txResult: undefined }
      }

      const updated: TTask[] = []

      for (const task of lost) {
        updated.push(
          await this.adapter.updateTask(tx, {
            taskId: task.id,
            patch: {
              ...settleLostLease({
                task,
                now,
                retryLadderMs: this.registry[task.kind]?.retryLadderMs ?? options.retryLadderMs,
              }),
              claimToken: null,
              leaseUntil: null,
              workerId: null,
              updatedAt: now,
            },
          }),
        )
      }

      await this.adapter.insertAttempts(
        tx,
        lost.map((task) => ({
          taskId: task.id,
          number: task.runs,
          outcome: TASK_ATTEMPT_OUTCOMES.LEASE_LOST,
          code: TASK_ENGINE_CODES.LEASE_LOST,
          error: null,
          result: null,
          workerId: task.workerId,
          actorId: null,
          reason: null,
          traceId: null,
          startedAt: task.lastRunAt ?? now,
          endedAt: now,
        })),
      )

      const expired = await typed(lost)
      const settled = await typed(updated)
      const failed = (task: TTask) => task.state === TASK_STATES.FAILED
      const failedTasks = settled.filter(failed)

      const txResult: unknown = await hooks.onReclaimedInTx?.(tx, {
        expired,
        settled,
        failedTasks,
        now,
      })

      return { expired, settled, failedTasks, stored: updated.filter(failed), txResult }
    })
  }

  private select(kinds: KindSelection<TRegistry> | undefined): string[] {
    if (kinds === undefined) {
      return Object.keys(this.registry)
    }

    const names: string[] = Array.isArray(kinds) ? [...kinds] : Object.keys(kinds)

    assertKnownKinds(this.registry, names)

    return names
  }

  private async sampleBacklog() {
    if (!this.samplesBacklog) {
      return
    }

    const now = new Date()

    const [rows, switches] = await Promise.all([
      this.adapter.countByKind({ now }),
      this.readSwitches({ fresh: false, now }),
    ])

    // `stop()` cut the read short: every kind would look held.
    if (this.stopping.signal.aborted) {
      return
    }

    await this.reportSwitches(switches)

    this.config.telemetry.reportBacklog(
      taskBacklogPoints(
        summarizeKinds({
          rows,
          registry: this.registry,
          switchStates: switches.states,
          failures: [],
          lastRuns: [],
          now,
          lateAfterMs: this.config.options.lateAfterMs,
        }),
        now,
      ),
    )
  }

  private wakeUp() {
    this.woken = true
    this.wake?.()
  }

  /** Waits out the poll interval, or returns at once when a task was recorded meanwhile. */
  private async idle() {
    if (this.woken) {
      this.woken = false

      return
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.config.options.pollIntervalMs)

      this.wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.wake = null
    this.woken = false
  }

  private async poll(kinds: string[]) {
    const { backlogSampleMs, leaseMs, workerPresenceMs } = this.config.options

    const steps = [
      this.pollStep('presence', workerPresenceMs, () => this.markPresent()),
      this.pollStep('clocks', Number.POSITIVE_INFINITY, () => this.ensureStanding()),
      this.pollStep('reclaim', leaseMs / 4, () => this.reclaimExpired()),
      this.pollStep('backlog', backlogSampleMs, () => this.sampleBacklog()),
      this.pollStep('tasks', 0, () =>
        this.processDue({
          // SAFETY: `select` only keeps kinds of the registry.
          kinds: kinds as TaskKind<TRegistry>[],
          background: true,
        }),
      ),
    ]

    while (this.state !== 'stopped') {
      for (const step of steps) {
        await step()
      }

      await this.idle()
    }
  }

  /**
   * One part of the polling loop, run once it is `everyMs` old and again at each poll while it
   * fails. A failure never holds the other parts back. It is reported when it is the first of an
   * outage, and the end of the outage once every part works again.
   */
  private pollStep<TDone>(name: string, everyMs: number, run: () => Promise<TDone>) {
    let doneAt = Number.NEGATIVE_INFINITY

    return async () => {
      if (this.state === 'stopped' || Date.now() - doneAt < everyMs) {
        return
      }

      try {
        await run()
        doneAt = Date.now()
        await this.pollOutage.end(name)
      } catch (error) {
        await this.pollOutage.start({
          error,
          message: `The ${name} step of the worker fails. It is tried again at each poll.`,
          step: name,
        })
      }
    }
  }

  private run(input: { task: TTask; now: Date | undefined }) {
    const run: Promise<void> = this.runToEnd(input).finally(() => {
      this.active.delete(run)

      // A slot is free, or the serial key other tasks may be waiting for.
      if (this.saturated || input.task.serialKey !== null) {
        this.saturated = false
        this.wakeUp()
      }
    })

    this.active.add(run)

    return run
  }

  /** Never throws: a task that could not be settled keeps its lease, which takes it back. */
  private async runToEnd(input: { task: TTask; now: Date | undefined }) {
    try {
      await this.execute(input)
    } catch (error) {
      const { telemetry } = this.config

      if (this.reportedRuns.has(input.task)) {
        return
      }

      telemetry.log({
        level: 'error',
        message: `A run of ${input.task.kind} could not be settled.`,
        error: telemetry.sanitizeError(error),
        fields: { task: taskEventFields(input.task) },
      })
    }
  }

  /**
   * Leaves out the kinds whose switch is off. A kind without a switch always stays, whatever happens
   * to the switches. With `throwOnError`, throws when one of the kinds has a switch that cannot be
   * read, instead of reporting it and going by `switchOnError`.
   */
  private async enabledKinds(
    kinds: string[],
    options: { cache?: boolean; fresh: boolean; throwOnError: boolean; now: Date },
  ) {
    const keys = kinds.flatMap((kind) => switchKeyOf(this.registry[kind]) ?? [])

    if (keys.length === 0) {
      return kinds
    }

    const reading = await this.readSwitches(options)

    if (this.stopping.signal.aborted) {
      return []
    }

    if (options.throwOnError && reading.error && keys.some((key) => reading.unread.has(key))) {
      throw reading.error
    }

    if (!options.throwOnError) {
      await this.reportSwitches(reading)
    }

    return kinds.filter((kind) => {
      const key = switchKeyOf(this.registry[kind])

      return key === null || reading.states.get(key) === 'enabled'
    })
  }

  /** What the switches say, from the cache unless `fresh`. Never throws. */
  private async readSwitches(options: {
    cache?: boolean
    fresh: boolean
    now: Date
  }): Promise<SwitchReading> {
    const cache = options.cache ?? true

    if (!cache) {
      return await this.readSwitchStore({
        cache: false,
        generation: this.switchGeneration,
        now: options.now,
      })
    }

    if (!options.fresh) {
      if (this.switchCache && Date.now() < this.switchCache.expiresAt) {
        return this.switchCache
      }

      // With no cache, a read that started before this call is already too old.
      if (this.switchRead && this.config.options.switchCacheMs > 0) {
        return await this.switchRead
      }
    }

    this.forgetSwitches()

    const read = this.readSwitchStore({
      cache: true,
      generation: this.switchGeneration,
      now: options.now,
    })

    this.switchRead = read

    try {
      return await read
    } finally {
      if (this.switchRead === read) {
        this.switchRead = null
      }
    }
  }

  private async readSwitchStore(input: {
    cache: boolean
    generation: number
    now: Date
  }): Promise<SwitchReading> {
    const { cache, generation, now } = input
    const { switches, options } = this.config

    const { statuses, error } =
      switches && this.switchKeys.length > 0
        ? await switches.resolveSnapshot({
            keys: this.switchKeys,
            now,
            signal: this.stopping.signal,
          })
        : { statuses: [], error: null }

    const isCurrent = cache && generation === this.switchGeneration

    const used = statuses.map((status) =>
      isRead(status) || options.switchOnError === 'hold'
        ? status
        : (this.lastKnown.get(status.key) ?? status),
    )

    // A timed override that ends is read again at its wall-clock deadline, not once the cache is over.
    const ends = used.flatMap(({ until }) =>
      until !== null && until > now ? [until.getTime()] : [],
    )

    // A failure is remembered whatever `switchCacheMs` says: a store that hangs would otherwise
    // delay every claim of the kinds that do not need it.
    const cacheMs = error
      ? Math.max(options.switchCacheMs, options.switchReadTimeoutMs)
      : options.switchCacheMs

    const reading: SwitchReading = {
      states: new Map(used.map((status) => [status.key, switchStateAt(status, now)])),
      unread: new Set(statuses.filter((status) => !isRead(status)).map(({ key }) => key)),
      error,
      expiresAt: Math.min(Date.now() + cacheMs, ...ends),
    }

    if (isCurrent) {
      this.switchCache = reading

      for (const status of statuses.filter(isRead)) {
        this.lastKnown.set(status.key, status)
      }
    }

    return reading
  }

  /** Tells once that the switches cannot be read, then once that they can again. */
  private async reportSwitches({ error }: SwitchReading) {
    if (!error) {
      await this.switchOutage.end()

      return
    }

    await this.switchOutage.start({
      error,
      message:
        this.config.options.switchOnError === 'lastKnown'
          ? 'Some switches cannot be read, so the worker goes by what they last said.'
          : 'Some switches cannot be read, so the tasks of their kinds stay queued.',
    })
  }

  /** Makes the next claim read the switches again, whatever is being read now. */
  private forgetSwitches() {
    this.switchGeneration += 1
    this.switchCache = null
    this.switchRead = null
  }

  /** Leaves out the kinds of every lane another worker is online for. */
  private async withoutDeferred(
    kinds: string[],
    options: { deferrals: readonly LaneDeferral[]; fresh: boolean },
  ) {
    const deferred = new Set<string>()

    for (const { lane, kinds: laneKinds } of options.deferrals) {
      // A worker of the lane is the one the others defer to.
      if (!this.lanes.includes(lane) && (await this.laneOnline(lane, options))) {
        for (const kind of laneKinds) {
          deferred.add(kind)
        }
      }
    }

    return kinds.filter((kind) => !deferred.has(kind))
  }

  private async laneOnline(lane: string, options: { fresh: boolean }) {
    const cached = this.laneCache.get(lane)

    if (cached && !options.fresh && !this.isStale(cached)) {
      return cached.online
    }

    const online = await this.adapter.hasWorker({
      lane,
      seenAfter: new Date(Date.now() - this.config.options.workerStaleMs),
    })

    this.laneCache.set(lane, { online, readAt: Date.now() })

    return online
  }

  private isStale(cache: { readAt: number }) {
    return Date.now() - cache.readAt > this.config.options.switchCacheMs
  }

  private async claim(input: { kinds: string[]; now: Date }) {
    if (input.kinds.length === 0) {
      return null
    }

    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      try {
        return await this.adapter.claimTask({
          kinds: input.kinds,
          claimToken: randomUUID(),
          leaseUntil: new Date(input.now.getTime() + this.config.options.leaseMs),
          workerId: this.workerId,
          now: input.now,
        })
      } catch (error) {
        // Another worker just took this serial key. Tasks without it may still be due.
        if (!isUniqueViolation(error)) {
          throw error
        }
      }
    }

    return null
  }

  private async execute(input: { task: TTask; now: Date | undefined }) {
    const { task } = input
    const { telemetry } = this.config
    const message: TaskExecuteMessage = { task, workerId: this.workerId }

    await taskExecuteChannel.tracePromise(
      () =>
        telemetry.runInSpan(
          {
            name: `task ${task.kind}`,
            kind: 'consumer',
            task,
            attributes: spanAttributes(task, this.workerId),
          },
          () => this.runWithTaskEvent({ ...input, message }),
        ),
      message,
    )
  }

  /** Runs and settles a task inside its wide event, which tells an error once, then throws it. */
  private async runWithTaskEvent(input: {
    task: TTask
    now: Date | undefined
    message: TaskExecuteMessage
  }) {
    const { task } = input
    const { telemetry } = this.config

    const failure = await telemetry.runWithEvent(
      { operation: 'tasks.run', workerId: this.workerId, task: taskEventFields(task) },
      async (event) => {
        try {
          await this.runAndSettle({ ...input, event })

          return null
        } catch (error) {
          event.set({ outcome: 'failed', settle: 'failed' })
          event.error(telemetry.sanitizeError(error))

          if (emitsEvents(telemetry)) {
            this.reportedRuns.add(task)
          }

          return { error }
        }
      },
    )

    if (failure) {
      throw failure.error
    }
  }

  private async runAndSettle(input: {
    task: TTask
    now: Date | undefined
    message: TaskExecuteMessage
    event: OutboxEvent
  }) {
    const { event, message, task } = input
    const { telemetry } = this.config
    const definition = this.registry[task.kind]
    const startedAt = new Date()

    if (!definition) {
      throw new Error(`Task kind ${task.kind} is not registered.`)
    }

    const answer = await this.runHandler({ task, definition, event })
    // Before anything reports it: spans, events, channels and hooks only see this one.
    const outcome = storableOutcome(telemetry.redactOutcome(answer.outcome))
    const taskOutcome = outcomeEventFields(outcome)

    event.set({
      taskOutcome: answer.lost
        ? { ...taskOutcome, type: TASK_ATTEMPT_OUTCOMES.LEASE_LOST }
        : taskOutcome,
      outcome: taskEventOutcome(outcome),
    })

    message.outcome = outcome
    telemetry.tagSpan(outcomeAttributes(outcome))

    if (taskEventOutcome(outcome) === 'failed') {
      telemetry.failSpan(outcome.type)
    }

    await this.settle({ task, definition, outcome, startedAt, now: input.now ?? new Date() })
  }

  /**
   * Runs the handler under a heartbeat, and turns whatever happens into an outcome. `lost` says that
   * another worker may already hold the task.
   */
  private async runHandler(input: {
    task: TTask
    definition: AnyTaskKindDefinition
    event: OutboxEvent
  }): Promise<{ outcome: TaskOutcome<any>; lost: boolean }> {
    const { definition, event, task } = input
    const { handlers, telemetry } = this.config
    const attempt = new AbortController()
    const stopHeartbeat = this.startHeartbeat({ task, attempt, event })
    let stage: RunStage = 'payload'

    try {
      const typed = await handlers.typed(task, definition)

      stage = 'handler'

      const answer = await handlers.run(definition, typed, {
        signal: attempt.signal,
        workerId: this.workerId,
        fence: async () => {
          attempt.signal.throwIfAborted()
          await this.fence.assertHeld(task)
        },
      })

      stage = 'result'

      return { outcome: await checkOutcome(definition, task.kind, answer), lost: false }
    } catch (error) {
      const lost = attempt.signal.aborted
      const outcome = this.failedRun({ error, stage, lost })

      if (!lost) {
        const safe = telemetry.sanitizeError(error)

        event.error(safe)

        if (!emitsEvents(telemetry)) {
          telemetry.log({
            level: 'error',
            message: `A run of ${task.kind} failed unexpectedly.`,
            error: safe,
            fields: { task: taskEventFields(task), code: outcome.code },
          })
        }
      }

      return { outcome, lost }
    } finally {
      stopHeartbeat()
    }
  }

  private failedRun(input: { error: unknown; stage: RunStage; lost: boolean }) {
    const { error, lost, stage } = input
    const { message } = this.config.telemetry.sanitizeError(error)

    if (lost) {
      return taskRetry({ code: TASK_ENGINE_CODES.LEASE_LOST, error: message })
    }

    // The same stored payload is refused every time, and a refused result comes after the work was
    // done: running the handler again would not help the first and would repeat the second.
    if (error instanceof OutboxValidationError && stage !== 'handler') {
      return taskFail({
        code:
          stage === 'payload'
            ? TASK_ENGINE_CODES.INVALID_PAYLOAD
            : TASK_ENGINE_CODES.INVALID_RESULT,
        error: message,
      })
    }

    return taskRetry({ code: TASK_ENGINE_CODES.UNEXPECTED_ERROR, error: message })
  }

  /**
   * Extends the lease until stopped. Aborts the attempt as soon as another worker may hold the
   * task: the lease was taken, or it ran out while the database could not be reached.
   */
  private startHeartbeat(input: { task: TTask; attempt: AbortController; event: OutboxEvent }) {
    const { attempt, event, task } = input
    const { options, telemetry } = this.config
    const heartbeat = { failures: 0, lost: false }
    let leaseUntil = task.leaseUntil?.getTime() ?? Date.now() + options.leaseMs
    let extending = false

    const loseLease = () => {
      if (heartbeat.lost) {
        return
      }

      heartbeat.lost = true
      clearInterval(timer)
      telemetry.addSpanEvent('lease.lost', { 'lease.detected_by': 'heartbeat' })
      event.set({ heartbeat: { ...heartbeat } })
      attempt.abort(new TaskLeaseLostError())
    }

    const beat = async () => {
      if (extending) {
        // The database neither answered nor refused the last extension.
        if (Date.now() >= leaseUntil) {
          loseLease()
        }

        return
      }

      extending = true

      try {
        const extended = await this.extendLease(task)

        if (extended) {
          leaseUntil = extended.getTime()
        } else {
          loseLease()
        }
      } catch (error) {
        if (heartbeat.lost) {
          return
        }

        heartbeat.failures += 1
        event.set({
          heartbeat: { ...heartbeat, lastError: telemetry.sanitizeError(error).message },
        })

        if (Date.now() >= leaseUntil) {
          loseLease()
        }
      } finally {
        extending = false
      }
    }

    const timer = setInterval(() => {
      void beat()
    }, options.heartbeatMs)

    return () => {
      // Too late to lose anything: the handler already answered.
      heartbeat.lost = true
      clearInterval(timer)
    }
  }

  private async extendLease(task: TTask) {
    if (!task.claimToken) {
      return null
    }

    const leaseUntil = new Date(Date.now() + this.config.options.leaseMs)

    const extended = await this.adapter.extendLease({
      taskId: task.id,
      claimToken: task.claimToken,
      leaseUntil,
    })

    return extended ? leaseUntil : null
  }

  private async settle(input: {
    task: TTask
    definition: AnyTaskKindDefinition
    outcome: TaskOutcome<any>
    startedAt: Date
    now: Date
  }) {
    const { handlers, hooks, telemetry } = this.config
    const { now, outcome, task } = input
    const message: TaskSettleMessage = { task, workerId: this.workerId, outcome }

    const settled = await taskSettleChannel.tracePromise(async () => {
      const result = await this.settleInTransaction(input)

      message.next = result?.context.next ?? null

      return result
    }, message)

    if (!settled) {
      telemetry.addSpanEvent('lease.lost', { 'lease.detected_by': 'settle' })

      return
    }

    const { context, stored, txResult } = settled
    const event = settlementEvent({ outcome, next: context.next })

    if (event) {
      telemetry.addSpanEvent(event.name, event.attributes)
    }

    if (hooks.onSettled) {
      await runAfterCommit(
        telemetry,
        { hook: 'onSettled', fields: { task: { id: task.id, kind: task.kind } } },
        () => hooks.onSettled?.({ ...context, txResult }),
      )
    }

    if (context.next.state === TASK_STATES.FAILED) {
      await handlers.abandon(stored)
      await this.reportExhausted({ task: context.task, outcome, now })
    }

    if (
      context.next.state === TASK_STATES.QUEUED &&
      'runAt' in context.next &&
      context.next.runAt <= now
    ) {
      this.wakeUp()
    }
  }

  /** Null when the attempt no longer holds the task: nothing is written. */
  private async settleInTransaction(input: {
    task: TTask
    definition: AnyTaskKindDefinition
    outcome: TaskOutcome<any>
    startedAt: Date
    now: Date
  }) {
    const { definition, now, outcome, startedAt, task } = input
    const { hooks, options, telemetry } = this.config
    const { claimToken } = task

    if (!claimToken) {
      throw new Error(`Task ${task.id} was settled without a claim.`)
    }

    return await this.adapter.transaction(async (tx) => {
      const current = await this.adapter.lockTask(tx, { taskId: task.id, claimToken })

      if (!current) {
        return null
      }

      const next = settleTask({
        task: current,
        outcome,
        definition,
        now,
        retryLadderMs: options.retryLadderMs,
        standingRetryCapMs: options.standingRetryCapMs,
        retryJitter: options.retryJitter,
      })

      const stored = await this.adapter.updateTask(tx, {
        taskId: task.id,
        patch: { ...next, claimToken: null, leaseUntil: null, workerId: null, updatedAt: now },
      })

      const { code, reason } = outcomeEventFields(outcome)

      await this.adapter.insertAttempts(tx, [
        {
          taskId: task.id,
          number: current.runs,
          outcome: outcome.type,
          code: code ?? reason ?? null,
          error:
            'error' in outcome && outcome.error
              ? outcome.error.slice(0, options.errorMaxLength)
              : null,
          result: 'result' in outcome ? (outcome.result ?? null) : null,
          workerId: this.workerId,
          actorId: null,
          reason: null,
          traceId: telemetry.getCorrelationId(),
          startedAt,
          endedAt: now,
        },
      ])

      const hooked = hooks.onSettledInTx ?? hooks.onSettled ?? hooks.onExhausted

      const context: SettledContext<TTask> = {
        task: hooked ? await this.settledTask(stored, next) : stored,
        next,
        outcome,
        now,
      }

      const txResult: unknown = await hooks.onSettledInTx?.(tx, context)

      return { context, stored, txResult }
    })
  }

  /** The task a hook reads: its payload typed, and the result this settlement just gave it. */
  private async settledTask(stored: TTask, next: TaskSettlement): Promise<TTask> {
    const task = await this.config.handlers.typedOrStored(stored)

    return 'result' in next ? { ...task, result: next.result } : { ...task }
  }

  private async reportExhausted(input: ExhaustedContext<TTask>) {
    const { hooks, telemetry } = this.config

    if (hooks.onExhausted) {
      await runAfterCommit(
        telemetry,
        {
          hook: 'onExhausted',
          fields: { task: { id: input.task.id, kind: input.task.kind } },
        },
        () => hooks.onExhausted?.(input),
      )
    }
  }
}
