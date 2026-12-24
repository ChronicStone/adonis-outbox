import { describe, expect, test } from 'vite-plus/test'
import {
  createMemoryAdapter,
  defineTasks,
  markLazyHandler,
  OutboxService,
  OutboxTransactionRequiredError,
  TaskLiveDuplicateError,
  TaskNotFoundError,
  taskDone,
  taskRecordChannel,
  TaskStandingCancelError,
  TaskStateConflictError,
} from '../src/index.js'
import type {
  AnyTaskRegistry,
  MemoryDatabase,
  MemoryTransaction,
  OutboxTask,
  TaskPatch,
} from '../src/index.js'
import { DAY_MS, deferred, HOUR_MS, outbox, recordingTelemetry } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const LATER = new Date(NOW.getTime() + HOUR_MS)
const EARLIER = new Date(NOW.getTime() - HOUR_MS)
const base = { createdBy: 'test' }
const handler = async () => taskDone()

const registry = defineTasks()({
  mail: { handler },
  sync: { serialKey: 'provider', clock: { every: HOUR_MS }, handler },
})

/** Puts the only task in a state no public call leads to directly. */
const patch = async (setup: ReturnType<typeof outbox>, values: TaskPatch) => {
  const { id } = setup.only()

  await setup.adapter.transaction((tx) =>
    setup.adapter.updateTask(tx, { taskId: id, patch: values }),
  )

  return id
}

describe('recording', () => {
  test('stores what it is given, and the defaults for the rest', async () => {
    const setup = outbox(registry, {
      telemetry: { getCorrelationId: () => 'trace', getActiveCause: (id) => `request:${id}` },
    })

    const recorded = await setup.service.record(
      {
        ...base,
        kind: 'mail',
        key: '1',
        payload: { to: 'a' },
        runAt: LATER,
        subject: { type: 'user', id: 'u1' },
      },
      { now: NOW },
    )

    expect(recorded).toStrictEqual({
      id: setup.only().id,
      kind: 'mail',
      key: '1',
      state: 'QUEUED',
      dirty: false,
      created: true,
    })
    expect(setup.only()).toMatchObject({
      payload: { to: 'a' },
      runAt: LATER,
      subjectType: 'user',
      subjectId: 'u1',
      serialKey: null,
      causedBy: 'request:trace',
      traceId: 'trace',
      createdBy: 'test',
      standing: false,
      createdAt: NOW,
    })
  })

  test('takes the serial key of the kind unless the record says otherwise', async () => {
    const { adapter, service } = outbox(registry)

    await service.recordMany([
      { ...base, kind: 'sync', key: '1' },
      { ...base, kind: 'sync', key: '2', serialKey: 'mine' },
      { ...base, kind: 'sync', key: '3', serialKey: null },
    ])

    expect(adapter.tasks().map((task) => task.serialKey)).toStrictEqual(['provider', 'mine', null])
  })

  test('files a task under the record of its kind unless it gives its own subject', async () => {
    const { adapter, service } = outbox(
      defineTasks()({ mail: { handler }, invoice: { subject: 'invoice', handler } }),
    )

    await service.recordMany([
      { ...base, kind: 'invoice', key: 'i1' },
      { ...base, kind: 'invoice', key: 'i2', subject: { type: 'user', id: 'u1' } },
      { ...base, kind: 'mail', key: '1' },
    ])

    expect(
      adapter.tasks().map(({ subjectType, subjectId }) => [subjectType, subjectId]),
    ).toStrictEqual([
      ['invoice', 'i1'],
      ['user', 'u1'],
      [null, null],
    ])
  })

  test('runs a task with no planned time now', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1', runAt: null }, { now: NOW })

    expect(setup.only().runAt).toStrictEqual(NOW)
  })

  test('takes a serial key that may be undefined, whichever way it records', async () => {
    const { adapter, service } = outbox(registry)

    const input = (key: string, serialKey?: string | null) => ({
      ...base,
      kind: 'sync' as const,
      key,
      serialKey,
    })

    await adapter.transaction((tx) => service.recordIn(tx, input('1')))
    await service.recordStandalone(input('2'))
    await service.recordMany([input('3')])
    await service.recordStandalone({ ...base, kind: 'mail', key: '4', serialKey: undefined })

    expect(adapter.tasks().map((task) => task.serialKey)).toStrictEqual([
      'provider',
      'provider',
      'provider',
      null,
    ])
  })

  test('exists only if its transaction commits', async () => {
    const { adapter, service } = outbox(registry)

    await expect(
      adapter.transaction(async (tx) => {
        await service.recordIn(tx, { ...base, kind: 'mail', key: 'lost' })

        expect(adapter.tasks()).toHaveLength(0)

        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')
    expect(adapter.tasks()).toHaveLength(0)
    expect(adapter.notifications).toHaveLength(0)

    await adapter.transaction((tx) => service.recordIn(tx, { ...base, kind: 'mail', key: 'kept' }))

    expect(adapter.tasks().map((task) => task.key)).toStrictEqual(['kept'])
    expect(adapter.notifications).toStrictEqual(['adonis_outbox_tasks'])
  })

  test.each([
    ['the database', (database: MemoryDatabase): any => database],
    ['undefined', (): any => undefined],
    ['null', (): any => null],
  ])('refuses %s where a transaction is due', async (_name, handle) => {
    const { adapter, service } = outbox(registry)
    const tx = handle(adapter.database)

    await expect(service.recordIn(tx, { ...base, kind: 'mail', key: '1' })).rejects.toMatchObject({
      name: 'OutboxTransactionRequiredError',
      code: 'E_OUTBOX_TRANSACTION_REQUIRED',
    })
    expect(adapter.tasks()).toHaveLength(0)
  })

  test('checks the `tx` option too, and leaves a call without one alone', async () => {
    const { adapter, service } = outbox(registry)
    const record = { ...base, kind: 'mail' as const, key: '1' }

    for (const tx of [adapter.database, null] as any[]) {
      await expect(service.record(record, { tx })).rejects.toThrow(OutboxTransactionRequiredError)
      await expect(service.recordMany([record], { tx })).rejects.toThrow(
        OutboxTransactionRequiredError,
      )
    }

    expect(adapter.tasks()).toHaveLength(0)

    await service.recordStandalone(record)
    await service.record({ ...record, key: '2' }, { tx: undefined })
    await adapter.transaction((tx) => service.recordMany([{ ...record, key: '3' }], { tx }))

    expect(adapter.tasks().map((task) => task.key)).toStrictEqual(['1', '2', '3'])
  })

  test('trusts the transaction of an adapter that cannot tell', async () => {
    const { isTransaction: _, ...adapter } = createMemoryAdapter()
    const service = new OutboxService({ registry, adapter })
    const record = { ...base, kind: 'mail' as const, key: '1' }

    await adapter.transaction((tx) => service.recordIn(tx, record))

    expect(adapter.tasks()).toHaveLength(1)
    await expect(service.recordIn(undefined as any, record)).rejects.toThrow(
      OutboxTransactionRequiredError,
    )
  })

  test('merges into the live task: latest payload, earliest time, sticky markers kept', async () => {
    const setup = outbox(registry)

    const first = await setup.service.record({
      ...base,
      kind: 'mail',
      key: '1',
      payload: { v: 1, old: true, accepted: true, refused: 'no', writeStarted: 'x' },
      runAt: LATER,
    })

    const second = await setup.service.record({
      ...base,
      kind: 'mail',
      key: '1',
      payload: { v: 2 },
      runAt: EARLIER,
    })

    expect(second).toMatchObject({ id: first.id, created: false, dirty: false })
    expect(setup.only()).toMatchObject({
      payload: { v: 2, accepted: true, refused: 'no' },
      runAt: EARLIER,
    })
    // An application adds its own markers with `stickyPayloadKeys`.
    expect(setup.only().payload).not.toHaveProperty('writeStarted')
  })

  test('keeps the sticky keys the application chose', async () => {
    const setup = outbox(registry, { options: { stickyPayloadKeys: ['step'] } })

    await setup.service.record({
      ...base,
      kind: 'mail',
      key: '1',
      payload: { step: 3, accepted: 1 },
    })
    await setup.service.record({ ...base, kind: 'mail', key: '1', payload: { v: 2 } })

    expect(setup.only().payload).toStrictEqual({ v: 2, step: 3 })
  })

  test('marks a running task to run again', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await patch(setup, { state: 'RUNNING', claimToken: 'token' })

    await expect(setup.service.record({ ...base, kind: 'mail', key: '1' })).resolves.toMatchObject({
      state: 'RUNNING',
      dirty: true,
      created: false,
    })
  })

  test('starts a new task once the previous one ended', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await patch(setup, { state: 'DONE', settledAt: NOW })
    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    expect(setup.adapter.tasks()).toHaveLength(2)
  })

  test('keeps one live task when two callers race for the same work', async () => {
    const { adapter, service } = outbox(registry)

    const recorded = await Promise.all(
      [1, 2, 3].map((v) => service.record({ ...base, kind: 'mail', key: '1', payload: { v } })),
    )

    expect(adapter.tasks()).toHaveLength(1)
    expect(recorded.filter((task) => task.created)).toHaveLength(1)
  })

  test('refuses a kind the registry does not have', async () => {
    const { adapter, service } = outbox<AnyTaskRegistry>(registry)

    await expect(
      service.recordMany([
        { ...base, kind: 'mail', key: '1' },
        { ...base, kind: 'mial', key: '2' },
      ]),
    ).rejects.toMatchObject({ code: 'E_TASK_KIND_UNKNOWN', message: /mial/u })
    expect(adapter.tasks()).toHaveLength(0)
  })
})

const inputs = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...base,
    kind: 'mail' as const,
    key: String(index),
  }))

describe('recording many', () => {
  test('counts a key listed twice once, with its latest payload', async () => {
    const setup = outbox(registry)

    const recorded = await setup.service.recordMany([
      { ...base, kind: 'mail', key: '1', payload: { v: 1 }, runAt: EARLIER },
      { ...base, kind: 'mail', key: '1', payload: { v: 2 }, runAt: LATER },
    ])

    expect(recorded).toHaveLength(1)
    expect(setup.only()).toMatchObject({ payload: { v: 2 }, runAt: EARLIER })
  })

  test('splits a large batch and still records all of it or none', async () => {
    const adapter = createMemoryAdapter()
    const sizes: number[] = []
    const { insertTasks } = adapter

    adapter.insertTasks = async (input, tx) => {
      sizes.push(input.records.length)

      if (sizes.length === 6) {
        throw new Error('connection lost')
      }

      return insertTasks(input, tx)
    }

    const { service } = outbox(registry, { adapter, options: { recordBatchSize: 2 } })

    await expect(service.recordMany(inputs(5))).resolves.toHaveLength(5)
    expect(sizes).toStrictEqual([2, 2, 1])
    expect(adapter.notifications).toHaveLength(1)

    await expect(
      service.recordMany(inputs(9).map((input) => ({ ...input, key: `new-${input.key}` }))),
    ).rejects.toThrow('connection lost')
    expect(adapter.tasks()).toHaveLength(5)
  })

  test('takes its locks in one order across batches, and answers in the order it was asked', async () => {
    const adapter = createMemoryAdapter()
    const stored: string[] = []
    const { insertTasks } = adapter

    adapter.insertTasks = async (input, tx) => {
      stored.push(...input.records.map((record) => `${record.kind}:${record.key}`))

      return insertTasks(input, tx)
    }

    const { service } = outbox(registry, { adapter, options: { recordBatchSize: 2 } })

    const recorded = await service.recordMany([
      { ...base, kind: 'sync', key: 'b' },
      { ...base, kind: 'mail', key: 'z' },
      { ...base, kind: 'sync', key: 'a' },
      { ...base, kind: 'mail', key: 'z' },
      { ...base, kind: 'mail', key: 'c' },
    ])

    expect(stored).toStrictEqual(['mail:c', 'mail:z', 'sync:a', 'sync:b'])
    expect(recorded.map((task) => `${task.kind}:${task.key}`)).toStrictEqual([
      'sync:b',
      'mail:z',
      'sync:a',
      'mail:c',
    ])
  })

  test('does nothing for an empty list', async () => {
    const { adapter, service } = outbox(registry)

    await expect(service.recordMany([])).resolves.toStrictEqual([])
    expect(adapter.notifications).toStrictEqual([])
  })

  test('records what is missing, batch after batch', async () => {
    const { adapter, service } = outbox(registry)
    const missing = inputs(5)
    const limits: number[] = []

    const recorded = await service.recordMissing(
      async (limit) => {
        limits.push(limit)

        return missing.splice(0, limit)
      },
      { batchSize: 2 },
    )

    expect(recorded).toBe(5)
    expect(limits).toStrictEqual([2, 2, 2])
    expect(adapter.tasks()).toHaveLength(5)
  })

  test('keeps the author and the subject a duplicate leaves out', async () => {
    const { adapter, service } = outbox(registry)
    const subject = { type: 'user', id: 'u1' }

    await service.recordMany([
      { kind: 'mail', key: 'twice', createdBy: 'user:1', subject },
      { kind: 'mail', key: 'twice' },
    ])

    expect(adapter.tasks()).toMatchObject([
      { key: 'twice', createdBy: 'user:1', subjectType: 'user', subjectId: 'u1' },
    ])
  })

  test('says who asked, when the record does not', async () => {
    const { adapter, service } = outbox(registry)

    await service.record({ kind: 'mail', key: 'plain' })
    await service.recordMissing(async () => [
      { kind: 'mail', key: 'missing' },
      { kind: 'mail', key: 'named', createdBy: 'import' },
    ])

    const authors = Object.fromEntries(adapter.tasks().map((task) => [task.key, task.createdBy]))

    expect(authors).toStrictEqual({ plain: 'system', missing: 'reconcile', named: 'import' })
  })
})

const unableToNotify = () => {
  const adapter = createMemoryAdapter()

  adapter.notify = async () => {
    throw new Error('connection lost')
  }

  return adapter
}

describe('waking workers', () => {
  test('only happens when a task is due', async () => {
    const { adapter, service } = outbox(registry)

    await service.record({ ...base, kind: 'mail', key: '1', runAt: LATER }, { now: NOW })

    expect(adapter.notifications).toHaveLength(0)

    await service.record({ ...base, kind: 'mail', key: '2' })

    expect(adapter.notifications).toHaveLength(1)
  })

  test('uses the channel of the application', async () => {
    const { adapter, service } = outbox(registry, { options: { notifyChannel: 'mine' } })

    await service.record({ ...base, kind: 'mail', key: '1' })

    expect(adapter.notifications).toStrictEqual(['mine'])
  })

  test('happens when an operator makes a task due', async () => {
    const setup = outbox(registry)
    const { adapter, service } = setup

    const { id } = await service.record(
      { ...base, kind: 'mail', key: '1', runAt: LATER },
      { now: NOW },
    )

    await service.runNow({ taskId: id, reason: 'asked' })

    expect(adapter.notifications).toHaveLength(1)

    await patch(setup, { state: 'FAILED' })
    await service.requeue({ taskId: id, reason: 'asked' })

    expect(adapter.notifications).toHaveLength(2)
  })

  test('happens when a release lets a task go, with its transaction', async () => {
    const setup = outbox(registry)
    const { adapter, service } = setup

    await service.record({ ...base, kind: 'mail', key: '1', runAt: LATER }, { now: NOW })
    await service.release({ kind: 'mail', keys: ['another'] })

    expect(adapter.notifications).toHaveLength(0)

    await patch(setup, { waitReason: 'QUOTA' })
    await adapter.transaction(async (tx) => {
      await expect(service.release({ kind: 'mail', keys: ['1'] }, { tx, now: NOW })).resolves.toBe(
        1,
      )
      expect(adapter.notifications).toHaveLength(0)
    })

    expect(adapter.notifications).toHaveLength(1)
  })

  test('never on a release given something else than a transaction', async () => {
    const setup = outbox(registry)
    const { adapter, service } = setup

    await service.record({ ...base, kind: 'mail', key: '1' }, { now: NOW })
    await patch(setup, { waitReason: 'QUOTA', runAt: LATER })

    const before = adapter.tasks()

    for (const tx of [adapter.database, null] as any[]) {
      await expect(service.release({ kind: 'mail', keys: ['1'] }, { tx })).rejects.toThrow(
        OutboxTransactionRequiredError,
      )
      // Even when there would have been nothing to release.
      await expect(service.release({ kind: 'mail', keys: [] }, { tx })).rejects.toThrow(
        'or leave `tx` out',
      )
    }

    expect(adapter.tasks()).toStrictEqual(before)
    await expect(
      service.release({ kind: 'mail', keys: ['1'] }, { tx: undefined, now: NOW }),
    ).resolves.toBe(1)
  })

  test('never fails a task that is already recorded: it is logged', async () => {
    const { telemetry, logs } = recordingTelemetry()
    const { adapter, service } = outbox(registry, { adapter: unableToNotify(), telemetry })

    await service.record({ ...base, kind: 'mail', key: '1' })

    expect(adapter.tasks()).toHaveLength(1)
    expect(logs).toMatchObject([{ level: 'warn', error: { message: 'connection lost' } }])
  })

  test('fails the transaction it is part of', async () => {
    const { adapter, service } = outbox(registry, { adapter: unableToNotify() })

    await expect(
      adapter.transaction((tx) => service.recordIn(tx, { ...base, kind: 'mail', key: '1' })),
    ).rejects.toThrow('connection lost')
    expect(adapter.tasks()).toHaveLength(0)
  })
})

describe('the columns of the application', () => {
  interface Extra {
    accountId: string | null
    notifyUserId: string | null
  }

  const adapter = () =>
    createMemoryAdapter<Extra, { accountIds?: string[] }>({
      coalesceColumns: ['notifyUserId'],
      matchesFilters: (task, { accountIds }) =>
        !accountIds || (task.accountId !== null && accountIds.includes(task.accountId)),
    })

  test('are stored, and merged as the adapter was told', async () => {
    const own = adapter()
    const service = new OutboxService({ registry, adapter: own })
    const record = { ...base, kind: 'mail', key: '1' } as const

    await service.record({ ...record, accountId: 'a1' })
    await service.record({ ...record, accountId: 'a2', notifyUserId: 'u1' })
    await service.record({ ...record, notifyUserId: null })

    expect(own.tasks()).toMatchObject([{ accountId: 'a1', notifyUserId: 'u1' }])
  })

  test('narrow a release', async () => {
    const own = adapter()
    const service = new OutboxService({ registry, adapter: own })

    for (const accountId of ['a1', 'a2']) {
      const { id } = await service.record({ ...base, kind: 'mail', key: accountId, accountId })

      await own.transaction((tx) =>
        own.updateTask(tx, { taskId: id, patch: { waitReason: 'QUOTA', runAt: LATER } }),
      )
    }

    await expect(
      service.release({ kind: 'mail', extraFilters: { accountIds: [] } }, { now: NOW }),
    ).resolves.toBe(0)
    await expect(
      service.release({ kind: 'mail', extraFilters: { accountIds: ['a1'] } }, { now: NOW }),
    ).resolves.toBe(1)
    expect(own.tasks().map((task) => task.waitReason)).toStrictEqual([null, 'QUOTA'])
  })
})

describe('releasing', () => {
  test('wakes the waiting tasks, marks the running ones, and leaves the others', async () => {
    const setup = outbox(registry)
    const { adapter, service } = setup

    const states = {
      waiting: { waitReason: 'QUOTA', runAt: LATER },
      due: { waitReason: 'QUOTA', runAt: EARLIER },
      scheduled: { runAt: LATER },
      running: { state: 'RUNNING' },
      failed: { state: 'FAILED' },
    } satisfies Record<string, TaskPatch>

    for (const [key, values] of Object.entries(states)) {
      const { id } = await service.record({
        ...base,
        kind: 'mail',
        key,
        subject: { type: 'user', id: key },
      })

      await adapter.transaction((tx) => adapter.updateTask(tx, { taskId: id, patch: values }))
    }

    await expect(
      service.release({ kind: 'mail', keys: Object.keys(states) }, { now: NOW }),
    ).resolves.toBe(2)
    expect(
      adapter.tasks().map((task) => [task.key, task.runAt, task.waitReason, task.dirty]),
    ).toMatchObject([
      ['waiting', NOW, null, false],
      ['due', EARLIER, 'QUOTA', false],
      ['scheduled', LATER, null, false],
      ['running', expect.any(Date), null, true],
      ['failed', expect.any(Date), null, false],
    ])
    await expect(
      service.release({ kind: 'mail', subjectType: 'user', subjectIds: ['running'] }),
    ).resolves.toBe(1)
    await expect(service.release({ kind: 'sync', keys: Object.keys(states) })).resolves.toBe(0)
  })

  test('needs a filter, and an empty one matches nothing', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1' })
    await patch(setup, { waitReason: 'QUOTA', runAt: LATER })

    await expect(setup.service.release({ kind: 'mail' }, { now: NOW })).resolves.toBe(0)
    await expect(setup.service.release({ kind: 'mail', keys: [] }, { now: NOW })).resolves.toBe(0)
    await expect(
      setup.service.release({ kind: 'mail', keys: ['1'], subjectIds: [] }, { now: NOW }),
    ).resolves.toBe(0)
  })
})

test('tells the most active progress of each subject', async () => {
  const { adapter, service } = outbox(registry)

  const record = async (subjectId: string, key: string, values: TaskPatch) => {
    const { id } = await service.record({
      ...base,
      kind: 'mail',
      key,
      subject: { type: 'user', id: subjectId },
    })

    await adapter.transaction((tx) => adapter.updateTask(tx, { taskId: id, patch: values }))
  }

  await record('u1', '1', { waitReason: 'QUOTA', runAt: LATER })
  await record('u1', '2', { state: 'RUNNING' })
  await record('u2', '3', { runAt: LATER })
  await record('u3', '4', { state: 'DONE' })

  const progress = await service.progress({
    subjectType: 'user',
    subjectIds: ['u1', 'u2', 'u3', 'u4'],
    kinds: ['mail'],
    now: NOW,
  })

  expect([...progress]).toStrictEqual([
    ['u1', { phase: 'RUNNING', at: null, reason: null }],
    ['u2', { phase: 'SCHEDULED', at: LATER, reason: null }],
  ])
  await expect(
    service.progress({ subjectType: 'user', subjectIds: [], kinds: ['mail'] }),
  ).resolves.toHaveProperty('size', 0)
})

const setupOne = async () => {
  const setup = outbox(registry)
  const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

  return { ...setup, id }
}

describe('accepting and refusing', () => {
  test('a refusal after "accepted" reaches the requester', async () => {
    const { service, only, id } = await setupOne()

    await expect(service.accept(id)).resolves.toBeTruthy()
    await expect(
      service.refuse({ taskId: id, reason: 'FULL', tell: async () => 'told them' }),
    ).resolves.toStrictEqual({ told: true, value: 'told them' })
    expect(only().payload).toStrictEqual({ accepted: true })
  })

  test('a refusal before "accepted" is left for the answer to carry', async () => {
    const { service, only, id } = await setupOne()
    let told = 0

    const tell = async () => {
      told += 1
    }

    await expect(service.refuse({ taskId: id, reason: 'FULL', tell })).resolves.toStrictEqual({
      told: false,
    })
    expect(only().payload).toStrictEqual({ refused: 'FULL' })
    await expect(service.accept(id)).resolves.toBeFalsy()
    expect(told).toBe(0)
  })

  test.each(['accept', 'refuse'])(
    'one of the two always happens when %s goes first',
    async (first) => {
      const { service, id } = await setupOne()
      const accept = () => service.accept(id)
      const refuse = () => service.refuse({ taskId: id, reason: 'FULL', tell: async () => null })

      const [accepted, refused] =
        first === 'accept'
          ? await Promise.all([accept(), refuse()])
          : await Promise.all([refuse(), accept()]).then(([a, b]) => [b, a] as const)

      expect(accepted).toBe(refused.told)
    },
  )

  test('a failed notice undoes the refusal', async () => {
    const { service, only, id } = await setupOne()

    await service.accept(id)

    await expect(
      service.refuse({
        taskId: id,
        reason: 'FULL',
        tell: async () => {
          throw new Error('mail is down')
        },
      }),
    ).rejects.toThrow('mail is down')
    expect(only().payload).toStrictEqual({ accepted: true })
  })

  test('a task that ended or never was cannot be accepted', async () => {
    const setup = await setupOne()

    await patch(setup, { state: 'DONE' })

    await expect(setup.service.accept(setup.id)).resolves.toBeFalsy()
    await expect(setup.service.accept('nobody')).resolves.toBeFalsy()
    await expect(
      setup.service.refuse({ taskId: 'nobody', reason: 'x', tell: async () => null }),
    ).resolves.toStrictEqual({ told: false })
  })
})

const throwBroken = async () => {
  throw new Error('broken')
}

describe('operators', () => {
  const by = { reason: 'asked', actorId: 'staff' }

  test.each(['FAILED', 'CANCELLED', 'SKIPPED'] as const)('requeue a %s task', async (state) => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    const id = await patch(setup, {
      state,
      attempts: 7,
      consecutiveFailures: 8,
      code: 'DOWN',
      settledAt: EARLIER,
      waitReason: 'x',
    })

    const task = await setup.service.requeue({ taskId: id, ...by, now: NOW })

    expect(task).toMatchObject({
      state: 'QUEUED',
      runAt: NOW,
      attempts: 0,
      consecutiveFailures: 0,
      code: null,
      settledAt: null,
      waitReason: null,
    })
    await expect(setup.service.getAttempts(id)).resolves.toMatchObject([
      {
        outcome: 'REQUEUED',
        code: 'OPERATOR_REQUEUE',
        actorId: 'staff',
        reason: 'asked',
        startedAt: NOW,
        endedAt: NOW,
      },
    ])
  })

  test('requeue the work with the task, or neither', async () => {
    const reset: { task: OutboxTask; tx: MemoryTransaction }[] = []
    let broken = false

    const setup = outbox(
      defineTasks<never, MemoryTransaction>()({
        mail: {
          handler: {
            run: handler,
            async requeue(task, tx) {
              reset.push({ task, tx })

              if (broken) {
                throw new Error('the delivery is locked')
              }
            },
          },
        },
      }),
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    const id = await patch(setup, { state: 'FAILED', code: 'DOWN' })

    broken = true

    await expect(setup.service.requeue({ taskId: id, ...by })).rejects.toThrow('locked')
    expect(setup.only()).toMatchObject({ state: 'FAILED', code: 'DOWN' })
    await expect(setup.service.getAttempts(id)).resolves.toStrictEqual([])

    broken = false
    await setup.service.requeue({ taskId: id, ...by })

    expect(setup.only().state).toBe('QUEUED')
    expect(reset[1]?.task).toMatchObject({ id, state: 'FAILED' })
    expect(reset[1]?.tx).toBeDefined()
  })

  test('cannot requeue beside a live task with the same key', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    const id = await patch(setup, { state: 'FAILED' })

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    await expect(setup.service.requeue({ taskId: id, ...by })).rejects.toBeInstanceOf(
      TaskLiveDuplicateError,
    )
    await expect(setup.service.getTask(id)).resolves.toHaveProperty('state', 'FAILED')
  })

  test('cancel a queued task, whose handler then gives up its work', async () => {
    const abandoned: string[] = []
    const cancelled: unknown[] = []

    const setup = outbox(
      defineTasks()({
        mail: {
          handler: {
            run: handler,
            abandon: async (task) => {
              abandoned.push(task.state)
            },
          },
        },
      }),
      {
        hooks: {
          onCancelled: ({ task, actorId, reason }) => {
            cancelled.push([task.code, actorId, reason])
          },
        },
      },
    )

    const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })
    const task = await setup.service.cancel({ taskId: id, ...by, now: NOW })

    expect(task).toMatchObject({ state: 'CANCELLED', code: 'OPERATOR_CANCEL', settledAt: NOW })
    expect(abandoned).toStrictEqual(['CANCELLED'])
    expect(cancelled).toStrictEqual([['OPERATOR_CANCEL', 'staff', 'asked']])
    await expect(setup.service.getAttempts(id)).resolves.toMatchObject([
      { outcome: 'CANCELLED', code: 'OPERATOR_CANCEL' },
    ])
  })

  test('cannot cancel a clock', async () => {
    const setup = outbox(registry)

    await setup.worker.ensureStanding()

    await expect(setup.service.cancel({ taskId: setup.only().id, ...by })).rejects.toBeInstanceOf(
      TaskStandingCancelError,
    )
  })

  test('ignore a failed task without abandoning it twice', async () => {
    const calls: string[] = []

    const setup = outbox(
      defineTasks()({
        mail: {
          handler: {
            run: handler,
            abandon: async () => {
              calls.push('abandon')
            },
          },
        },
      }),
      {
        hooks: {
          onCancelled: ({ task }) => {
            calls.push(String(task.code))
          },
        },
      },
    )

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    const id = await patch(setup, { state: 'FAILED', settledAt: EARLIER })

    await expect(setup.service.ignore({ taskId: id, ...by, now: NOW })).resolves.toMatchObject({
      state: 'CANCELLED',
      code: 'OPERATOR_IGNORE',
      settledAt: EARLIER,
    })
    expect(calls).toStrictEqual(['OPERATOR_IGNORE'])
  })

  test('run a waiting task now without spending a retry', async () => {
    const setup = outbox(registry)

    await setup.service.record({ ...base, kind: 'mail', key: '1' })

    const id = await patch(setup, { waitReason: 'QUOTA', runAt: LATER, attempts: 2 })

    await expect(setup.service.runNow({ taskId: id, ...by, now: NOW })).resolves.toMatchObject({
      state: 'QUEUED',
      runAt: NOW,
      waitReason: null,
      attempts: 2,
    })
    await expect(setup.service.getAttempts(id)).resolves.toMatchObject([
      { code: 'OPERATOR_RUN_NOW' },
    ])
  })

  test.each([
    ['requeue', ['QUEUED', 'RUNNING', 'DONE']],
    ['cancel', ['RUNNING', 'DONE', 'FAILED', 'SKIPPED', 'CANCELLED']],
    ['ignore', ['QUEUED', 'RUNNING', 'DONE', 'SKIPPED', 'CANCELLED']],
    ['runNow', ['RUNNING', 'DONE', 'FAILED', 'SKIPPED', 'CANCELLED']],
  ] as const)('are refused when they %s a task in another state', async (action, states) => {
    for (const state of states) {
      const setup = outbox(registry)

      await setup.service.record({ ...base, kind: 'mail', key: '1' })

      const id = await patch(setup, { state })

      const error: unknown = await setup.service[action]({ taskId: id, ...by }).catch(
        (error_: unknown) => error_,
      )

      expect(error).toBeInstanceOf(TaskStateConflictError)
      expect(error).toMatchObject({ state })
      expect(setup.adapter.attempts()).toHaveLength(0)
    }
  })

  test('are told when the task does not exist', async () => {
    const { service } = outbox(registry)

    await expect(service.runNow({ taskId: 'nobody', ...by })).rejects.toBeInstanceOf(
      TaskNotFoundError,
    )
    await expect(service.getTask('nobody')).rejects.toBeInstanceOf(TaskNotFoundError)
  })

  test('are not undone by a hook or an abandon that fails after commit', async () => {
    const { telemetry, logs } = recordingTelemetry()

    const setup = outbox(
      defineTasks()({ mail: { handler: { run: handler, abandon: throwBroken } } }),
      { telemetry, hooks: { onCancelled: throwBroken } },
    )

    const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

    await expect(setup.service.cancel({ taskId: id, ...by })).resolves.toHaveProperty(
      'state',
      'CANCELLED',
    )
    expect(logs.map((log) => log.message)).toStrictEqual([
      'The abandon handler of mail failed.',
      'The onCancelled hook failed.',
    ])
  })
})

test('lists the attempts of a task, newest first, up to the limit', async () => {
  const setup = outbox(registry, { options: { historyLimit: 2 } })
  const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

  for (const [index, now] of [EARLIER, NOW, LATER].entries()) {
    await setup.service.runNow({ taskId: id, reason: String(index), now })
  }

  const attempts = await setup.service.getAttempts(id)

  expect(attempts.map((each) => each.reason)).toStrictEqual(['2', '1'])
  await expect(setup.service.getAttempts(id, { limit: 9 })).resolves.toHaveLength(3)
})

test('purges closed tasks past their retention, in batches, failed ones later', async () => {
  const { adapter, service } = outbox(registry)

  const settle = async (key: string, state: OutboxTask['state'], days: number) => {
    const { id } = await service.record({ ...base, kind: 'mail', key })

    await service.runNow({ taskId: id, reason: 'x' })
    await adapter.transaction((tx) =>
      adapter.updateTask(tx, {
        taskId: id,
        patch: { state, settledAt: new Date(NOW.getTime() - days * DAY_MS) },
      }),
    )
  }

  await settle('done', 'DONE', 31)
  await settle('skipped', 'SKIPPED', 31)
  await settle('cancelled', 'CANCELLED', 31)
  await settle('recent', 'DONE', 29)
  await settle('failed', 'FAILED', 31)
  await settle('old failed', 'FAILED', 181)
  await service.record({ ...base, kind: 'mail', key: 'open' })

  await expect(service.purgeSettled({ now: NOW, batchSize: 2 })).resolves.toStrictEqual({
    purgedSettled: 3,
    purgedFailed: 1,
  })
  expect(adapter.tasks().map((task) => task.key)).toStrictEqual(['recent', 'failed', 'open'])
  expect(adapter.attempts()).toHaveLength(2)
  await expect(service.purgeSettled({ now: NOW, settledRetentionMs: 0 })).resolves.toStrictEqual({
    purgedSettled: 1,
    purgedFailed: 0,
  })
})

test('knows whether a worker, or one of a lane, is online', async () => {
  const { adapter, service } = outbox(registry)

  await adapter.saveWorker({ id: 'w1', lanes: ['sites'], now: NOW })

  const at = (ms: number) => new Date(NOW.getTime() + ms)

  await expect(service.workerOnline({ now: at(59_000) })).resolves.toBeTruthy()
  await expect(service.workerOnline({ now: at(60_000) })).resolves.toBeFalsy()
  await expect(service.workerOnline({ now: NOW, lane: 'sites' })).resolves.toBeTruthy()
  await expect(service.workerOnline({ now: NOW, lane: 'photos' })).resolves.toBeFalsy()
})

describe('finding the hooks of a handler without running it', () => {
  test('never runs a handler function to look for one', async () => {
    let runs = 0

    const setup = outbox(
      defineTasks()({
        mail: {
          handler: async () => {
            runs += 1

            return taskDone()
          },
        },
      }),
    )

    const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

    await setup.service.cancel({ taskId: id, reason: 'x' })
    await setup.service.requeue({ taskId: id, reason: 'x' })

    expect(runs).toBe(0)
  })

  test('never runs a handler function because its source says import', async () => {
    const imported: string[] = []

    const importInvoices = async () => {
      imported.push('invoices')

      return taskDone()
    }

    for (const each of [
      async () => importInvoices(),
      async () => {
        imported.push('import')

        return taskDone()
      },
    ]) {
      const setup = outbox(defineTasks()({ mail: { handler: each } }))
      const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

      await setup.service.cancel({ taskId: id, reason: 'x' })
      await setup.service.requeue({ taskId: id, reason: 'x' })
    }

    expect(imported).toStrictEqual([])
  })

  test('finds them behind the source of a bare import()', async () => {
    // Loaded without the transform of the test runner, which would rewrite the import() calls.
    const source = `
      export const calls = []
      export default class {
        async abandon() { calls.push('abandon') }
        async requeue() { calls.push('requeue') }
      }
      const here = import.meta.url
      export const loaders = [
        () => import(here),
        async () => import(here),
        () => { return import(here) },
        async function () { return import(here) },
        function load() { return import(here) },
        { async load() { return import(here) } }.load,
        ( ) => ( import(here) ),
        async () => await import(here),
        async () => { return await import(here); },
        () => /* the mail */ import(/* webpackChunkName: "mail" */ here),
        () => {
          // Only when it is needed.
          return import(here)
        },
      ]
    `

    const { calls, loaders } = await import(`data:text/javascript,${encodeURIComponent(source)}`)

    for (const load of loaders) {
      const setup = outbox(defineTasks()({ mail: { handler: load } }))
      const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

      await setup.service.cancel({ taskId: id, reason: 'x' })
      await setup.service.requeue({ taskId: id, reason: 'x' })
    }

    expect(calls).toStrictEqual(loaders.flatMap(() => ['abandon', 'requeue']))
  })

  test('finds them behind what a build makes of an import()', async () => {
    const source = `
      export const calls = []
      const exports_mail = {
        default: class {
          async abandon() { calls.push('abandon') }
          async requeue() { calls.push('requeue') }
        }
      }
      const init_mail = () => {}
      const require_mail = () => exports_mail
      const require = () => exports_mail
      const __toESM = (module) => module
      const __importStar = __toESM
      const _interop_require_wildcard = __toESM
      const _interopRequireWildcard = __toESM
      export const loaders = [
        // Bun, and Bun without its names.
        () => Promise.resolve().then(() => exports_mail),
        async()=>await Promise.resolve().then(()=>exports_mail),
        () => Promise.resolve().then(() => (init_mail(), exports_mail)),
        // esbuild and Rolldown.
        () => Promise.resolve().then(() => __toESM(require_mail())),
        // TypeScript, Babel and SWC to CommonJS.
        () => Promise.resolve().then(() => __importStar(require('./mail.js'))),
        function () { return Promise.resolve().then(function () { return __importStar(require('./mail.js')); }); },
        () => Promise.resolve().then(() => _interopRequireWildcard(require('./mail.js'))),
        ()=>Promise.resolve().then(()=>/*#__PURE__*/ _interop_require_wildcard(require('./mail.js'))),
      ]
    `

    const { calls, loaders } = await import(`data:text/javascript,${encodeURIComponent(source)}`)

    for (const load of loaders) {
      const setup = outbox(defineTasks()({ mail: { handler: load } }))
      const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

      await setup.service.cancel({ taskId: id, reason: 'x' })
      await setup.service.requeue({ taskId: id, reason: 'x' })
    }

    expect(calls).toStrictEqual(loaders.flatMap(() => ['abandon', 'requeue']))
  })

  test('never runs a handler that only looks like a loader', async () => {
    const source = `
      export const ran = []
      const send = () => { ran.push('sent') }
      const mail = { send }
      const here = import.meta.url
      export const handlers = [
        () => Promise.resolve().then(() => send()),
        () => Promise.resolve().then(() => mail.send()),
        () => Promise.resolve().then(() => (send(), mail)),
        () => Promise.resolve().then(() => mail).then(send),
        async () => { return (await import(here)).handlers.map(send) },
        async () => (await import(here)).handlers.map(send),
        () => (import(here), send()),
        async () => { await import(here); return send() },
        async () => { const { handlers } = await import(here); return send() },
      ]
    `

    const { handlers, ran } = await import(`data:text/javascript,${encodeURIComponent(source)}`)

    for (const each of handlers) {
      const setup = outbox(defineTasks()({ mail: { handler: each } }))
      const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

      await setup.service.cancel({ taskId: id, reason: 'x' })
      await setup.service.requeue({ taskId: id, reason: 'x' })
    }

    expect(ran).toStrictEqual([])
  })

  test('finds them behind a lazy import, a class and an object', async () => {
    const calls: string[] = []

    class Handler {
      run = handler

      async requeue() {
        calls.push('requeue')
      }

      async abandon() {
        calls.push('abandon')
      }
    }

    for (const each of [
      Handler,
      new Handler(),
      markLazyHandler(async () => ({ default: Handler })),
    ]) {
      const setup = outbox(defineTasks()({ mail: { handler: each } }))
      const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

      await setup.service.cancel({ taskId: id, reason: 'x' })
      await setup.service.requeue({ taskId: id, reason: 'x' })
    }

    expect(calls).toStrictEqual(['abandon', 'requeue', 'abandon', 'requeue', 'abandon', 'requeue'])
  })

  test('finds them in a module loaded with import()', async () => {
    const { calls } = await import('./fixtures/lazy_handler.js')

    const setup = outbox(
      defineTasks()({
        mail: {
          // The test runner rewrites import().
          handler: () => import('./fixtures/lazy_handler.js'),
        },
      }),
    )

    const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

    await setup.service.cancel({ taskId: id, reason: 'x' })
    await setup.service.requeue({ taskId: id, reason: 'x' })
    await setup.worker.processDue()

    expect(calls).toStrictEqual(['abandon', 'requeue', 'run'])
  })

  test('finds them behind a marked loader whose source was dropped, as Bun AOT builds do', async () => {
    const calls: string[] = []

    class Handler {
      async run() {
        calls.push('run')

        return taskDone()
      }

      async requeue() {
        calls.push('requeue')
      }

      async abandon() {
        calls.push('abandon')
      }
    }

    // JavaScript itself has no source to show for a proxy.
    const withoutSource = () => new Proxy(async () => ({ default: Handler }), {})

    const live = async (load: ReturnType<typeof withoutSource>) => {
      expect(Function.prototype.toString.call(load)).toContain('[native code]')

      const setup = outbox(defineTasks()({ mail: { handler: load } }))
      const { id } = await setup.service.record({ ...base, kind: 'mail', key: '1' })

      await setup.service.cancel({ taskId: id, reason: 'x' })
      await setup.service.requeue({ taskId: id, reason: 'x' })
      await setup.worker.processDue()

      expect(setup.only().state).toBe('DONE')

      return calls.splice(0)
    }

    await expect(live(markLazyHandler(withoutSource()))).resolves.toStrictEqual([
      'abandon',
      'requeue',
      'run',
    ])
    // Without the mark nothing says it is a loader, so it is not called just to find out.
    await expect(live(withoutSource())).resolves.toStrictEqual(['run'])
  })
})

test('traces each record on its diagnostics channel', async () => {
  const seen: unknown[] = []

  const subscriber = {
    asyncEnd: (message: { recorded?: readonly { key: string }[]; transactional: boolean }) => {
      seen.push([message.recorded?.map((task) => task.key), message.transactional])
    },
  }

  taskRecordChannel.subscribe(subscriber)

  try {
    await outbox(registry).service.record({ ...base, kind: 'mail', key: '1' })
  } finally {
    taskRecordChannel.unsubscribe(subscriber)
  }

  expect(seen).toStrictEqual([[['1'], false]])
})

test('a merged record waits for the transaction that holds the task', async () => {
  const { adapter, service, only } = outbox(registry)
  const { id } = await service.record({ ...base, kind: 'mail', key: '1', payload: { v: 1 } })
  const held = deferred()

  const settling = adapter.transaction(async (tx) => {
    await adapter.lockTask(tx, { taskId: id })
    await held.promise
    await adapter.updateTask(tx, { taskId: id, patch: { attempts: 3 } })
  })

  const merging = service.record({ ...base, kind: 'mail', key: '1', payload: { v: 2 } })

  held.resolve()
  await Promise.all([settling, merging])

  expect(only()).toMatchObject({ attempts: 3, payload: { v: 2 } })
})
