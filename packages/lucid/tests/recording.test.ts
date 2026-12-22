import {
  defineTasks,
  taskDone,
  TaskLiveDuplicateError,
  TaskNotFoundError,
  TaskStandingCancelError,
  TaskStateConflictError,
} from '@adonis-outbox/core'
import type { TaskPatch } from '@adonis-outbox/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { DAY_MS, defined, HOUR_MS, testOutbox, VARIANTS } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const LATER = new Date(NOW.getTime() + HOUR_MS)
const EARLIER = new Date(NOW.getTime() - HOUR_MS)
const base = { createdBy: 'test' }
const handler = async () => taskDone()

const registry = defineTasks()({
  mail: { internal: true, handler },
  sync: { internal: true, serialKey: 'provider', clock: { every: HOUR_MS }, handler },
})

const inputs = (count: number, prefix = '') =>
  Array.from({ length: count }, (_, index) => ({
    ...base,
    kind: 'mail' as const,
    key: `${prefix}${index}`,
    payload: { index },
  }))

const user = (id: string) => ({ type: 'user', id })

describe.each(VARIANTS)('$name', (variant) => {
  const outbox = testOutbox(variant)
  const { adapter } = outbox
  const { service } = outbox.services(registry)

  const patch = (taskId: string, values: TaskPatch) =>
    adapter.transaction((tx) => adapter.updateTask(tx, { taskId, patch: values }))

  /** Waiting, scheduled and running tasks of two accounts. */
  const waiting = async () => {
    const recorded = await service.recordMany([
      { ...base, kind: 'mail', key: 'a', subject: { type: 'user', id: 'u1' }, accountId: 'a1' },
      { ...base, kind: 'mail', key: 'b', subject: { type: 'user', id: 'u2' }, accountId: 'a2' },
      { ...base, kind: 'mail', key: 'running', accountId: 'a1' },
      { ...base, kind: 'mail', key: 'scheduled', accountId: 'a1', runAt: LATER },
    ])

    const [a, b, running, scheduled] = recorded.map((task) => task.id) as [
      string,
      string,
      string,
      string,
    ]

    await patch(a, { waitReason: 'HELD', runAt: LATER })
    await patch(b, { waitReason: 'HELD', runAt: LATER })
    await patch(running, { state: 'RUNNING', claimToken: 'token' })

    return { a, b, running, scheduled }
  }

  const failed = async (key = '1') => {
    const { id } = await service.record({ ...base, kind: 'mail', key })

    return patch(id, { state: 'FAILED', settledAt: NOW, attempts: 3, code: 'BOOM' })
  }

  beforeAll(outbox.open)

  beforeEach(outbox.clear)

  afterAll(outbox.close)

  describe('recording', () => {
    it('stores every column and reads it back with its type', async () => {
      const { service: traced } = outbox.services(registry, {
        telemetry: { getCorrelationId: () => 'trace', getActiveCause: () => 'request:1' },
      })

      const recorded = await traced.record(
        {
          ...base,
          kind: 'mail',
          key: '1',
          payload: { to: 'a', list: [1, { deep: null }], text: "it's ? \\? :name" },
          runAt: LATER,
          subject: { type: 'user', id: 'u1' },
          accountId: 'a1',
          labels: ['x', { y: 1 }],
          visibleAt: EARLIER,
        },
        { now: NOW },
      )

      expect(recorded).toStrictEqual({
        id: expect.any(String),
        kind: 'mail',
        key: '1',
        state: 'QUEUED',
        dirty: false,
        created: true,
      })
      expect(await service.getTask(recorded.id)).toStrictEqual({
        id: recorded.id,
        kind: 'mail',
        key: '1',
        state: 'QUEUED',
        standing: false,
        subjectType: 'user',
        subjectId: 'u1',
        serialKey: null,
        runAt: LATER,
        attempts: 0,
        runs: 0,
        consecutiveFailures: 0,
        claimToken: null,
        leaseUntil: null,
        workerId: null,
        dirty: false,
        waitReason: null,
        code: null,
        payload: { to: 'a', list: [1, { deep: null }], text: "it's ? \\? :name" },
        result: null,
        causedBy: 'request:1',
        createdBy: 'test',
        traceId: 'trace',
        lastRunAt: null,
        lastOkAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        settledAt: null,
        accountId: 'a1',
        notifyUserId: null,
        priority: 5,
        labels: ['x', { y: 1 }],
        visibleAt: EARLIER,
      })
    })

    it('exists only if its transaction commits', async () => {
      await expect(
        adapter.transaction(async (tx) => {
          await service.recordIn(tx, { ...base, kind: 'mail', key: 'lost' })

          expect(await outbox.taskRows()).toHaveLength(0)

          throw new Error('rolled back')
        }),
      ).rejects.toThrow('rolled back')
      expect(await outbox.taskRows()).toHaveLength(0)

      await adapter.transaction((tx) =>
        service.recordIn(tx, { ...base, kind: 'mail', key: 'in a transaction' }),
      )
      await service.recordStandalone({ ...base, kind: 'mail', key: 'alone' })

      expect(await outbox.taskKeys()).toStrictEqual(['alone', 'in a transaction'])
    })

    it('merges into the live task: latest payload, earliest time, sticky markers kept', async () => {
      const first = await service.record({
        ...base,
        kind: 'mail',
        key: '1',
        payload: { v: 1, old: true, accepted: { by: null }, refused: null, writeStarted: 'old' },
        runAt: LATER,
      })

      const second = await service.record(
        { ...base, kind: 'mail', key: '1', payload: { v: 2, refused: 'new' }, runAt: EARLIER },
        { now: NOW },
      )

      expect(second).toStrictEqual({ ...first, created: false })

      const merged = await service.getTask(first.id)

      expect(merged).toMatchObject({ runAt: EARLIER, updatedAt: NOW })
      expect(merged.payload).toStrictEqual({
        v: 2,
        accepted: { by: null },
        refused: 'new',
      })

      await service.record({ ...base, kind: 'mail', key: '1', runAt: LATER })

      expect(await service.getTask(first.id)).toMatchObject({ runAt: EARLIER })
    })

    it('marks a running task to run again, and starts a new one once it ended', async () => {
      const { id } = await service.record({ ...base, kind: 'mail', key: '1' })

      await patch(id, { state: 'RUNNING', claimToken: 'token' })

      expect(await service.record({ ...base, kind: 'mail', key: '1' })).toMatchObject({
        id,
        state: 'RUNNING',
        dirty: true,
        created: false,
      })

      await patch(id, { state: 'DONE', settledAt: NOW })

      const next = await service.record({ ...base, kind: 'mail', key: '1' })

      expect(next).toMatchObject({ created: true, dirty: false })
      expect(next.id).not.toBe(id)
    })

    it('merges only the extra columns it was told to, and only when they are given', async () => {
      const record = { ...base, kind: 'mail', key: '1' } as const

      const { id } = await service.record({
        ...record,
        accountId: 'a1',
        notifyUserId: 'u1',
        priority: 9,
      })

      await service.record({ ...record, accountId: 'a2', notifyUserId: null })

      expect(await service.getTask(id)).toMatchObject({
        accountId: 'a1',
        notifyUserId: 'u1',
        // The default of the column must not pass for a value the record gave.
        priority: 9,
      })

      await service.recordMany([
        { ...record, notifyUserId: 'u2', priority: 1 },
        { ...record, key: '2' },
      ])

      expect(await service.getTask(id)).toMatchObject({ notifyUserId: 'u2', priority: 1 })
    })

    it('refuses a column the adapter does not know before it touches the transaction', async () => {
      const typo = { acountId: 'a1' }

      await adapter.transaction(async (tx) => {
        await expect(
          service.recordIn(tx, { ...base, ...typo, kind: 'mail', key: '1' }),
        ).rejects.toThrow('no column acountId')

        await service.recordIn(tx, { ...base, kind: 'mail', key: '2' })
      })

      expect(await outbox.taskRows()).toHaveLength(1)
    })
  })

  describe('recording many', () => {
    it('counts a key listed twice once, and answers in the order it was asked', async () => {
      const recorded = await service.recordMany([
        { ...base, kind: 'mail', key: 'z', payload: { v: 1 }, runAt: EARLIER },
        { ...base, kind: 'sync', key: 'a' },
        { ...base, kind: 'mail', key: 'a' },
        { ...base, kind: 'mail', key: 'z', payload: { v: 2 }, runAt: LATER },
      ])

      expect(recorded.map(({ kind, key }) => `${kind}:${key}`)).toStrictEqual([
        'mail:z',
        'sync:a',
        'mail:a',
      ])
      expect(await service.getTask(defined(recorded[0]).id)).toMatchObject({
        payload: { v: 2 },
        runAt: EARLIER,
      })
    })

    it('records thousands in batches, all or none', async () => {
      expect(await service.recordMany(inputs(1200))).toHaveLength(1200)

      await expect(
        service.recordMany([
          ...inputs(1200, 'new-'),
          { ...base, kind: 'mail', key: 'z', createdBy: '\0' },
        ]),
      ).rejects.toThrow('invalid byte sequence')
      expect(await outbox.taskRows()).toHaveLength(1200)
    })

    it('keeps one live task for each key when batches race in opposite orders', async () => {
      const batch = inputs(100)

      const recorded = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          service.recordMany(index % 2 === 0 ? batch : batch.toReversed()),
        ),
      )

      expect(await outbox.taskRows()).toHaveLength(100)
      expect(recorded.flat().filter((task) => task.created)).toHaveLength(100)
    })

    it('records what is missing, batch after batch', async () => {
      const missing = inputs(5)

      expect(
        await service.recordMissing(async (limit) => missing.splice(0, limit), { batchSize: 2 }),
      ).toBe(5)
      expect(await outbox.taskRows()).toHaveLength(5)
    })
  })

  describe('releasing', () => {
    it('wakes a waiting task and marks a running one, by any filter', async () => {
      const { a, b, running, scheduled } = await waiting()

      expect(
        await service.release({ kind: 'mail', extraFilters: { accountIds: ['a1'] } }, { now: NOW }),
      ).toBe(2)
      expect(await service.getTask(a)).toMatchObject({ runAt: NOW, waitReason: null, dirty: false })
      expect(await service.getTask(running)).toMatchObject({ state: 'RUNNING', dirty: true })
      expect(await service.getTask(b)).toMatchObject({ runAt: LATER, waitReason: 'HELD' })
      expect(await service.getTask(scheduled)).toMatchObject({ runAt: LATER, dirty: false })

      expect(await service.release({ kind: 'mail', keys: ['a', 'b'] }, { now: NOW })).toBe(1)
    })

    it('narrows with every filter given', async () => {
      await waiting()

      const release = (filter: Omit<Parameters<typeof service.release>[0], 'kind'>) =>
        service.release({ kind: 'mail', ...filter }, { now: NOW })

      expect(await release({ subjectType: 'user', subjectIds: ['u3'] })).toBe(0)
      expect(await release({ keys: [] })).toBe(0)
      expect(await release({ extraFilters: { accountIds: [] } })).toBe(0)
      expect(await release({ keys: ['a'], extraFilters: { accountId: 'a2' } })).toBe(0)
      expect(await release({ subjectType: 'user', subjectIds: ['u2'] })).toBe(1)
      expect(
        await service.release({ kind: 'sync', extraFilters: { accountId: 'a1' } }, { now: NOW }),
      ).toBe(0)
    })

    it('reads a null filter as an empty column, and an empty text as itself', async () => {
      const recorded = await service.recordMany([
        { ...base, kind: 'mail', key: 'nobody', subject: user('u1') },
        { ...base, kind: 'mail', key: 'somebody', subject: user('u1'), accountId: 'a1' },
        { ...base, kind: 'mail', key: 'untyped', subject: { type: '', id: 'u1' }, accountId: 'a1' },
      ])

      for (const { id } of recorded) {
        await patch(id, { waitReason: 'HELD', runAt: LATER })
      }

      const waitReasons = async () => {
        const tasks = await adapter.findTasks(recorded.map(({ id }) => id))

        return Object.fromEntries(tasks.map((task) => [task.key, task.waitReason]))
      }

      expect(
        await service.release({ kind: 'mail', extraFilters: { accountId: null } }, { now: NOW }),
      ).toBe(1)
      expect(await waitReasons()).toStrictEqual({ nobody: null, somebody: 'HELD', untyped: 'HELD' })
      expect(await service.release({ kind: 'mail', subjectType: '' }, { now: NOW })).toBe(1)
      expect(await waitReasons()).toStrictEqual({ nobody: null, somebody: 'HELD', untyped: null })
    })

    it('is undone with its transaction', async () => {
      const { a } = await waiting()

      await expect(
        adapter.transaction(async (tx) => {
          expect(await service.release({ kind: 'mail', keys: ['a'] }, { tx, now: NOW })).toBe(1)

          throw new Error('rolled back')
        }),
      ).rejects.toThrow('rolled back')
      expect(await service.getTask(a)).toMatchObject({ waitReason: 'HELD' })
    })
  })

  describe('accept and refuse', () => {
    it('tells the requester exactly once, whoever comes first', async () => {
      const told = vi.fn<() => Promise<string>>(async () => 'told')

      const outcomes = await Promise.all(
        Array.from({ length: 10 }, async (_, index) => {
          const { id } = await service.record({ ...base, kind: 'mail', key: String(index) })

          const [accepted, refused] = await Promise.all([
            service.accept(id),
            service.refuse({ taskId: id, reason: 'FULL', tell: told }),
          ])

          return { accepted, told: refused.told }
        }),
      )

      // Accepted: the refusal is told. Refused first: the caller learns it from `accept`.
      expect(outcomes.every((outcome) => outcome.accepted === outcome.told)).toBeTruthy()
      expect(told).toHaveBeenCalledTimes(outcomes.filter((outcome) => outcome.told).length)
    })

    it('changes nothing but the payload', async () => {
      const { id } = await service.record({ ...base, kind: 'mail', key: '1', payload: { v: 1 } })
      const before = await service.getTask(id)

      await service.refuse({ taskId: id, reason: 'FULL', tell: async () => {} })

      expect(await service.getTask(id)).toStrictEqual({
        ...before,
        payload: { v: 1, refused: 'FULL' },
      })
    })
  })

  describe('operators', () => {
    it('requeues with the domain rows, in one transaction', async () => {
      const table = { schemaName: outbox.schemaName, tableName: 'invoice' }

      await outbox.db.raw('create table if not exists :schemaName:.:tableName: (state text)', table)
      await outbox.db.raw('truncate :schemaName:.:tableName:', table)
      await outbox.db.raw(`insert into :schemaName:.:tableName: values ('FAILED')`, table)

      const states = async () => {
        const { rows } = await outbox.db.raw('select state from :schemaName:.:tableName:', table)

        return rows.map((row: { state: string }) => row.state)
      }

      const gate = { open: false }

      const { service: resetting } = outbox.services(
        defineTasks()({
          mail: {
            internal: true,
            handler: {
              run: handler,
              requeue: async (_task, tx) => {
                await (variant.columnNaming === 'camelCase' ? tx.knexClient : tx).raw(
                  `update :schemaName:.:tableName: set state = 'PLANNED'`,
                  table,
                )

                if (!gate.open) {
                  throw new Error('the reset failed')
                }
              },
            },
          },
        }),
      )

      const task = await failed()
      const input = { taskId: task.id, reason: 'fixed', actorId: 'admin', now: LATER }

      await expect(resetting.requeue(input)).rejects.toThrow('the reset failed')
      expect(await states()).toStrictEqual(['FAILED'])
      expect(await service.getTask(task.id)).toStrictEqual(task)

      gate.open = true

      expect(await resetting.requeue(input)).toMatchObject({
        state: 'QUEUED',
        runAt: LATER,
        attempts: 0,
        code: null,
        settledAt: null,
      })
      expect(await states()).toStrictEqual(['PLANNED'])
      expect(await service.getAttempts(task.id)).toStrictEqual([
        {
          id: expect.any(String),
          taskId: task.id,
          number: 0,
          outcome: 'REQUEUED',
          code: 'OPERATOR_REQUEUE',
          error: null,
          result: null,
          workerId: null,
          actorId: 'admin',
          reason: 'fixed',
          traceId: null,
          startedAt: LATER,
          endedAt: LATER,
        },
      ])
    })

    it('cannot requeue what a live task already does', async () => {
      const task = await failed()

      await service.record({ ...base, kind: 'mail', key: '1' })

      await expect(service.requeue({ taskId: task.id, reason: 'again' })).rejects.toBeInstanceOf(
        TaskLiveDuplicateError,
      )
      expect(await service.getAttempts(task.id)).toStrictEqual([])
    })

    it('cancels, ignores and runs now', async () => {
      const queued = await service.record({ ...base, kind: 'mail', key: 'q', runAt: LATER })
      const broken = await failed('f')
      const operator = { reason: 'why', actorId: 'admin', now: NOW }

      expect(await service.runNow({ ...operator, taskId: queued.id })).toMatchObject({ runAt: NOW })
      expect(await service.cancel({ ...operator, taskId: queued.id })).toMatchObject({
        state: 'CANCELLED',
        code: 'OPERATOR_CANCEL',
        settledAt: NOW,
      })
      expect(await service.ignore({ ...operator, taskId: broken.id })).toMatchObject({
        state: 'CANCELLED',
        code: 'OPERATOR_IGNORE',
      })
      await expect(service.cancel({ ...operator, taskId: queued.id })).rejects.toBeInstanceOf(
        TaskStateConflictError,
      )
      await expect(
        service.cancel({ ...operator, taskId: '00000000-0000-4000-8000-000000000000' }),
      ).rejects.toBeInstanceOf(TaskNotFoundError)

      const audit = await service.getAttempts(queued.id)

      expect(audit.map((each) => each.code).toSorted()).toStrictEqual([
        'OPERATOR_CANCEL',
        'OPERATOR_RUN_NOW',
      ])
    })

    it('never cancels a clock', async () => {
      await outbox.services(registry).worker.ensureStanding()

      const [clock] = await adapter.findStandingTasks()

      await expect(
        service.cancel({ taskId: defined(clock).id, reason: 'stop' }),
      ).rejects.toBeInstanceOf(TaskStandingCancelError)
    })
  })

  it('shows the most active phase of each subject', async () => {
    const recorded = await service.recordMany([
      { ...base, kind: 'mail', key: '1', subject: user('u1'), runAt: LATER },
      { ...base, kind: 'mail', key: '2', subject: user('u1'), runAt: EARLIER },
      { ...base, kind: 'mail', key: '3', subject: user('u2'), runAt: LATER },
      { ...base, kind: 'sync', key: '4', subject: user('u3') },
    ])

    await patch(defined(recorded[2]).id, { waitReason: 'HELD' })

    const progress = await service.progress({
      subjectType: 'user',
      subjectIds: ['u1', 'u2', 'u3'],
      kinds: ['mail'],
      now: NOW,
    })

    expect(Object.fromEntries(progress)).toMatchObject({
      u1: { phase: 'QUEUED' },
      u2: { phase: 'WAITING', at: LATER, reason: 'HELD' },
    })
    expect(progress.has('u3')).toBeFalsy()
  })

  it('purges what settled long ago with its attempts, batch after batch', async () => {
    const recorded = await service.recordMany(
      ['old', 'old2', 'old3', 'recent', 'failed', 'live'].map((key) => ({
        ...base,
        kind: 'mail' as const,
        key,
      })),
    )

    const [old, old2, old3, recent, failure] = recorded.map((task) => task.id) as [
      string,
      string,
      string,
      string,
      string,
    ]

    const longAgo = new Date(NOW.getTime() - 31 * DAY_MS)

    for (const id of [old, old2, old3]) {
      await patch(id, { state: 'DONE', settledAt: longAgo })
    }

    await patch(recent, { state: 'DONE', settledAt: EARLIER })
    await patch(failure, { state: 'FAILED', settledAt: longAgo })
    await adapter.transaction((tx) =>
      adapter.insertAttempts(
        tx,
        [old, recent].map((taskId) => ({
          taskId,
          number: 1,
          outcome: 'DONE' as const,
          code: null,
          error: null,
          result: [1, 'two'],
          workerId: null,
          actorId: null,
          reason: null,
          traceId: null,
          startedAt: longAgo,
          endedAt: longAgo,
        })),
      ),
    )

    expect(await service.purgeSettled({ batchSize: 2, now: NOW })).toStrictEqual({
      purgedSettled: 3,
      purgedFailed: 0,
    })
    expect(await outbox.taskKeys()).toStrictEqual(['failed', 'live', 'recent'])
    expect(await outbox.attemptRows()).toHaveLength(1)
    expect(await service.getAttempts(recent)).toMatchObject([{ result: [1, 'two'] }])
  })
})
