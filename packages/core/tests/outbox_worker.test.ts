import { afterEach, describe, expect, test, vi } from 'vite-plus/test'
import {
  createMemoryAdapter,
  DEFAULT_RETRY_LADDER_MS,
  defineTask,
  defineTasks,
  OutboxFence,
  taskAgain,
  taskDone,
  taskExecuteChannel,
  taskFail,
  TaskLeaseLostError,
  taskReclaimChannel,
  taskRetry,
  taskSettleChannel,
  taskSkip,
  taskWait,
} from '../src/index.js'
import type {
  AnyTaskRegistry,
  OutboxTask,
  OutboxWorker,
  TaskClock,
  TaskHandlerFunction,
  TaskRunContext,
} from '../src/index.js'
import {
  DAY_MS,
  deferred,
  HOUR_MS,
  loggingTelemetry,
  MINUTE_MS,
  outbox,
  recordingTelemetry,
  steal,
  until,
} from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const base = { createdBy: 'test' }
const at = (ms: number) => new Date(NOW.getTime() + ms)

const running: OutboxWorker<any, any, any, any, any>[] = []

/** Starts a worker that the end of the test stops. */
const started = <TWorker extends OutboxWorker<any, any, any, any, any>>(
  worker: TWorker,
  options: Parameters<TWorker['start']>[0] = {},
) => {
  running.push(worker)
  worker.start(options)

  return worker
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((worker) => worker.stop()))
})

const throwBroken = async () => {
  throw new Error('broken')
}

const mail = (handler: TaskHandlerFunction<OutboxTask>) =>
  defineTasks()({ mail: { internal: true, handler } })

describe('running a task', () => {
  test('claims it, runs it, settles it and files the attempt', async () => {
    const seen: { task: OutboxTask; context: TaskRunContext }[] = []

    const setup = outbox(
      mail(async (task, context) => {
        seen.push({ task, context })
        await context.fence()

        return taskDone({ sent: 1 })
      }),
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1', payload: { to: 'a' } })

    await expect(setup.worker.processDue()).resolves.toBe(1)
    expect(seen[0]?.task).toMatchObject({
      state: 'RUNNING',
      payload: { to: 'a' },
      runs: 1,
      workerId: setup.worker.workerId,
      claimToken: expect.any(String),
    })
    expect(seen[0]?.context).toMatchObject({ workerId: setup.worker.workerId })
    expect(setup.only()).toMatchObject({
      state: 'DONE',
      result: { sent: 1 },
      claimToken: null,
      leaseUntil: null,
      workerId: null,
      runs: 1,
    })
    expect(setup.adapter.attempts()).toMatchObject([
      { outcome: 'DONE', number: 1, result: { sent: 1 }, workerId: setup.worker.workerId },
    ])
    await expect(setup.worker.processDue()).resolves.toBe(0)
  })

  test('takes the oldest due task first, and leaves those of the future', async () => {
    const order: string[] = []

    const { service, worker } = outbox(
      mail(async (task) => {
        order.push(task.key)

        return taskDone()
      }),
    )

    for (const [key, ms] of [
      ['third', -1000],
      ['first', -3000],
      ['second', -2000],
      ['future', 1000],
    ] as const) {
      await service.record({ ...base, kind: 'mail', key, runAt: at(ms) })
    }

    await expect(worker.processDue({ now: NOW, limit: 2 })).resolves.toBe(2)
    await expect(worker.processDue({ now: NOW })).resolves.toBe(1)
    expect(order).toStrictEqual(['first', 'second', 'third'])
  })

  test('climbs the ladder, then fails with the last error', async () => {
    const abandoned: string[] = []
    const exhausted: unknown[] = []

    const setup = outbox(
      defineTasks()({
        mail: {
          internal: true,
          handler: {
            run: async () => {
              throw new Error('provider is down')
            },
            abandon: async (task) => {
              abandoned.push(task.state)
            },
          },
        },
      }),
      {
        hooks: {
          onExhausted: ({ task, outcome }) => {
            exhausted.push([task.state, outcome.type])
          },
        },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' }, { now: NOW })

    let now = NOW

    for (const delay of DEFAULT_RETRY_LADDER_MS) {
      await expect(setup.worker.processDue({ now })).resolves.toBe(1)

      now = new Date(now.getTime() + delay)

      expect(setup.only()).toMatchObject({
        state: 'QUEUED',
        runAt: now,
        code: 'UNEXPECTED_ERROR',
      })
      await expect(setup.worker.processDue({ now: new Date(now.getTime() - 1) })).resolves.toBe(0)
    }

    expect(abandoned).toStrictEqual([])
    await expect(setup.worker.processDue({ now })).resolves.toBe(1)
    expect(setup.only()).toMatchObject({ state: 'FAILED', runs: 8, consecutiveFailures: 8 })
    expect(abandoned).toStrictEqual(['FAILED'])
    expect(exhausted).toStrictEqual([['FAILED', 'RETRY']])
    expect(setup.adapter.attempts()).toHaveLength(8)
    expect(setup.adapter.attempts()[7]).toMatchObject({
      outcome: 'RETRY',
      code: 'UNEXPECTED_ERROR',
      error: 'provider is down',
    })
  })

  test('follows the ladder of its kind', async () => {
    const setup = outbox(
      defineTasks()({
        mail: {
          internal: true,
          retryLadderMs: [10],
          handler: async () => taskRetry({ code: 'DOWN' }),
        },
      }),
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' }, { now: NOW })
    await setup.worker.processDue({ now: NOW })

    expect(setup.only()).toMatchObject({ state: 'QUEUED', runAt: at(10) })

    await setup.worker.processDue({ now: at(10) })

    expect(setup.only().state).toBe('FAILED')
  })

  test('spreads its retries with `retryJitter`', async () => {
    const setup = outbox(
      mail(async () => taskRetry({ code: 'DOWN' })),
      { options: { retryJitter: 0.25 } },
    )

    const random = vi.spyOn(Math, 'random').mockReturnValue(0)

    try {
      await setup.service.record({ ...base, kind: 'mail', key: '1' }, { now: NOW })
      await setup.worker.processDue({ now: NOW })
    } finally {
      random.mockRestore()
    }

    expect(setup.only()).toMatchObject({ state: 'QUEUED', runAt: at(45_000) })
  })

  test('cuts a long error, after the telemetry made it safe', async () => {
    const setup = outbox(
      mail(async () => {
        throw new Error('secret'.repeat(200))
      }),
      {
        telemetry: {
          sanitizeError: (error) => new Error(String(error).replaceAll('secret', 'hidden')),
        },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    const error = setup.adapter.attempts()[0]?.error

    expect(error).toHaveLength(500)
    expect(error).not.toContain('secret')
  })

  test('stores the outcome as the telemetry redacted it', async () => {
    const setup = outbox(
      mail(async () => taskRetry({ code: 'DOWN', error: 'password=1' })),
      {
        telemetry: {
          redactOutcome: (outcome) => ({ ...outcome, error: 'redacted' }),
        },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.adapter.attempts()[0]?.error).toBe('redacted')
  })

  test('redacts an outcome once, before anything reports it', async () => {
    const { telemetry, events, spans, spanEvents } = recordingTelemetry()
    const seen: unknown[] = []
    let redactions = 0

    const setup = outbox(
      mail(async () => taskRetry({ code: 'KEY_secret', error: 'secret' })),
      {
        telemetry: {
          ...telemetry,
          redactOutcome: (outcome) => {
            redactions += 1

            return { ...outcome, code: 'KEY', error: 'hidden' }
          },
        },
        hooks: {
          onSettled: ({ outcome, next }) => {
            seen.push(outcome, next)
          },
        },
      },
    )

    const subscriber = {
      asyncEnd: ({ outcome }: { outcome?: unknown }) => {
        seen.push(outcome)
      },
    }

    taskExecuteChannel.subscribe(subscriber)
    taskSettleChannel.subscribe(subscriber)

    try {
      await setup.service.record({ ...base, kind: 'mail', key: '1' })
      await setup.worker.processDue()
    } finally {
      taskExecuteChannel.unsubscribe(subscriber)
      taskSettleChannel.unsubscribe(subscriber)
    }

    expect(redactions).toBe(1)
    expect(seen).toHaveLength(4)
    expect(spans[0]?.tags).toMatchObject({ 'task.code': 'KEY' })
    expect(
      JSON.stringify([seen, events, spans, spanEvents, setup.only(), setup.adapter.attempts()]),
    ).not.toContain('secret')
  })

  test('drops the null bytes Postgres refuses from a code and an error', async () => {
    const setup = outbox(mail(async () => taskRetry({ code: 'DO\0WN', error: 'no\0thing' })))

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only()).toMatchObject({ state: 'QUEUED', code: 'DOWN' })
    expect(setup.adapter.attempts()).toMatchObject([{ code: 'DOWN', error: 'nothing' }])
  })

  test.each([0, false, ''])('stores the result %o', async (result) => {
    const setup = outbox(mail(async () => taskDone(result)))

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only()).toMatchObject({ state: 'DONE', result })
    expect(setup.adapter.attempts()).toMatchObject([{ result }])
  })

  test('tells an error the handler did not expect in the event of the run, once', async () => {
    const { telemetry, errors, events, logs } = recordingTelemetry()

    const setup = outbox(mail(throwBroken), { telemetry })

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(errors).toStrictEqual(['broken'])
    expect(events).toMatchObject([
      { operation: 'tasks.run', error: 'broken', task: { kind: 'mail', key: '1' } },
    ])
    expect(logs).toStrictEqual([])
  })

  test('logs an error the handler did not expect when there are no events', async () => {
    const { telemetry, logs } = loggingTelemetry()

    const setup = outbox(mail(throwBroken), { telemetry })

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(logs).toMatchObject([
      {
        level: 'error',
        message: 'A run of mail failed unexpectedly.',
        error: { message: 'broken' },
        fields: { task: { kind: 'mail', key: '1' }, code: 'UNEXPECTED_ERROR' },
      },
    ])
  })

  test('retries a handler that returns no outcome', async () => {
    const setup = outbox({
      mail: { internal: true, handler: async () => undefined as never },
    })

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only()).toMatchObject({ state: 'QUEUED', code: 'UNEXPECTED_ERROR' })
    expect(setup.adapter.attempts()[0]?.error).toMatch(/outcome|undefined/u)
  })

  test('waits without spending a retry', async () => {
    const setup = outbox(mail(async () => taskWait({ reason: 'QUOTA', until: at(HOUR_MS) })))

    await setup.service.record({ ...base, kind: 'mail', key: '1' }, { now: NOW })
    await setup.worker.processDue({ now: NOW })

    expect(setup.only()).toMatchObject({
      state: 'QUEUED',
      waitReason: 'QUOTA',
      runAt: at(HOUR_MS),
      attempts: 0,
    })
    expect(setup.adapter.attempts()).toMatchObject([{ outcome: 'WAIT', code: 'QUOTA' }])
  })

  test('runs a task again when it was recorded while it ran', async () => {
    const seen: unknown[] = []

    const setup = outbox({
      mail: defineTask({
        internal: true,
        handler: async (task) => {
          seen.push(task.payload.v)

          if (seen.length === 1) {
            await setup.service.record({ ...base, kind: 'mail', key: '1', payload: { v: 2 } })
          }

          return taskDone()
        },
      }),
    })

    await setup.service.record({ ...base, kind: 'mail', key: '1', payload: { v: 1 } })
    await setup.worker.processDue({ limit: 1 })

    expect(setup.only()).toMatchObject({ state: 'QUEUED', dirty: false, payload: { v: 2 } })

    await setup.worker.processDue()

    expect(setup.only().state).toBe('DONE')
    expect(seen).toStrictEqual([1, 2])
  })
})

describe('building handlers', () => {
  test('asks the resolver for each class, wherever it comes from', async () => {
    class Handler {
      constructor(readonly name: string) {}

      async run() {
        return taskDone({ name: this.name })
      }
    }

    for (const handler of [Handler, async () => ({ default: Handler })]) {
      const setup = outbox(defineTasks()({ mail: { internal: true, handler } }), {
        resolveHandler: async (constructor) => new constructor('injected'),
      })

      await setup.service.record({ ...base, kind: 'mail', key: '1' })
      await setup.worker.processDue()

      expect(setup.only().result).toStrictEqual({ name: 'injected' })
    }
  })
})

describe('switches', () => {
  test('hold a kind while it is off, and let it go once on', async () => {
    const enabled = new Set<string>()

    const setup = outbox(
      defineTasks<'mailer'>()({ mail: { switch: 'mailer', handler: async () => taskDone() } }),
      { switchProvider: { enabledKeys: async () => new Set(enabled) } },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    await expect(setup.worker.processDue()).resolves.toBe(0)
    expect(setup.only()).toMatchObject({ state: 'QUEUED', attempts: 0 })

    enabled.add('mailer')

    await expect(setup.worker.processDue()).resolves.toBe(1)
  })

  test('are all on without a provider', async () => {
    const { service, worker } = outbox(
      defineTasks()({ mail: { switch: 'any', handler: async () => taskDone() } }),
    )

    await service.record({ ...base, kind: 'mail', key: '1' })

    await expect(worker.processDue()).resolves.toBe(1)
  })

  test('are read afresh by a direct call, and kept a while by the loop', async () => {
    let reads = 0

    const { worker } = outbox(
      mail(async () => taskDone()),
      {
        switchProvider: {
          async enabledKeys() {
            reads += 1

            return new Set()
          },
        },
      },
    )

    await worker.processDue({ background: true })
    await worker.processDue({ background: true })

    expect(reads).toBe(1)

    await worker.processDue()
    await worker.processDue()

    expect(reads).toBe(3)
  })
})

describe('the claim of a task', () => {
  test('is exclusive between workers', async () => {
    const runs: string[] = []

    const setup = outbox(
      mail(async (task) => {
        runs.push(task.key)

        return taskDone()
      }),
    )

    await setup.service.recordMany(
      Array.from({ length: 20 }, (_, index) => ({ ...base, kind: 'mail', key: `${index}` })),
    )
    await Promise.all([
      setup.worker.processDue(),
      setup.otherWorker().processDue(),
      setup.otherWorker().processDue(),
    ])

    expect(runs.toSorted()).toStrictEqual(
      Array.from({ length: 20 }, (_, index) => `${index}`).toSorted(),
    )
  })

  test('is exclusive for a serial key, even across kinds and workers', async () => {
    let active = 0
    let peak = 0

    const handler = async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => {
        setTimeout(resolve, 2)
      })
      active -= 1

      return taskDone()
    }

    const setup = outbox(
      defineTasks()({ a: { internal: true, handler }, b: { internal: true, handler } }),
      { options: { pollIntervalMs: 2 } },
    )

    await setup.service.recordMany(
      (['a', 'b', 'a', 'b'] as const).map((kind, index) => ({
        ...base,
        kind,
        key: `${index}`,
        serialKey: 'provider',
      })),
    )
    started(setup.worker)
    started(setup.otherWorker())
    await until(() => setup.adapter.tasks().every((task) => task.state === 'DONE'))

    expect(peak).toBe(1)
  })

  test('is nothing when another worker won the race for the serial key', async () => {
    const adapter = createMemoryAdapter()

    adapter.claimTask = async () => {
      throw new Error('query failed', { cause: { code: '23505' } })
    }

    const { service, worker } = outbox(
      mail(async () => taskDone()),
      { adapter },
    )

    await service.record({ ...base, kind: 'mail', key: '1' })

    await expect(worker.processDue()).resolves.toBe(0)
  })

  test('is tried again a few times when that race was lost, as other tasks may be due', async () => {
    const adapter = createMemoryAdapter()
    const { claimTask } = adapter
    let tries = 0
    let losses = 2

    adapter.claimTask = async (input) => {
      tries += 1

      if (losses > 0) {
        losses -= 1
        throw Object.assign(new Error('duplicate key'), { code: '23505' })
      }

      return claimTask(input)
    }

    const setup = outbox(
      mail(async () => taskDone()),
      { adapter },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    await expect(setup.worker.processDue({ limit: 1 })).resolves.toBe(1)
    expect(setup.only().state).toBe('DONE')

    tries = 0
    losses = Number.POSITIVE_INFINITY

    await expect(setup.worker.processDue()).resolves.toBe(0)
    expect(tries).toBe(3)
  })

  test('goes to the next task of a serial key as soon as the previous one ends', async () => {
    const setup = outbox(
      mail(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 1)
        })

        return taskDone()
      }),
      // A poll that never comes within the test: the end of a task is what claims the next one.
      { options: { pollIntervalMs: 60_000 } },
    )

    await setup.service.recordMany(
      ['1', '2', '3'].map((key) => ({
        ...base,
        kind: 'mail' as const,
        key,
        serialKey: 'provider',
      })),
    )
    started(setup.worker, { concurrency: 4 })
    await until(() => setup.adapter.tasks().every((task) => task.state === 'DONE'))

    expect(setup.adapter.attempts()).toHaveLength(3)
  })

  test('stops at the concurrency of the worker', async () => {
    const gate = deferred()

    const setup = outbox(
      mail(async () => {
        await gate.promise

        return taskDone()
      }),
      { options: { concurrency: 2 } },
    )

    await setup.service.recordMany(
      ['1', '2', '3'].map((key) => ({ ...base, kind: 'mail' as const, key })),
    )

    await expect(setup.worker.processDue({ background: true })).resolves.toBe(2)
    await expect(setup.worker.processDue({ background: true })).resolves.toBe(0)

    gate.resolve()
    await until(async () => (await setup.worker.processDue({ background: true })) === 1)
  })
})

const untilAborted = (signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
  })

describe('a lost lease', () => {
  const FAST = { heartbeatMs: 5, leaseMs: 40, fenceMarginMs: 0 }

  test('makes a late result count for nothing', async () => {
    const { telemetry, spanEvents } = recordingTelemetry()

    const setup = outbox(
      mail(async (task) => {
        await steal(setup.adapter, task.id)

        return taskDone({ late: true })
      }),
      { telemetry, hooks: { onSettledInTx: async () => settled.push('hook') } },
    )

    const settled: string[] = []

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only()).toMatchObject({ state: 'RUNNING', claimToken: 'another', result: null })
    expect(setup.adapter.attempts()).toStrictEqual([])
    expect(settled).toStrictEqual([])
    expect(spanEvents).toContainEqual({
      name: 'lease.lost',
      attributes: { 'lease.detected_by': 'settle' },
    })
  })

  test('stops the handler as soon as the heartbeat sees it', async () => {
    const { telemetry, events, spanEvents } = recordingTelemetry()
    let reason: unknown

    const setup = outbox(
      mail(async (task, { signal, fence }) => {
        await steal(setup.adapter, task.id)

        await expect(fence()).rejects.toBeInstanceOf(TaskLeaseLostError)

        try {
          return await untilAborted(signal)
        } catch (error) {
          reason = error
          throw error
        }
      }),
      { telemetry, options: FAST },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(reason).toBeInstanceOf(TaskLeaseLostError)
    expect(setup.only().claimToken).toBe('another')
    expect(spanEvents.map((event) => event.attributes?.['lease.detected_by'])).toContain(
      'heartbeat',
    )
    expect(events.find((event) => event.operation === 'tasks.run')).toMatchObject({
      taskOutcome: { type: 'LEASE_LOST', code: 'LEASE_LOST' },
      heartbeat: { failures: 0, lost: true },
      outcome: 'failed',
    })
  })

  test('is extended for as long as the handler runs', async () => {
    const setup = outbox(
      mail(async (_task, { signal, fence }) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 100)
        })
        signal.throwIfAborted()
        await fence()

        return taskDone()
      }),
      { options: FAST },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only()).toMatchObject({ state: 'DONE', runs: 1 })
  })

  test.each([
    [
      'refuses',
      async () => {
        throw new Error('no database')
      },
    ],
    ['never answers', () => new Promise<never>(() => {})],
  ])('stops the handler once it ran out while the database %s', async (_name, extendLease) => {
    const { telemetry, events } = recordingTelemetry()
    const adapter = createMemoryAdapter()
    const begun = Date.now()
    let stoppedAfter = 0

    adapter.extendLease = extendLease

    const setup = outbox(
      mail(async (_task, { signal }) => {
        try {
          return await untilAborted(signal)
        } finally {
          stoppedAfter = Date.now() - begun
        }
      }),
      { adapter, telemetry, options: FAST },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(stoppedAfter).toBeGreaterThanOrEqual(35)
    expect(events[0]).toMatchObject({ heartbeat: { lost: true } })
    // Nobody else took it, so the attempt could still be filed.
    expect(setup.only()).toMatchObject({ state: 'QUEUED', code: 'LEASE_LOST', attempts: 1 })
  })

  test('survives a database that comes back in time', async () => {
    const adapter = createMemoryAdapter()
    const { extendLease } = adapter
    let failures = 3

    adapter.extendLease = async (input) => {
      if (failures > 0) {
        failures -= 1
        throw new Error('no database')
      }

      return extendLease(input)
    }

    const setup = outbox(
      mail(async (_task, { signal }) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 80)
        })

        return signal.aborted ? taskFail({ code: 'ABORTED' }) : taskDone()
      }),
      { adapter, options: FAST },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only().state).toBe('DONE')
  })
})

const claimed = async (leaseUntil: Date) => {
  const setup = outbox(mail(async () => taskDone()))

  await setup.service.record({ ...base, kind: 'mail', key: '1' })

  const task = await setup.adapter.claimTask({
    kinds: ['mail'],
    claimToken: 'token',
    leaseUntil,
    workerId: 'w',
    now: new Date(),
  })

  if (!task) {
    throw new Error('Nothing was claimed.')
  }

  return { ...setup, fence: new OutboxFence({ adapter: setup.adapter }), id: task.id }
}

describe('the fence', () => {
  test('holds while the token, the state and the time left are right', async () => {
    const { adapter, fence, id } = await claimed(new Date(Date.now() + MINUTE_MS))

    const lost = (claimToken: string | null) =>
      expect(fence.assertHeld({ id, claimToken })).rejects.toBeInstanceOf(TaskLeaseLostError)

    await expect(fence.assertHeld({ id, claimToken: 'token' })).resolves.toBeUndefined()

    await lost('another')
    await lost(null)

    await adapter.transaction((tx) =>
      adapter.updateTask(tx, { taskId: id, patch: { state: 'QUEUED' } }),
    )
    await lost('token')
  })

  test('closes a few seconds before the lease ends', async () => {
    const short = await claimed(new Date(Date.now() + 4000))

    await expect(
      short.fence.assertHeld({ id: short.id, claimToken: 'token' }),
    ).rejects.toBeInstanceOf(TaskLeaseLostError)
  })
})

const lose = async (
  setup: { adapter: ReturnType<typeof createMemoryAdapter>; only: () => OutboxTask },
  attempts: number,
) => {
  await setup.adapter.transaction((tx) =>
    setup.adapter.updateTask(tx, {
      taskId: setup.only().id,
      patch: {
        state: 'RUNNING',
        attempts,
        claimToken: 'token',
        workerId: 'lost-worker',
        leaseUntil: at(-1),
      },
    }),
  )
}

describe('reclaiming', () => {
  test('queues a lost task again at once, keeping who lost it', async () => {
    const setup = outbox(mail(async () => taskDone()))

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await lose(setup, 2)

    await expect(setup.worker.reclaimExpired({ now: at(-1) })).resolves.toBe(0)
    await expect(setup.worker.reclaimExpired({ now: NOW })).resolves.toBe(1)
    expect(setup.only()).toMatchObject({
      state: 'QUEUED',
      runAt: NOW,
      attempts: 3,
      claimToken: null,
      leaseUntil: null,
      workerId: null,
      code: 'LEASE_LOST',
      settledAt: null,
    })
    expect(setup.adapter.attempts()).toMatchObject([
      { outcome: 'LEASE_LOST', code: 'LEASE_LOST', workerId: 'lost-worker', endedAt: NOW },
    ])
    await expect(setup.worker.reclaimExpired({ now: NOW })).resolves.toBe(0)
  })

  test('fails a task that has no retry left, then gives up its work', async () => {
    const calls: unknown[] = []
    const { telemetry, events } = recordingTelemetry()

    const setup = outbox(
      defineTasks()({
        mail: {
          internal: true,
          handler: {
            run: async () => taskDone(),
            abandon: async (task) => {
              calls.push(['abandon', task.state])
            },
          },
        },
      }),
      {
        telemetry,
        hooks: {
          async onReclaimedInTx(_tx, { expired, settled, failedTasks }) {
            calls.push([
              'in tx',
              expired.map((task) => task.workerId),
              settled.map((task) => task.state),
              setup.only().state,
            ])

            return failedTasks.length
          },
          onReclaimed: ({ txResult }) => {
            calls.push(['after', txResult, setup.only().state])
          },
          onExhausted: ({ outcome }) => {
            calls.push(['exhausted', outcome.type])
          },
        },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await lose(setup, 7)
    await setup.worker.reclaimExpired({ now: NOW })

    expect(setup.only()).toMatchObject({ state: 'FAILED', settledAt: NOW, attempts: 7 })
    expect(calls).toStrictEqual([
      ['in tx', ['lost-worker'], ['FAILED'], 'RUNNING'],
      ['after', 1, 'FAILED'],
      ['abandon', 'FAILED'],
      ['exhausted', 'LEASE_LOST'],
    ])
    expect(events).toMatchObject([
      {
        operation: 'tasks.reclaim',
        reclaimed: { total: 1, requeued: 0, failed: 1, lostWorkers: ['lost-worker'] },
      },
    ])
  })

  test.each([0, 7])(
    'runs a lost task once more when it was recorded meanwhile, after %i retries',
    async (attempts) => {
      const seen: unknown[] = []

      const setup = outbox(
        mail(async (task) => {
          seen.push(task.payload)

          return taskDone()
        }),
      )

      await setup.service.record({ ...base, kind: 'mail', key: '1', payload: { v: 1 } })
      await lose(setup, attempts)
      await setup.service.record({ ...base, kind: 'mail', key: '1', payload: { v: 2 } })

      expect(setup.only()).toMatchObject({ state: 'RUNNING', dirty: true })

      await setup.worker.reclaimExpired({ now: NOW })

      expect(setup.only()).toMatchObject({
        state: 'QUEUED',
        dirty: false,
        consecutiveFailures: 1,
        code: 'LEASE_LOST',
      })

      await setup.worker.processDue()

      expect(seen).toStrictEqual([{ v: 2 }])
      expect(setup.only().state).toBe('DONE')
    },
  )

  test('goes batch after batch, each in a transaction of its own', async () => {
    const batches: number[] = []
    const limits: number[] = []
    const adapter = createMemoryAdapter()
    const { lockExpired } = adapter

    adapter.lockExpired = async (tx, input) => {
      limits.push(input.limit)

      return lockExpired(tx, input)
    }

    const setup = outbox(
      mail(async () => taskDone()),
      {
        adapter,
        options: { reclaimBatchSize: 2 },
        hooks: { onReclaimedInTx: async (_tx, { expired }) => batches.push(expired.length) },
      },
    )

    for (const key of ['1', '2', '3', '4', '5']) {
      const { id } = await setup.service.record({ ...base, kind: 'mail', key })

      await adapter.transaction((tx) =>
        adapter.updateTask(tx, {
          taskId: id,
          patch: { state: 'RUNNING', claimToken: key, leaseUntil: at(-1) },
        }),
      )
    }

    await expect(setup.worker.reclaimExpired({ now: NOW })).resolves.toBe(5)
    expect(batches).toStrictEqual([2, 2, 1])
    expect(limits).toStrictEqual([2, 2, 2])
    expect(setup.adapter.tasks().every((task) => task.state === 'QUEUED')).toBeTruthy()
  })

  test('never fails a clock', async () => {
    const setup = outbox(
      defineTasks()({
        sync: { internal: true, clock: { every: HOUR_MS }, handler: async () => taskDone() },
      }),
    )

    await setup.worker.ensureStanding()
    await lose(setup, 7)
    await setup.worker.reclaimExpired({ now: NOW })

    expect(setup.only()).toMatchObject({ state: 'QUEUED', attempts: 7 })
  })

  test('leaves everything as it was when the hook fails', async () => {
    const setup = outbox(
      mail(async () => taskDone()),
      {
        hooks: {
          onReclaimedInTx: async () => {
            throw new Error('broken')
          },
        },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await lose(setup, 7)

    await expect(setup.worker.reclaimExpired({ now: NOW })).rejects.toThrow('broken')
    expect(setup.only()).toMatchObject({ state: 'RUNNING', claimToken: 'token' })
  })
})

describe('clocks', () => {
  const PARIS = { dailyAt: '04:00', timeZone: 'Europe/Paris' }

  const registry = (handler: TaskHandlerFunction<OutboxTask> = async () => taskDone()) =>
    defineTasks()({
      sync: { internal: true, clock: PARIS, serialKey: 'provider', handler },
      mail: { internal: true, handler },
    })

  test('are armed once, whatever the number of workers', async () => {
    const setup = outbox(registry())

    await Promise.all([
      setup.worker.ensureStanding({ now: NOW }),
      setup.otherWorker().ensureStanding({ now: NOW }),
    ])
    await setup.worker.ensureStanding({ now: at(DAY_MS) })

    expect(setup.only()).toMatchObject({
      kind: 'sync',
      key: 'sync',
      standing: true,
      serialKey: 'provider',
      createdBy: 'clock',
      runAt: new Date('2026-11-30T03:00:00Z'),
    })
  })

  test('re-arm after each run', async () => {
    const setup = outbox(registry(async () => taskSkip('NOTHING')))

    await setup.worker.ensureStanding({ now: NOW })
    await setup.worker.processDue({ now: new Date('2026-11-30T03:00:00Z') })

    expect(setup.only()).toMatchObject({
      state: 'QUEUED',
      code: 'NOTHING',
      runAt: new Date('2026-12-01T03:00:00Z'),
    })
  })

  test('do not re-arm a one-off task of their kind', async () => {
    const setup = outbox(registry())

    await setup.service.record({ ...base, kind: 'sync', key: 'by hand' })
    await setup.worker.processDue()

    expect(setup.only().state).toBe('DONE')
  })
})

describe('hooks', () => {
  const registry = mail(async () => taskDone({ sent: 1 }))

  test('see the settled task, in the transaction and after it', async () => {
    const calls: unknown[] = []

    const setup = outbox(registry, {
      hooks: {
        async onSettledInTx(tx, { task, next, outcome, now }) {
          calls.push([task.state, task.result, next.state, outcome.type, now, setup.only().state])
          await setup.service.recordIn(tx, { ...base, kind: 'mail', key: 'follow-up' })

          return 'from the transaction'
        },
        onSettled: ({ txResult }) => {
          calls.push([txResult, setup.adapter.tasks().length])
        },
      },
    })

    await setup.service.record({ ...base, kind: 'mail', key: '1' }, { now: NOW })
    await setup.worker.processDue({ now: NOW, limit: 1 })

    expect(calls).toStrictEqual([
      ['DONE', { sent: 1 }, 'DONE', 'DONE', NOW, 'RUNNING'],
      ['from the transaction', 2],
    ])
  })

  test('undo the settlement when they fail in the transaction', async () => {
    const { telemetry, errors, events, logs } = recordingTelemetry()
    const failedSpans: unknown[] = []

    const setup = outbox(registry, {
      telemetry: {
        ...telemetry,
        async runInSpan(_span, run) {
          try {
            return await run()
          } catch (error) {
            failedSpans.push(error)
            throw error
          }
        },
      },
      hooks: { onSettledInTx: throwBroken },
    })

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    // The lease takes the task back later.
    expect(setup.only()).toMatchObject({ state: 'RUNNING', claimToken: expect.any(String) })
    expect(setup.adapter.attempts()).toStrictEqual([])
    expect(events).toMatchObject([{ outcome: 'failed', settle: 'failed', error: 'broken' }])
    expect(errors).toStrictEqual(['broken'])
    expect(logs).toStrictEqual([])
    expect(failedSpans).toStrictEqual([new Error('broken')])
  })

  test('are logged once when they fail in the transaction and there are no events', async () => {
    const { telemetry, logs } = loggingTelemetry()
    const setup = outbox(registry, { telemetry, hooks: { onSettledInTx: throwBroken } })

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(logs).toMatchObject([
      {
        level: 'error',
        message: 'A run of mail could not be settled.',
        error: { message: 'broken' },
      },
    ])
  })

  test('are only logged when they fail after commit', async () => {
    const { telemetry, logs } = recordingTelemetry()
    const abandoned: string[] = []

    const setup = outbox(
      defineTasks()({
        mail: {
          internal: true,
          handler: {
            run: async () => taskFail({ code: 'REFUSED' }),
            abandon: async (task) => {
              abandoned.push(task.id)
            },
          },
        },
      }),
      { telemetry, hooks: { onSettled: throwBroken, onExhausted: throwBroken } },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await setup.worker.processDue()

    expect(setup.only().state).toBe('FAILED')
    expect(abandoned).toHaveLength(1)
    expect(logs.map((log) => log.message)).toStrictEqual([
      'The onSettled hook failed.',
      'The onExhausted hook failed.',
    ])
  })
})

describe('telemetry', () => {
  test('follows a task through its span, its event and its scheduled retry', async () => {
    const { telemetry, events, spans, spanEvents } = recordingTelemetry()

    const setup = outbox(
      mail(async () => taskRetry({ code: 'DOWN' })),
      { telemetry },
    )

    await setup.service.record(
      { ...base, kind: 'mail', key: '1', subject: { type: 'user', id: 'u1' }, causedBy: 'user:1' },
      { now: NOW },
    )
    await setup.worker.processDue({ now: NOW })

    expect(spans).toMatchObject([
      {
        name: 'task mail',
        failed: 'RETRY',
        tags: {
          'task.kind': 'mail',
          'task.key': '1',
          'task.attempt': 1,
          'task.run': 1,
          'task.subject.type': 'user',
          'task.subject.id': 'u1',
          'task.caused_by': 'user:1',
          'task.outcome': 'RETRY',
          'task.code': 'DOWN',
        },
      },
    ])
    expect(events).toMatchObject([
      {
        operation: 'tasks.run',
        task: { kind: 'mail', causedBy: 'user:1', subject: { type: 'user', id: 'u1' } },
        taskOutcome: { type: 'RETRY', code: 'DOWN' },
        outcome: 'failed',
      },
    ])
    expect(spanEvents.map((event) => event.name)).toStrictEqual([
      'task.recorded',
      'retry.scheduled',
    ])
  })

  test('traces a run and its settlement on diagnostics channels', async () => {
    const seen: unknown[] = []

    const onExecute = {
      asyncEnd: ({ outcome }: { outcome?: { type: string } }) => {
        seen.push(['execute', outcome?.type])
      },
    }

    const onSettle = {
      asyncEnd: ({ next }: { next?: { state: string } | null }) => {
        seen.push(['settle', next?.state])
      },
    }

    const onReclaim = {
      asyncEnd: ({ expired }: { expired?: readonly unknown[] }) => {
        seen.push(['reclaim', expired?.length])
      },
    }

    const setup = outbox(mail(async () => taskAgain({ at: new Date(Date.now() + HOUR_MS) })))

    taskExecuteChannel.subscribe(onExecute)
    taskSettleChannel.subscribe(onSettle)
    taskReclaimChannel.subscribe(onReclaim)

    try {
      await setup.service.record({ ...base, kind: 'mail', key: '1' })
      await setup.worker.processDue()
      await setup.worker.reclaimExpired()
    } finally {
      taskExecuteChannel.unsubscribe(onExecute)
      taskSettleChannel.unsubscribe(onSettle)
      taskReclaimChannel.unsubscribe(onReclaim)
    }

    expect(seen).toStrictEqual([
      ['settle', 'QUEUED'],
      ['execute', 'AGAIN'],
      ['reclaim', 0],
    ])
  })
})

describe('the polling loop', () => {
  const FAST = { pollIntervalMs: 5 }

  test('announces the worker with its lanes until it stops', async () => {
    const setup = outbox(
      mail(async () => taskDone()),
      { options: FAST },
    )

    await setup.adapter.saveWorker({ id: 'long gone', lanes: [], now: at(-DAY_MS * 400) })
    started(setup.worker, { lanes: ['sites'] })
    await until(() => setup.service.workerOnline({ lane: 'sites' }))

    expect(setup.adapter.workers().map((worker) => worker.id)).toStrictEqual([
      setup.worker.workerId,
    ])

    await setup.worker.stop()

    await expect(setup.service.workerOnline()).resolves.toBeFalsy()
    expect(() => setup.worker.start()).toThrow('cannot start again')
  })

  test('arms clocks, takes back lost tasks and samples the backlog of kinds it does not claim', async () => {
    const { telemetry, backlogs } = recordingTelemetry()

    const setup = outbox(
      defineTasks()({
        mail: { internal: true, handler: async () => taskDone() },
        site: { internal: true, clock: { every: HOUR_MS }, handler: async () => taskDone() },
      }),
      { telemetry, options: FAST },
    )

    const { id } = await setup.service.record({ ...base, kind: 'site', key: 'lost' })

    await setup.adapter.transaction((tx) =>
      setup.adapter.updateTask(tx, {
        taskId: id,
        patch: { state: 'RUNNING', attempts: 7, leaseUntil: at(-1), claimToken: 'x' },
      }),
    )
    await setup.service.record({ ...base, kind: 'site', key: 'not mine' })
    await setup.service.record({ ...base, kind: 'mail', key: 'mine' })
    started(setup.worker, { kinds: ['mail'] })
    await until(() => setup.adapter.tasks().some((task) => task.state === 'DONE'))

    expect(setup.adapter.tasks().map((task) => [task.key, task.state])).toStrictEqual([
      ['lost', 'FAILED'],
      ['not mine', 'QUEUED'],
      ['mine', 'DONE'],
      ['site', 'QUEUED'],
    ])
    expect(backlogs[0]?.map((point) => point.kind)).toStrictEqual(['mail', 'site'])
  })

  test('runs one task at a time with a concurrency of one, without waiting for the next poll', async () => {
    let active = 0
    let peak = 0

    const setup = outbox(
      mail(async () => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => {
          setTimeout(resolve, 1)
        })
        active -= 1

        return taskDone()
      }),
      // A poll that never comes within the test: a freed slot is what claims the next task.
      { options: { pollIntervalMs: 60_000 } },
    )

    await setup.service.recordMany(
      ['1', '2', '3'].map((key) => ({ ...base, kind: 'mail' as const, key })),
    )
    started(setup.worker, { concurrency: 1 })
    await until(() => setup.adapter.tasks().every((task) => task.state === 'DONE'))

    expect(peak).toBe(1)
  })

  test('waits for the running handlers before it stops', async () => {
    const gate = deferred()

    const setup = outbox(
      mail(async () => {
        await gate.promise

        return taskDone()
      }),
      { options: FAST },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    started(setup.worker)
    await until(() => setup.only().state === 'RUNNING')

    const stopped = setup.worker.stop()

    await setup.service.record({ ...base, kind: 'mail', key: 'too late' })
    gate.resolve()
    await stopped

    expect(setup.adapter.tasks().map((task) => task.state)).toStrictEqual(['DONE', 'QUEUED'])
  })

  test('is no longer seen as soon as it stops, while its handlers still run', async () => {
    const gate = deferred()

    const setup = outbox(
      mail(async () => {
        await gate.promise

        return taskDone()
      }),
      { options: FAST },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    started(setup.worker, { lanes: ['sites'] })
    await until(() => setup.only().state === 'RUNNING')

    const stopped = setup.worker.stop()

    await until(async () => !(await setup.service.workerOnline({ lane: 'sites' })))

    expect(setup.only().state).toBe('RUNNING')

    gate.resolve()
    await stopped

    expect(setup.only().state).toBe('DONE')
    expect(setup.adapter.workers()).toStrictEqual([])
  })

  test('runs due tasks whatever part of its upkeep fails, and tells it once', async () => {
    const { telemetry, errors, events, logs } = recordingTelemetry()
    const adapter = createMemoryAdapter()

    adapter.saveWorker = throwBroken
    adapter.insertStanding = throwBroken

    const setup = outbox(
      defineTasks()({
        mail: { internal: true, handler: async () => taskDone() },
        sync: { internal: true, clock: { every: HOUR_MS }, handler: async () => taskDone() },
      }),
      {
        adapter,
        options: FAST,
        telemetry: {
          ...telemetry,
          reportBacklog: () => {
            throw new Error('broken')
          },
        },
        hooks: { onReclaimedInTx: throwBroken },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await lose(setup, 0)

    const { id } = await setup.service.record({ ...base, kind: 'mail', key: '2' })

    started(setup.worker)
    await until(() => setup.adapter.tasks().some((task) => task.id === id && task.state === 'DONE'))

    expect(events.filter((event) => event.operation === 'tasks.poll')).toStrictEqual([
      {
        operation: 'tasks.poll',
        workerId: setup.worker.workerId,
        step: 'presence',
        outcome: 'failed',
        error: 'broken',
      },
    ])
    expect(errors).toStrictEqual(['broken'])
    expect(logs).toStrictEqual([])
  })

  test('recovers only when every part of its upkeep that failed works again', async () => {
    const { telemetry, events } = recordingTelemetry()
    const adapter = createMemoryAdapter()
    const { claimTask, saveWorker } = adapter
    const down = { presence: true, tasks: true }
    const failures = { presence: 0, tasks: 0 }

    adapter.saveWorker = async (input) => {
      if (down.presence) {
        failures.presence += 1
        throw new Error('no presence')
      }

      return saveWorker(input)
    }

    adapter.claimTask = async (input) => {
      if (down.tasks) {
        failures.tasks += 1
        throw new Error('no claim')
      }

      return claimTask(input)
    }

    const setup = outbox(
      mail(async () => taskDone()),
      { adapter, telemetry, options: { ...FAST, heartbeatMs: 1 } },
    )

    const outcomes = () =>
      events
        .filter((event) => event.operation === 'tasks.poll')
        .map(({ outcome, step }) => [outcome, step])

    started(setup.worker)
    await until(() => failures.presence > 1 && failures.tasks > 1)

    down.tasks = false
    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await until(() => setup.only().state === 'DONE')

    expect(outcomes()).toStrictEqual([['failed', 'presence']])

    down.presence = false
    await until(() => outcomes().length > 1)

    expect(outcomes()).toStrictEqual([
      ['failed', 'presence'],
      ['recovered', undefined],
    ])

    // Another outage is another report.
    down.tasks = true
    await until(() => outcomes().length > 2)

    expect(outcomes()[2]).toStrictEqual(['failed', 'tasks'])
  })

  test('logs an outage once, then its end, when there are no events', async () => {
    const { telemetry, logs } = loggingTelemetry()
    const adapter = createMemoryAdapter()
    const { claimTask } = adapter
    let failures = 0

    adapter.claimTask = async (input) => {
      if (failures < 4) {
        failures += 1
        throw new Error('no database')
      }

      return claimTask(input)
    }

    const setup = outbox(
      mail(async () => taskDone()),
      { adapter, telemetry, options: FAST },
    )

    started(setup.worker)
    await until(() => logs.length === 2)

    expect(logs).toMatchObject([
      { level: 'error', error: { message: 'no database' }, fields: { step: 'tasks' } },
      { level: 'info', message: 'Every step of the worker works again.' },
    ])
    // It names an event. In a log entry it would replace what the application calls its own.
    expect(logs.every((log) => !('operation' in (log.fields ?? {})))).toBeTruthy()
  })

  test('reports an outage once, then its end, and keeps running tasks', async () => {
    const { telemetry, events, logs } = recordingTelemetry()
    const adapter = createMemoryAdapter()
    const { claimTask } = adapter
    let down = true
    let failures = 0

    adapter.claimTask = async (input) => {
      if (down) {
        failures += 1
        throw new Error('no database')
      }

      return claimTask(input)
    }

    const setup = outbox(
      mail(async () => taskDone()),
      { adapter, telemetry, options: FAST },
    )

    const polls = () =>
      events
        .filter((event) => event.operation === 'tasks.poll')
        .map(({ outcome, error }) => ({ outcome, error }))

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    started(setup.worker)
    await until(() => failures >= 4)

    expect(polls()).toStrictEqual([{ outcome: 'failed', error: 'no database' }])

    down = false
    await until(() => setup.only().state === 'DONE')
    await until(() => polls().length === 2)

    expect(polls()[1]).toStrictEqual({ outcome: 'recovered', error: undefined })
    expect(logs).toStrictEqual([])
  })
})

const handler = async () => taskDone()

describe('a worker that could not work', () => {
  test.each([
    [{ concurrency: 0 }, 'concurrency'],
    [{ concurrency: Number.NaN }, 'concurrency'],
    [{ heartbeatMs: 1000, leaseMs: 1000 }, 'heartbeatMs'],
    [{ heartbeatMs: 0 }, 'heartbeatMs'],
    [{ heartbeatMs: 10, leaseMs: 1000, fenceMarginMs: 1000 }, 'fenceMarginMs'],
  ])('is refused for its options %o', (options, name) => {
    expect(() => outbox(mail(handler), { options })).toThrow(name)
  })

  test('is refused when it starts with no concurrency', () => {
    const { worker } = outbox(mail(handler))

    expect(() => worker.start({ concurrency: 0 })).toThrow('concurrency')
  })

  test.each<TaskClock>([
    { every: 0 },
    { every: -1 },
    { every: Number.NaN },
    { dailyAt: '25:00', timeZone: 'UTC' },
    { dailyAt: 'noon', timeZone: 'UTC' },
    { dailyAt: '04:00', timeZone: 'Europe/Nowhere' },
  ])('is refused for the clock %o', (clock) => {
    expect(() => outbox(defineTasks()({ sync: { internal: true, clock, handler } }))).toThrow(
      'The clock of sync is invalid',
    )
  })

  test('is refused for a kind the registry does not have', async () => {
    const { worker } = outbox<AnyTaskRegistry>(mail(handler))

    expect(() => worker.start({ kinds: ['mial'] })).toThrow('mial')
    await expect(worker.processDue({ kinds: ['mial'] })).rejects.toMatchObject({
      code: 'E_TASK_KIND_UNKNOWN',
    })
  })
})

describe('lanes', () => {
  const registry = {
    mail: { internal: true, handler: async () => taskDone() },
    site: { internal: true, handler: async () => taskDone() },
  } as const satisfies AnyTaskRegistry

  const deferWhenOnline = [{ lane: 'sites', kinds: ['site'] }]

  test('leave their kinds to a specialized worker while it is seen', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'site', key: '1' })
    await setup.adapter.saveWorker({ id: 'builder', lanes: ['sites'], now: new Date() })

    await expect(setup.worker.processDue({ deferWhenOnline })).resolves.toBe(0)
    await expect(
      setup.worker.processDue({ deferWhenOnline: [{ lane: 'x', kinds: ['site'] }] }),
    ).resolves.toBe(1)
  })

  test('fail over once it is gone', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'site', key: '1' })
    await setup.adapter.saveWorker({
      id: 'builder',
      lanes: ['sites'],
      now: new Date(Date.now() - MINUTE_MS),
    })

    await expect(setup.worker.processDue({ deferWhenOnline })).resolves.toBe(1)
  })

  test('are looked up afresh by a direct call, and kept a while by the loop', async () => {
    const adapter = createMemoryAdapter()
    const { hasWorker } = adapter
    let reads = 0

    adapter.hasWorker = async (input) => {
      reads += 1

      return hasWorker(input)
    }

    const setup = outbox(registry, { adapter })

    await setup.worker.processDue({ background: true, deferWhenOnline })
    await setup.worker.processDue({ background: true, deferWhenOnline })

    expect(reads).toBe(1)

    await setup.worker.processDue({ deferWhenOnline })

    expect(reads).toBe(2)
  })

  test('split the work between two running workers', async () => {
    const setup = outbox(registry, { options: { pollIntervalMs: 5, switchCacheMs: 0 } })
    const builder = started(setup.otherWorker(), { kinds: ['site'], lanes: ['sites'] })

    await until(() => setup.service.workerOnline({ lane: 'sites' }))
    started(setup.worker, { deferWhenOnline })
    await setup.service.recordMany([
      { ...base, kind: 'site', key: '1' },
      { ...base, kind: 'mail', key: '2' },
    ])
    await until(() => setup.adapter.tasks().every((task) => task.state === 'DONE'))

    const by = (key: string) => {
      const task = setup.adapter.tasks().find((each) => each.key === key)

      return setup.adapter.attempts().find((attempt) => attempt.taskId === task?.id)?.workerId
    }

    expect(by('1')).toBe(builder.workerId)
    expect(by('2')).toBe(setup.worker.workerId)

    await builder.stop()
    await setup.service.record({ ...base, kind: 'site', key: '3' })
    await until(() => by('3') === setup.worker.workerId)

    expect(by('3')).toBe(setup.worker.workerId)
  })
})
