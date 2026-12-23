import {
  createMemoryAdapter,
  OutboxOverview,
  OutboxService,
  OutboxWorker,
  TASK_STATES,
} from '../src/index.js'
import type {
  AnyTaskRegistry,
  MemoryAdapter,
  OutboxEvent,
  OutboxLogEntry,
  OutboxTelemetry,
  OutboxWorkerConfig,
  TaskBacklogPoint,
  MemoryTransaction,
  OutboxTask,
} from '../src/index.js'

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

type Overrides<TRegistry extends AnyTaskRegistry, TSettled, TReclaimed> = Omit<
  Partial<
    OutboxWorkerConfig<
      TRegistry,
      OutboxTask,
      MemoryTransaction,
      Record<never, never>,
      Record<never, never>,
      TSettled,
      TReclaimed
    >
  >,
  'registry' | 'adapter'
> & { adapter?: MemoryAdapter }

/** The services of one registry over a database in memory. */
export const outbox = <TRegistry extends AnyTaskRegistry, TSettled = any, TReclaimed = any>(
  registry: TRegistry,
  overrides: Overrides<TRegistry, TSettled, TReclaimed> = {},
) => {
  const adapter = overrides.adapter ?? createMemoryAdapter()
  const config = { ...overrides, registry, adapter }

  return {
    adapter,
    service: new OutboxService(config),
    worker: new OutboxWorker(config),
    overview: new OutboxOverview(config),
    otherWorker: () => new OutboxWorker(config),
    only: () => {
      const [task, ...others] = adapter.tasks()

      if (!task || others.length > 0) {
        throw new Error(`Expected one task, found ${others.length + (task ? 1 : 0)}.`)
      }

      return task
    },
  }
}

/** Telemetry that keeps everything it is told. */
export const recordingTelemetry = () => {
  const events: Record<string, unknown>[] = []
  const errors: string[] = []
  const logs: OutboxLogEntry[] = []
  const spanEvents: { name: string; attributes?: Record<string, unknown> }[] = []
  const spans: { name: string; tags: Record<string, unknown>; failed?: string }[] = []
  const backlogs: TaskBacklogPoint[][] = []

  const telemetry: Partial<OutboxTelemetry> = {
    async runInSpan(span, run) {
      spans.push({ name: span.name, tags: { ...span.attributes } })

      return run()
    },
    addSpanEvent: (name, attributes) => {
      spanEvents.push({ name, attributes })
    },
    tagSpan: (attributes) => {
      Object.assign(spans.at(-1)?.tags ?? {}, attributes)
    },
    failSpan(reason) {
      const span = spans.at(-1)

      if (span) {
        span.failed = reason
      }
    },
    async runWithEvent(fields, run) {
      const event = { ...fields }

      events.push(event)

      const handle: OutboxEvent = {
        set: (more) => {
          Object.assign(event, more)
        },
        error: (error) => {
          errors.push(error.message)
          Object.assign(event, { error: error.message })
        },
      }

      return run(handle)
    },
    log: (entry) => {
      logs.push(entry)
    },
    reportBacklog: (points) => {
      backlogs.push(points)
    },
  }

  return { telemetry, events, errors, logs, spanEvents, spans, backlogs }
}

/** Telemetry of an application without wide events. */
export const loggingTelemetry = () => {
  const logs: OutboxLogEntry[] = []

  const telemetry: Partial<OutboxTelemetry> = {
    log: (entry) => {
      logs.push(entry)
    },
  }

  return { telemetry, logs }
}

/** Waits until the condition holds, or fails after two seconds. */
export const until = async (
  condition: () => boolean | Promise<boolean>,
  what = 'the condition',
) => {
  const deadline = Date.now() + 2000

  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}.`)
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 5)
    })
  }
}

export const deferred = <T = void>() => Promise.withResolvers<T>()

/** Hands a running task to another worker, as a reclaim followed by a claim does. */
export const steal = async (adapter: MemoryAdapter, taskId: string) => {
  await adapter.transaction(async (tx) => {
    await adapter.updateTask(tx, {
      taskId,
      patch: { state: TASK_STATES.RUNNING, claimToken: 'another', workerId: 'thief' },
    })
  })
}
