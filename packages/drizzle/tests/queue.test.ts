import { randomUUID } from 'node:crypto'
import { defineTasks, taskDone } from '@adonis-outbox/core'
import type { TaskAttemptOutcome, TaskState } from '@adonis-outbox/core'
import { sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { describe, expect, test } from 'vite-plus/test'
import { createOutboxSchema, withoutOpenTask } from '../src/index.js'
import { DAY_MS, HOUR_MS, MINUTE_MS, useDatabase, useOutbox } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const by = { createdBy: 'test' }

const reports = pgTable('report', { id: text().primaryKey() })

const schema = createOutboxSchema({
  extraTaskColumns: { accountId: text(), siteId: text() },
})

const database = useDatabase({
  schema,
  setup: 'create table report (id text primary key)',
  tables: ['report'],
})

const { adapter, change, countAttempts, countTasks, outbox, rows } = useOutbox(database, {
  schema,
})

const { db } = database

const registry = defineTasks()({
  mail: { handler: async () => taskDone() },
  sms: { handler: async () => taskDone() },
  sync: { clock: { every: HOUR_MS }, handler: async () => taskDone() },
})

const { createWorker, overview, service } = outbox(registry)

/** Inserts a task as it would be at some point of its life. */
const store = async (task: {
  key: string
  kind?: string
  state?: TaskState
  createdAt?: Date
  settledAt?: Date | null
  [column: string]: unknown
}) => {
  const [stored] = await db
    .insert(schema.tasks)
    .values({ kind: 'mail', createdBy: 'test', createdAt: NOW, runAt: NOW, ...task })
    .returning({ id: schema.tasks.id })

  return stored?.id ?? ''
}

const file = async (taskId: string, outcome: TaskAttemptOutcome, endedAt: Date) => {
  await db
    .insert(schema.taskAttempts)
    .values({ taskId, outcome, number: 1, startedAt: endedAt, endedAt })
}

/** The keys of the tasks a release woke, or asked to run again. */
const released = async () => {
  const stored = await rows()

  return stored
    .filter((task) => task.runAt.getTime() === NOW.getTime() || task.dirty)
    .map((task) => task.key)
    .toSorted()
}

const subject = (id: string) => ({ subjectType: 'order', subjectId: id })

const storedWorkers = () => db.select().from(schema.taskWorkers).orderBy(schema.taskWorkers.id)

/** The reports with nothing underway. */
const missing = async () => {
  const found = await db
    .select()
    .from(reports)
    .where(withoutOpenTask({ tasks: schema.tasks, kind: 'mail', key: reports.id }))
    .orderBy(reports.id)

  return found.map((report) => report.id)
}

describe('release', () => {
  const later = at(HOUR_MS)

  /** Three waiting tasks, a scheduled one that waits for nothing, and a running one. */
  const waiting = async () => {
    const wait = { runAt: later, waitReason: 'ACCOUNT' }

    await store({
      ...wait,
      key: '1',
      accountId: 'a',
      siteId: 'x',
      subjectType: 't',
      subjectId: '1',
    })
    await store({
      ...wait,
      key: '2',
      accountId: 'b',
      siteId: 'x',
      subjectType: 't',
      subjectId: '2',
    })
    await store({
      ...wait,
      key: '3',
      accountId: 'c',
      siteId: 'y',
      subjectType: 'u',
      subjectId: '1',
    })
    await store({ key: 'scheduled', runAt: later, accountId: 'a' })
    await store({ key: 'running', state: 'RUNNING', runAt: later, accountId: 'a' })
    await store({ key: 'done', state: 'DONE', runAt: later, accountId: 'a', waitReason: 'ACCOUNT' })
  }

  test('wakes what waits and re-runs what runs, by an application column', async () => {
    await waiting()

    await expect(
      service.release({ kind: 'mail', extraFilters: { accountId: 'a' } }, { now: NOW }),
    ).resolves.toBe(2)
    await expect(released()).resolves.toStrictEqual(['1', 'running'])

    const all = await rows()
    const stored = new Map(all.map((task) => [task.key, task]))

    expect(stored.get('1')).toMatchObject({ runAt: NOW, waitReason: null, dirty: false })
    expect(stored.get('running')).toMatchObject({ runAt: later, dirty: true })
    expect(stored.get('scheduled')).toMatchObject({ runAt: later, dirty: false })
  })

  test('takes one value or several, and every filter at once', async () => {
    await waiting()

    await expect(
      service.release(
        { kind: 'mail', extraFilters: { accountId: ['b', 'c'], siteId: 'x' } },
        { now: NOW },
      ),
    ).resolves.toBe(1)
    await expect(released()).resolves.toStrictEqual(['2'])
    await expect(
      service.release({ kind: 'mail', subjectType: 't', subjectIds: ['1', '2'] }, { now: NOW }),
    ).resolves.toBe(1)
    await expect(released()).resolves.toStrictEqual(['1', '2'])
    await expect(service.release({ kind: 'mail', keys: ['3'] }, { now: NOW })).resolves.toBe(1)
    await expect(service.release({ kind: 'sms', keys: ['3'] }, { now: NOW })).resolves.toBe(0)
  })

  test('reads a null filter as an empty column, and an empty text as itself', async () => {
    const wait = { runAt: later, waitReason: 'ACCOUNT' }

    await store({ ...wait, key: 'nobody', accountId: null, subjectType: 't' })
    await store({ ...wait, key: 'somebody', accountId: 'a', subjectType: 't' })
    await store({ ...wait, key: 'untyped', accountId: 'a', subjectType: '' })

    await expect(
      service.release({ kind: 'mail', extraFilters: { accountId: null } }, { now: NOW }),
    ).resolves.toBe(1)
    await expect(released()).resolves.toStrictEqual(['nobody'])
    await expect(service.release({ kind: 'mail', subjectType: '' }, { now: NOW })).resolves.toBe(1)
    await expect(released()).resolves.toStrictEqual(['nobody', 'untyped'])
  })

  test('matches nothing without a filter, or with an empty list', async () => {
    await waiting()

    await expect(service.release({ kind: 'mail' })).resolves.toBe(0)
    await expect(service.release({ kind: 'mail', keys: [] })).resolves.toBe(0)
    await expect(
      service.release({ kind: 'mail', keys: ['1'], extraFilters: { accountId: [] } }),
    ).resolves.toBe(0)
    await expect(released()).resolves.toStrictEqual([])
  })

  test('never widens a filter it does not know', async () => {
    await waiting()

    const filters: any = { accountID: 'a' }
    const empty: any = { accountId: null, siteId: undefined }

    await expect(
      service.release({ kind: 'mail', extraFilters: filters }, { now: NOW }),
    ).rejects.toThrow('The outbox schema has no column accountID in `tasks`.')
    await expect(
      adapter.releaseTasks({
        kind: 'mail',
        keys: ['1', '2', '3'],
        extraFilters: empty,
        now: NOW,
      }),
    ).resolves.toBe(0)
    await expect(released()).resolves.toStrictEqual([])
  })

  test('goes with the transaction it is given', async () => {
    await waiting()

    let count = 0

    await expect(
      db.transaction(async (tx) => {
        count = await service.release({ kind: 'mail', keys: ['1'] }, { tx, now: NOW })

        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')

    expect(count).toBe(1)

    await expect(released()).resolves.toStrictEqual([])
  })
})

test('progress keeps the most active task of each subject', async () => {
  await store({ key: '1', ...subject('a'), runAt: at(HOUR_MS), waitReason: 'QUOTA' })
  await store({ key: '2', ...subject('a'), kind: 'sms', state: 'RUNNING' })
  await store({ key: '3', ...subject('b'), runAt: at(HOUR_MS), waitReason: 'QUOTA' })
  await store({ key: '4', ...subject('c'), state: 'DONE' })
  await store({ key: '5', subjectType: 'other', subjectId: 'c' })

  const progress = await service.progress({
    subjectType: 'order',
    subjectIds: ['a', 'b', 'c'],
    kinds: ['mail', 'sms'],
    now: NOW,
  })

  expect(Object.fromEntries(progress)).toMatchObject({
    a: { phase: 'RUNNING' },
    b: { phase: 'WAITING', reason: 'QUOTA', at: at(HOUR_MS) },
  })
  expect(progress.size).toBe(2)
})

describe('workers', () => {
  test('are online while they are seen, by lane', async () => {
    const builder = createWorker({ workerId: 'builder' })

    await expect(service.workerOnline()).resolves.toBeFalsy()

    builder.start({ kinds: [], lanes: ['sites', "it's"] })

    await expect.poll(() => service.workerOnline()).toBeTruthy()

    await expect(service.workerOnline({ lane: 'sites' })).resolves.toBeTruthy()
    await expect(service.workerOnline({ lane: "it's" })).resolves.toBeTruthy()
    await expect(service.workerOnline({ lane: 'mail' })).resolves.toBeFalsy()
    await expect(
      service.workerOnline({ now: new Date(Date.now() + 2 * MINUTE_MS) }),
    ).resolves.toBeFalsy()

    await builder.stop()

    await expect(service.workerOnline()).resolves.toBeFalsy()
  })

  test('keep their first start and take their new lanes, and are forgotten in the end', async () => {
    await adapter.saveWorker({ id: 'a', lanes: [], now: NOW })
    await adapter.saveWorker({ id: 'a', lanes: ['x', 'y'], now: at(1) })
    await adapter.saveWorker({ id: 'b', lanes: [], now: NOW })

    await expect(storedWorkers()).resolves.toStrictEqual([
      { id: 'a', lanes: ['x', 'y'], startedAt: NOW, seenAt: at(1) },
      { id: 'b', lanes: [], startedAt: NOW, seenAt: NOW },
    ])

    const worker = createWorker()

    await worker.markPresent({ now: at(DAY_MS + 1) })

    const present = await storedWorkers()

    expect(present.map((each) => each.id)).toStrictEqual(['a', worker.workerId])

    await adapter.deleteWorker('a')

    await expect(storedWorkers()).resolves.toHaveLength(1)
  })

  test('leave the kinds of a lane to its worker, and take them back once it is gone', async () => {
    const worker = createWorker()
    const deferWhenOnline = [{ lane: 'sites', kinds: ['sms'] }]

    await service.recordMany([
      { ...by, kind: 'mail', key: '1' },
      { ...by, kind: 'sms', key: '1' },
    ])
    await adapter.saveWorker({ id: 'builder', lanes: ['sites'], now: new Date() })

    await expect(worker.processDue({ deferWhenOnline })).resolves.toBe(1)

    const left = await rows()

    expect(left.find((task) => task.kind === 'sms')).toMatchObject({ state: 'QUEUED' })

    // The builder died without a word: it is no longer seen.
    await adapter.saveWorker({
      id: 'builder',
      lanes: ['sites'],
      now: new Date(Date.now() - 2 * MINUTE_MS),
    })

    await expect(worker.processDue({ deferWhenOnline })).resolves.toBe(1)
  })
})

describe('retention', () => {
  test('purges closed tasks with their attempts, batch after batch, failed ones later', async () => {
    const old = at(-31 * DAY_MS)

    for (const state of ['DONE', 'SKIPPED', 'CANCELLED', 'FAILED'] as const) {
      await file(await store({ key: state, state, settledAt: old }), 'DONE', old)
    }

    await store({ key: 'recent', state: 'DONE', settledAt: at(-29 * DAY_MS) })
    await store({ key: 'ancient', state: 'FAILED', settledAt: at(-181 * DAY_MS) })
    await store({ key: 'queued', createdAt: at(-400 * DAY_MS), runAt: old })

    await expect(service.purgeSettled({ now: NOW, batchSize: 2 })).resolves.toStrictEqual({
      purgedSettled: 3,
      purgedFailed: 1,
    })

    const kept = await rows()

    expect(kept.map((task) => task.key).toSorted()).toStrictEqual(['FAILED', 'queued', 'recent'])
    await expect(countAttempts()).resolves.toBe(1)
  })

  test('takes no more than a batch, and leaves a task an operator holds', async () => {
    const input = { states: ['FAILED'] as const, settledBefore: NOW, limit: 2 }
    const ids: string[] = []

    for (const key of ['1', '2', '3']) {
      ids.push(await store({ key, state: 'FAILED', settledAt: at(-1) }))
    }

    await expect(adapter.purgeTasks(input)).resolves.toBe(2)

    const [left] = await rows()

    await adapter.transaction(async (tx) => {
      await adapter.lockTask(tx, { taskId: left?.id ?? '' })

      await expect(adapter.purgeTasks(input)).resolves.toBe(0)
    })

    await expect(countTasks()).resolves.toBe(1)
  })
})

describe('the overview', () => {
  test('counts the open tasks by kind, state and clock', async () => {
    await store({ key: '1', runAt: at(-2000) })
    await store({ key: '2', runAt: at(-1000) })
    await store({ key: '3', runAt: at(1000) })
    await store({ key: '4', state: 'RUNNING', runAt: at(1000) })
    await store({ key: '5', state: 'DONE' })
    await store({ key: 'sync', kind: 'sync', standing: true, runAt: at(HOUR_MS) })

    const counts = await overview.countByKind({ now: NOW })

    expect(
      counts.toSorted((left, right) =>
        `${left.kind}${left.state}`.localeCompare(`${right.kind}${right.state}`),
      ),
    ).toStrictEqual([
      { kind: 'mail', state: 'QUEUED', standing: false, total: 3, due: 2, oldestDueAt: at(-2000) },
      { kind: 'mail', state: 'RUNNING', standing: false, total: 1, due: 0, oldestDueAt: null },
      { kind: 'sync', state: 'QUEUED', standing: true, total: 1, due: 0, oldestDueAt: null },
    ])
  })

  test('lists the failures nothing newer replaced, with how often they failed in a row', async () => {
    const task = (key: string, state: TaskState, minute: number) => {
      const time = at(minute * MINUTE_MS)

      return store({ key, state, createdAt: time, settledAt: state === 'QUEUED' ? null : time })
    }

    await task('broken', 'FAILED', -9)
    await task('broken', 'DONE', -8)
    await task('broken', 'FAILED', -7)
    await task('broken', 'FAILED', -6)

    const broken = await task('broken', 'FAILED', -5)

    await task('running-again', 'FAILED', -4)
    await task('running-again', 'QUEUED', -3)

    const once = await task('once', 'FAILED', -2)

    await store({ key: 'clock', kind: 'sync', standing: true, state: 'FAILED', settledAt: NOW })

    const open = [
      { id: once, kind: 'mail', failures: 1 },
      { id: broken, kind: 'mail', failures: 3 },
    ]

    await expect(overview.openFailures()).resolves.toStrictEqual(open)

    const report = await overview.overview({ now: NOW, failureLimit: 1 })

    expect(report.totals).toMatchObject({ failed: 2, queued: 1, running: 0 })
    expect(report.failures).toMatchObject([{ id: once, failureCount: 1, key: 'once' }])
  })

  test('counts the attempts by hour and by local day, without operator actions and waits', async () => {
    const mail = await store({ key: '1' })
    const sms = await store({ key: '1', kind: 'sms' })

    for (const [taskId, outcome, time] of [
      [mail, 'DONE', '2026-11-28T22:30:00.000Z'],
      [mail, 'RETRY', '2026-11-28T23:15:00.000Z'],
      [mail, 'AGAIN', '2026-11-28T23:45:00.000Z'],
      [mail, 'LEASE_LOST', '2026-11-28T23:50:00.000Z'],
      [sms, 'FAIL', '2026-11-28T23:59:59.999Z'],
      [mail, 'WAIT', '2026-11-28T23:46:00.000Z'],
      [mail, 'SKIP', '2026-11-28T23:46:00.000Z'],
      [mail, 'REQUEUED', '2026-11-28T23:46:00.000Z'],
      [mail, 'CANCELLED', '2026-11-28T23:46:00.000Z'],
      [mail, 'DONE', '2026-10-01T00:00:00.000Z'],
    ] as const) {
      await file(taskId, outcome, new Date(time))
    }

    await expect(overview.attemptsByHour({ now: NOW })).resolves.toStrictEqual([
      { kind: 'mail', hour: '2026-11-28T22:00:00Z', succeeded: 1, failed: 0 },
      { kind: 'mail', hour: '2026-11-28T23:00:00Z', succeeded: 1, failed: 2 },
      { kind: 'sms', hour: '2026-11-28T23:00:00Z', succeeded: 0, failed: 1 },
    ])

    // 23:15 in UTC is already the next day in Paris.
    await expect(
      overview.attemptsByDay({ now: NOW, timeZone: 'Europe/Paris' }),
    ).resolves.toStrictEqual([
      {
        kind: 'mail',
        day: '2026-11-28',
        succeeded: 1,
        failed: 0,
        lastAt: new Date('2026-11-28T22:30:00.000Z'),
      },
      {
        kind: 'mail',
        day: '2026-11-29',
        succeeded: 1,
        failed: 2,
        lastAt: new Date('2026-11-28T23:50:00.000Z'),
      },
      {
        kind: 'sms',
        day: '2026-11-29',
        succeeded: 0,
        failed: 1,
        lastAt: new Date('2026-11-28T23:59:59.999Z'),
      },
    ])

    const days = await overview.attemptsByDay({ now: NOW })

    expect(days.map((row) => [row.kind, row.day])).toStrictEqual([
      ['mail', '2026-11-28'],
      ['sms', '2026-11-28'],
    ])

    const report = await overview.overview({ now: NOW })

    expect(report.totals).toMatchObject({ succeededLastDay: 2, failedLastDay: 3 })
  })
})

describe('work nobody recorded', () => {
  test('is what has no open task, and was not ignored since', async () => {
    const states = ['QUEUED', 'RUNNING', 'FAILED', 'DONE', 'SKIPPED', 'CANCELLED'] as const
    const ignored = { state: 'CANCELLED', code: 'OPERATOR_IGNORE' } as const

    await db
      .insert(reports)
      .values(['none', 'ignored', 'retried', 'other-kind', ...states].map((id) => ({ id })))

    for (const state of states) {
      await store({ key: state, state })
    }

    await store({ key: 'ignored', ...ignored })
    await store({ key: 'retried', ...ignored })
    await store({ key: 'retried', state: 'DONE', createdAt: at(1) })
    await store({ key: 'other-kind', kind: 'sms' })

    await expect(missing()).resolves.toStrictEqual(
      ['CANCELLED', 'DONE', 'SKIPPED', 'none', 'other-kind', 'retried'].toSorted(),
    )
  })

  test('is found by a key that is not text', async () => {
    await db.insert(reports).values([{ id: '1' }, { id: '2' }])
    await store({ key: '1' })

    const found = await db
      .select()
      .from(reports)
      .where(
        withoutOpenTask({ tasks: schema.tasks, kind: 'mail', key: sql`${reports.id}::integer` }),
      )

    expect(found).toStrictEqual([{ id: '2' }])
  })

  test('is recorded batch after batch until none is left', async () => {
    await db.insert(reports).values(Array.from({ length: 25 }, (_, index) => ({ id: `${index}` })))

    const recorded = await service.recordMissing(
      async (limit) => {
        const found = await missing()

        return found.slice(0, limit).map((key) => ({ ...by, kind: 'mail' as const, key }))
      },
      { batchSize: 10 },
    )

    expect(recorded).toBe(25)
    await expect(missing()).resolves.toStrictEqual([])
  })
})

test('a claim reads its application columns', async () => {
  const id = await store({ key: '1', accountId: 'a' })

  await change(id, { subjectId: 'z' })

  await expect(
    adapter.claimTask({
      kinds: ['mail'],
      claimToken: randomUUID(),
      leaseUntil: at(1),
      workerId: 'w',
      now: NOW,
    }),
  ).resolves.toMatchObject({ id, accountId: 'a', siteId: null, subjectId: 'z' })
})
