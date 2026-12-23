import { randomUUID } from 'node:crypto'
import {
  createMemorySwitchStore,
  DEFAULT_RETRY_LADDER_MS,
  defineSwitches,
  defineTasks,
  isUniqueViolation,
  OutboxSwitches,
  taskAgain,
  taskDone,
  taskFail,
  TaskLeaseLostError,
  taskRetry,
  taskSkip,
  taskWait,
} from '@adonis-outbox/core'
import type { TaskHandlerFunction } from '@adonis-outbox/core'
import { eq } from 'drizzle-orm'
import { describe, expect, test } from 'vite-plus/test'
import { createOutboxSchema } from '../src/index.js'
import { DAY_MS, deferred, HOUR_MS, MINUTE_MS, until, useDatabase, useOutbox } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const by = { createdBy: 'test' }

const schema = createOutboxSchema()
const database = useDatabase({ schema })

const { adapter, attempts, change, only, outbox, rows, steal } = useOutbox(database, { schema })

const mail = (handler: TaskHandlerFunction) => defineTasks()({ mail: { handler } })

const claim = (input: Partial<Parameters<typeof adapter.claimTask>[0]> = {}) =>
  adapter.claimTask({
    kinds: ['mail'],
    claimToken: randomUUID(),
    leaseUntil: at(MINUTE_MS),
    workerId: 'w',
    now: NOW,
    ...input,
  })

const hasOpenTasks = async () => {
  const counts = await adapter.countByKind({ now: new Date() })

  return counts.length > 0
}

describe('running a task', () => {
  test('claims it, runs it, settles it and files the attempt', async () => {
    const { service, worker } = outbox(
      mail(async (task, context) => {
        await context.fence()

        return taskDone({ key: task.key, state: task.state, runs: task.runs, list: [1, 'a'] })
      }),
    )

    await service.record({ ...by, kind: 'mail', key: '1' })

    await expect(worker.processDue()).resolves.toBe(1)

    const result = { key: '1', state: 'RUNNING', runs: 1, list: [1, 'a'] }

    const task = await only()

    expect(task).toMatchObject({
      state: 'DONE',
      result,
      runs: 1,
      claimToken: null,
      leaseUntil: null,
      workerId: null,
      lastRunAt: expect.any(Date),
      lastOkAt: expect.any(Date),
      settledAt: expect.any(Date),
    })
    await expect(attempts()).resolves.toStrictEqual([
      {
        id: expect.any(String),
        taskId: task.id,
        number: 1,
        outcome: 'DONE',
        code: null,
        error: null,
        result,
        workerId: worker.workerId,
        actorId: null,
        reason: null,
        traceId: null,
        startedAt: expect.any(Date),
        endedAt: expect.any(Date),
      },
    ])
    await expect(worker.processDue()).resolves.toBe(0)
  })

  test('takes the oldest due task first, and only the kinds it claims', async () => {
    const order: string[] = []

    const handler = async (task: { key: string }) => {
      order.push(task.key)

      return taskDone()
    }

    const { service, worker } = outbox(
      defineTasks()({
        mail: { handler },
        sms: { handler },
      }),
    )

    for (const [key, ms] of [
      ['third', -1000],
      ['first', -3000],
      ['second', -2000],
      ['future', 1],
    ] as const) {
      await service.record({ ...by, kind: 'mail', key, runAt: at(ms) })
    }

    await service.record({ ...by, kind: 'sms', key: 'other', runAt: at(-9000) })

    await expect(worker.processDue({ now: NOW, limit: 2, kinds: ['mail'] })).resolves.toBe(2)
    await expect(worker.processDue({ now: NOW, kinds: ['mail'] })).resolves.toBe(1)
    expect(order).toStrictEqual(['first', 'second', 'third'])
    await expect(claim({ kinds: [] })).resolves.toBeNull()
  })

  test('climbs the whole ladder, then fails with the last error', async () => {
    const { service, worker } = outbox(
      mail(async () => taskRetry({ code: 'DOWN', error: 'provider is down' })),
    )

    await service.record({ ...by, kind: 'mail', key: '1' }, { now: NOW })

    let now = NOW

    expect(DEFAULT_RETRY_LADDER_MS).toStrictEqual([
      MINUTE_MS,
      5 * MINUTE_MS,
      30 * MINUTE_MS,
      2 * HOUR_MS,
      6 * HOUR_MS,
      12 * HOUR_MS,
      DAY_MS,
    ])

    for (const [index, delay] of DEFAULT_RETRY_LADDER_MS.entries()) {
      await expect(worker.processDue({ now })).resolves.toBe(1)

      now = new Date(now.getTime() + delay)

      await expect(only()).resolves.toMatchObject({
        state: 'QUEUED',
        runAt: now,
        attempts: index + 1,
        consecutiveFailures: index + 1,
        code: 'DOWN',
      })
      await expect(worker.processDue({ now: new Date(now.getTime() - 1) })).resolves.toBe(0)
    }

    await expect(worker.processDue({ now })).resolves.toBe(1)
    await expect(only()).resolves.toMatchObject({
      state: 'FAILED',
      runs: 8,
      consecutiveFailures: 8,
      settledAt: now,
      code: 'DOWN',
    })

    const filed = await attempts()

    expect(filed.map((attempt) => attempt.number)).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(filed.at(-1)).toMatchObject({
      outcome: 'RETRY',
      code: 'DOWN',
      error: 'provider is down',
    })
  })

  test('waits without spending a retry, then keeps the ladder where it was', async () => {
    const answers = [
      taskRetry({ code: 'DOWN', result: { step: 1 } }),
      taskWait({ reason: 'QUOTA', until: at(2 * HOUR_MS) }),
      taskWait({ reason: 'QUOTA', until: at(3 * HOUR_MS) }),
      taskDone(),
    ]

    const { service, worker } = outbox(mail(async () => answers.shift() ?? taskSkip('none left')))

    await service.record({ ...by, kind: 'mail', key: '1' }, { now: NOW })
    await worker.processDue({ now: NOW })

    await expect(only()).resolves.toMatchObject({ attempts: 1, result: { step: 1 } })

    for (const hour of [1, 2]) {
      await worker.processDue({ now: at(hour * HOUR_MS) })

      await expect(only()).resolves.toMatchObject({
        state: 'QUEUED',
        attempts: 1,
        waitReason: 'QUOTA',
        runAt: at((hour + 1) * HOUR_MS),
        result: { step: 1 },
      })
    }

    const claimed = await claim({ now: at(3 * HOUR_MS) })

    expect(claimed).toMatchObject({ waitReason: null, runs: 4 })
    await expect(attempts()).resolves.toMatchObject([
      { outcome: 'RETRY', result: { step: 1 } },
      { outcome: 'WAIT', code: 'QUOTA', result: null },
      { outcome: 'WAIT', code: 'QUOTA' },
    ])
  })

  test('stores the other endings: skipped, failed at once, and again later', async () => {
    const outcomes = {
      skip: taskSkip('NOTHING_TO_DO'),
      fail: taskFail({ code: 'REFUSED', error: 'no such address' }),
      again: taskAgain({ at: at(DAY_MS), result: { page: 2 } }),
    }

    const { service, worker } = outbox(
      defineTasks()({
        skip: { handler: async () => outcomes.skip },
        fail: { handler: async () => outcomes.fail },
        again: { handler: async () => outcomes.again },
      }),
    )

    for (const kind of ['skip', 'fail', 'again'] as const) {
      await service.record({ ...by, kind, key: '1' }, { now: NOW })
    }

    await worker.processDue({ now: NOW })

    const all = await rows()
    const stored = new Map(all.map((task) => [task.kind, task]))

    expect(stored.get('skip')).toMatchObject({ state: 'SKIPPED', code: 'NOTHING_TO_DO' })
    expect(stored.get('fail')).toMatchObject({ state: 'FAILED', code: 'REFUSED', attempts: 0 })
    expect(stored.get('again')).toMatchObject({
      state: 'QUEUED',
      runAt: at(DAY_MS),
      result: { page: 2 },
    })
  })
})

test.each([0, false, ''])('stores the result %o', async (result) => {
  const { service, worker } = outbox(mail(async () => taskDone(result)))

  await service.record({ ...by, kind: 'mail', key: '1' })
  await worker.processDue()

  await expect(only()).resolves.toMatchObject({ state: 'DONE', result })
  await expect(attempts()).resolves.toMatchObject([{ outcome: 'DONE', result }])
})

test('files a run whose error, code or result holds a null byte', async () => {
  const { service, worker } = outbox(
    mail(async (task) =>
      task.key === 'error'
        ? taskFail({ code: 'DO\0WN', error: 'no\0thing' })
        : taskDone({ text: 'a\0b' }),
    ),
  )

  await service.recordMany([
    { ...by, kind: 'mail', key: 'error' },
    { ...by, kind: 'mail', key: 'result' },
  ])
  await worker.processDue()

  const stored = await rows()

  // Recorded by one statement, so in no order of their own.
  expect(stored.map((task) => [task.key, task.state, task.code]).toSorted()).toStrictEqual([
    ['error', 'FAILED', 'DOWN'],
    ['result', 'FAILED', 'INVALID_RESULT'],
  ])
})

test('takes lost tasks back batch after batch', async () => {
  const batches: number[] = []

  const { createWorker, service } = outbox(mail(async () => taskDone()))

  const worker = createWorker({
    options: { reclaimBatchSize: 2 },
    hooks: { onReclaimedInTx: async (_tx, { expired }) => batches.push(expired.length) },
  })

  await service.recordMany(
    ['1', '2', '3', '4', '5'].map((key) => ({ ...by, kind: 'mail' as const, key, runAt: NOW })),
  )

  for (let index = 0; index < 5; index += 1) {
    await claim({ leaseUntil: at(index) })
  }

  await expect(worker.reclaimExpired({ now: at(MINUTE_MS) })).resolves.toBe(5)
  expect(batches).toStrictEqual([2, 2, 1])
})

describe('switches', () => {
  test('hold a kind while it is off, and let it go once on', async () => {
    const catalog = defineSwitches({ mailer: { default: 'disabled' } })
    const switches = new OutboxSwitches({ ...catalog, store: createMemorySwitchStore() })

    const { overview, service, worker } = outbox(
      defineTasks(catalog)({ mail: { switch: 'mailer', handler: async () => taskDone() } }),
      { switches },
    )

    await service.record({ ...by, kind: 'mail', key: '1' })

    await expect(worker.processDue()).resolves.toBe(0)
    await expect(only()).resolves.toMatchObject({ state: 'QUEUED', runs: 0 })
    await expect(overview.overview()).resolves.toMatchObject({ totals: { held: 1, queued: 0 } })

    await switches.enable('mailer', { reason: 'The provider is back.' })

    await expect(worker.processDue()).resolves.toBe(1)
    await expect(only()).resolves.toMatchObject({ state: 'DONE' })
  })
})

describe('many workers', () => {
  test('never give one task to two of them', async () => {
    const ran: string[] = []

    const { createWorker, service } = outbox(
      mail(async (task) => {
        ran.push(task.key)

        return taskDone()
      }),
    )

    const keys = Array.from({ length: 60 }, (_, index) => `k${index}`)

    await service.recordMany(keys.map((key) => ({ ...by, kind: 'mail' as const, key })))

    const workers = Array.from({ length: 8 }, (_, index) =>
      createWorker({ workerId: `worker-${index}` }),
    )

    // A worker stops when every due task is locked by another, so they go on until none is left.
    while (await hasOpenTasks()) {
      await Promise.all(workers.map((worker) => worker.processDue()))
    }

    expect(ran.toSorted()).toStrictEqual(keys.toSorted())

    const stored = await rows()

    expect(stored.every((task) => task.runs === 1 && task.state === 'DONE')).toBeTruthy()
  })

  test('skip a task another transaction holds, without waiting for it', async () => {
    const { service } = outbox(mail(async () => taskDone()))
    const held = await service.record({ ...by, kind: 'mail', key: 'held', runAt: at(-2) })
    const free = await service.record({ ...by, kind: 'mail', key: 'free', runAt: at(-1) })

    await adapter.transaction(async (tx) => {
      await adapter.lockTask(tx, { taskId: held.id })

      await expect(claim()).resolves.toMatchObject({ id: free.id })
      await expect(claim()).resolves.toBeNull()
    })

    await expect(claim()).resolves.toMatchObject({ id: held.id })
  })
})

describe('the claim token', () => {
  test('refuses the result of a worker whose task was taken over', async () => {
    const started = deferred()
    const release = deferred()

    const { service, worker } = outbox(
      mail(async () => {
        started.resolve()
        await release.promise

        return taskDone({ from: 'late' })
      }),
    )

    const { id } = await service.record({ ...by, kind: 'mail', key: '1' })
    const run = worker.processDue()

    await started.promise
    await steal(id)
    release.resolve()
    await run

    await expect(only()).resolves.toMatchObject({
      state: 'RUNNING',
      workerId: 'thief',
      result: null,
    })
    await expect(attempts()).resolves.toStrictEqual([])
  })

  test('stops a handler at its next heartbeat, and at its next fence', async () => {
    const started = deferred()
    const reasons: unknown[] = []

    const { service, worker } = outbox(
      mail(async (_task, { fence, signal }) => {
        const aborted = new Promise((resolve) => {
          signal.addEventListener('abort', resolve)
        })

        started.resolve()
        await aborted
        reasons.push(signal.reason)
        await fence()

        return taskDone()
      }),
      { options: { heartbeatMs: 20 } },
    )

    const { id } = await service.record({ ...by, kind: 'mail', key: '1' })
    const run = worker.processDue()

    await started.promise
    await steal(id)
    await run

    expect(reasons).toStrictEqual([expect.any(TaskLeaseLostError)])
    await expect(only()).resolves.toMatchObject({ state: 'RUNNING', workerId: 'thief' })
  })

  test('extends and checks the lease only for its holder', async () => {
    const { service } = outbox(mail(async () => taskDone()))

    await service.record({ ...by, kind: 'mail', key: '1' }, { now: NOW })

    const claimed = await claim()
    const taskId = claimed?.id ?? ''
    const claimToken = claimed?.claimToken ?? ''
    const stranger = randomUUID()
    const leaseUntil = at(HOUR_MS)

    await expect(
      adapter.extendLease({ taskId, claimToken: stranger, leaseUntil }),
    ).resolves.toBeFalsy()
    await expect(adapter.extendLease({ taskId, claimToken, leaseUntil })).resolves.toBeTruthy()
    await expect(only()).resolves.toMatchObject({ leaseUntil })

    await expect(
      adapter.holdsLease({ taskId, claimToken, leaseAfter: at(HOUR_MS - 1) }),
    ).resolves.toBeTruthy()
    await expect(
      adapter.holdsLease({ taskId, claimToken, leaseAfter: leaseUntil }),
    ).resolves.toBeFalsy()
    await expect(
      adapter.holdsLease({ taskId, claimToken: stranger, leaseAfter: NOW }),
    ).resolves.toBeFalsy()

    await adapter.transaction(async (tx) => {
      await expect(adapter.lockTask(tx, { taskId, claimToken })).resolves.toMatchObject({
        id: taskId,
      })
      await expect(adapter.lockTask(tx, { taskId, claimToken: stranger })).resolves.toBeNull()
    })

    await change(taskId, { state: 'QUEUED' })

    await expect(adapter.extendLease({ taskId, claimToken, leaseUntil })).resolves.toBeFalsy()
    await expect(adapter.holdsLease({ taskId, claimToken, leaseAfter: NOW })).resolves.toBeFalsy()
  })
})

const recordSerial = async () => {
  const { service } = outbox(mail(async () => taskDone()))

  for (const [key, serialKey] of [
    ['a1', 'a'],
    ['a2', 'a'],
    ['b1', 'b'],
    ['free', null],
  ] as const) {
    await service.record({ ...by, kind: 'mail', key, serialKey }, { now: NOW })
  }
}

/** Claims a task, and answers what went wrong. */
const claimError = async (): Promise<unknown> => {
  try {
    await claim()

    return null
  } catch (error) {
    return error
  }
}

describe('serial keys', () => {
  test('run one task at a time, and let the others pass', async () => {
    await recordSerial()

    const claimed = [await claim(), await claim(), await claim()]
    const serials = claimed.map((task) => task?.serialKey ?? null)

    expect(serials.toSorted()).toStrictEqual(['a', 'b', null].toSorted())
    await expect(claim()).resolves.toBeNull()

    const first = claimed.find((task) => task?.serialKey === 'a')

    await change(first?.id ?? '', { state: 'DONE' })

    await expect(claim()).resolves.toMatchObject({ serialKey: 'a' })
  })

  test('let one worker through when two race for the same key', async () => {
    const { service } = outbox(mail(async () => taskDone()))

    for (const key of ['a1', 'a2']) {
      await service.record({ ...by, kind: 'mail', key, serialKey: 'a' }, { now: NOW })
    }

    const { tasks } = schema
    const locked = deferred()
    const release = deferred()
    const [first] = await rows()

    // Takes `a1` as a claim does, and holds it uncommitted: the other claim cannot see it run.
    const winner = database.db.transaction(async (tx) => {
      await tx
        .update(tasks)
        .set({ state: 'RUNNING' })
        .where(eq(tasks.id, first?.id ?? ''))
      locked.resolve()
      await release.promise
    })

    await locked.promise

    // `a2` waits on the unique index, then loses once `a1` is committed.
    const loser = claimError()

    await until(async () => {
      const { rows: waiting } = await database.pool.query(
        `select 1 from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%outbox_task%'`,
      )

      return waiting.length > 0
    }, 'the claim to wait')
    release.resolve()
    await winner

    expect(isUniqueViolation(await loser)).toBeTruthy()
  })

  test('never overlap under many workers', async () => {
    let active = 0
    let most = 0

    const { createWorker, service } = outbox(
      mail(async () => {
        active += 1
        most = Math.max(most, active)
        await new Promise((resolve) => {
          setTimeout(resolve, 2)
        })
        active -= 1

        return taskDone()
      }),
    )

    await service.recordMany(
      Array.from({ length: 15 }, (_, index) => ({
        ...by,
        kind: 'mail' as const,
        key: `k${index}`,
        serialKey: 'provider',
      })),
    )

    const workers = Array.from({ length: 6 }, () => createWorker())

    while (await hasOpenTasks()) {
      await Promise.all(workers.map((worker) => worker.processDue()))
    }

    expect(most).toBe(1)

    const stored = await rows()

    expect(stored.every((task) => task.state === 'DONE' && task.runs === 1)).toBeTruthy()
  })
})

describe('clocks', () => {
  const registry = defineTasks()({
    sync: {
      clock: { every: HOUR_MS },
      serialKey: 'crm',
      handler: async () => taskDone(),
    },
    mail: { handler: async () => taskDone() },
  })

  test('arm one standing task for each clocked kind, however many workers start', async () => {
    const { createWorker, overview, worker } = outbox(registry)

    await Promise.all(
      [worker, createWorker(), createWorker()].map((each) => each.ensureStanding({ now: NOW })),
    )

    await expect(only()).resolves.toMatchObject({
      kind: 'sync',
      key: 'sync',
      standing: true,
      serialKey: 'crm',
      createdBy: 'clock',
      payload: {},
    })

    const { clocks } = await overview.overview()

    const clock = await only()

    expect(clocks).toMatchObject([{ kind: 'sync', task: { id: clock.id } }])
  })

  test('re-arm the standing task, and close a one-off task of the same kind', async () => {
    const { service, worker } = outbox(registry)

    await worker.ensureStanding({ now: NOW })
    await service.record({ ...by, kind: 'sync', key: 'by-hand' }, { now: NOW })

    const later = at(2 * HOUR_MS)

    await expect(worker.processDue({ now: later })).resolves.toBe(2)

    const stored = await rows()
    const standing = stored.find((task) => task.standing)
    const oneOff = stored.find((task) => !task.standing)

    expect(standing).toMatchObject({ state: 'QUEUED', runs: 1, attempts: 0 })
    expect(standing?.runAt.getTime()).toBeGreaterThan(later.getTime())
    expect(oneOff).toMatchObject({ state: 'DONE', key: 'by-hand', serialKey: 'crm' })
    await expect(adapter.findStandingTasks()).resolves.toStrictEqual([standing])
  })

  test('leave a live standing task as it is', async () => {
    const { worker } = outbox(registry)

    await worker.ensureStanding({ now: NOW })

    const before = await only()

    await change(before.id, { payload: { cursor: 5 }, waitReason: 'QUOTA' })
    await worker.ensureStanding({ now: at(DAY_MS) })

    await expect(only()).resolves.toStrictEqual({
      ...before,
      payload: { cursor: 5 },
      waitReason: 'QUOTA',
    })
  })
})

describe('lost leases', () => {
  test('go back to the queue, or fail once a one-off task has no retry left', async () => {
    const abandoned: string[] = []
    const lost: unknown[] = []

    const { service, worker } = outbox(
      defineTasks()({
        mail: {
          handler: {
            run: async () => taskDone(),
            abandon: async (task) => {
              abandoned.push(task.key)
            },
          },
        },
        sync: { clock: { every: HOUR_MS }, handler: async () => taskDone() },
      }),
      {
        hooks: {
          onReclaimedInTx: async (_tx, { expired, failedTasks }) => {
            lost.push(
              expired.map((task) => task.workerId).toSorted(),
              failedTasks.map((task) => task.key),
            )
          },
        },
      },
    )

    const fresh = await service.record({ ...by, kind: 'mail', key: 'fresh' })
    const spent = await service.record({ ...by, kind: 'mail', key: 'spent' })
    const alive = await service.record({ ...by, kind: 'mail', key: 'alive' })

    await worker.ensureStanding({ now: NOW })

    const recorded = await rows()
    const standing = recorded.find((task) => task.standing)
    const running = { state: 'RUNNING', claimToken: randomUUID(), runs: 3 } as const
    const over = { ...running, leaseUntil: at(-1), lastRunAt: at(-MINUTE_MS) }

    await change(fresh.id, { ...over, attempts: 2, workerId: 'lost-1' })
    await change(spent.id, { ...over, attempts: 7, workerId: 'lost-2' })
    await change(standing?.id ?? '', { ...over, attempts: 7, workerId: 'lost-3' })
    await change(alive.id, { ...running, leaseUntil: at(1), workerId: 'alive' })

    await expect(worker.reclaimExpired({ now: NOW })).resolves.toBe(3)

    const all = await rows()
    const stored = new Map(all.map((task) => [task.key, task]))
    const free = { claimToken: null, leaseUntil: null, workerId: null, code: 'LEASE_LOST' }

    expect(stored.get('fresh')).toMatchObject({ ...free, state: 'QUEUED', attempts: 3, runAt: NOW })
    expect(stored.get('spent')).toMatchObject({ ...free, state: 'FAILED', settledAt: NOW })
    expect(stored.get('sync')).toMatchObject({ ...free, state: 'QUEUED', settledAt: null })
    expect(stored.get('alive')).toMatchObject({ state: 'RUNNING', workerId: 'alive' })
    expect(abandoned).toStrictEqual(['spent'])
    expect(lost).toStrictEqual([['lost-1', 'lost-2', 'lost-3'], ['spent']])
    await expect(attempts(spent.id)).resolves.toMatchObject([
      {
        outcome: 'LEASE_LOST',
        code: 'LEASE_LOST',
        workerId: 'lost-2',
        number: 3,
        startedAt: at(-MINUTE_MS),
        endedAt: NOW,
      },
    ])
    await expect(worker.reclaimExpired({ now: NOW })).resolves.toBe(0)
  })

  test('are each taken back by one worker', async () => {
    const { createWorker, service, worker } = outbox(mail(async () => taskDone()))

    await service.recordMany(
      Array.from({ length: 30 }, (_, index) => ({ ...by, kind: 'mail' as const, key: `${index}` })),
      { now: NOW },
    )

    for (let index = 0; index < 30; index += 1) {
      await claim({ leaseUntil: at(1) })
    }

    const taken = await Promise.all(
      [worker, createWorker(), createWorker()].map((each) => each.reclaimExpired({ now: at(2) })),
    )

    // A worker skips the rows another one is taking back.
    expect(taken.reduce((total, each) => total + each, 0)).toBe(30)

    for (const task of await rows()) {
      await expect(attempts(task.id)).resolves.toHaveLength(1)
    }
  })

  test('leave alone a task that is being settled right now', async () => {
    const { service, worker } = outbox(mail(async () => taskDone()))
    const { id } = await service.record({ ...by, kind: 'mail', key: '1' }, { now: NOW })

    await claim({ leaseUntil: at(1) })

    await adapter.transaction(async (tx) => {
      await adapter.lockTask(tx, { taskId: id })

      // It does not wait for the lock either.
      await expect(worker.reclaimExpired({ now: at(2) })).resolves.toBe(0)
    })

    await expect(worker.reclaimExpired({ now: at(2) })).resolves.toBe(1)
  })
})
