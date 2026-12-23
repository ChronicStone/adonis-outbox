import { randomUUID } from 'node:crypto'
import {
  defineTask,
  defineTasks,
  OutboxService,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
  unchecked,
} from '@adonis-outbox/core'
import { count } from 'drizzle-orm'
import { Client } from 'pg'
import { afterEach, describe, expect, test } from 'vite-plus/test'
import { createDrizzleAdapter, createOutboxSchema } from '../src/index.js'
import {
  DATABASE_URL,
  deferred,
  HOUR_MS,
  MINUTE_MS,
  until,
  useDatabase,
  useOutbox,
} from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const by = { createdBy: 'test' }

const schema = createOutboxSchema()
const database = useDatabase({ schema })

const { adapter, attempts, change, countTasks, only, outbox, rows } = useOutbox(database, {
  schema,
})

const registry = defineTasks()({
  mail: { handler: async () => taskDone() },
  sms: { handler: async () => taskDone() },
})

const mail = (key: string, payload: Record<string, unknown> = {}) => ({
  ...by,
  kind: 'mail' as const,
  key,
  payload,
})

class RollbackError extends Error {
  constructor() {
    super('rolled back')
    this.name = 'RollbackError'
  }
}

describe('transactions', () => {
  test('records a task with the transaction that asked for it', async () => {
    const { service } = outbox(registry)

    const recorded = await database.db.transaction(async (tx) => {
      const task = await service.recordIn(tx, mail('1', { to: 'a' }))

      // Nobody else sees it yet.
      await expect(countTasks()).resolves.toBe(0)

      return task
    })

    expect(recorded).toStrictEqual({
      id: expect.any(String),
      kind: 'mail',
      key: '1',
      state: 'QUEUED',
      dirty: false,
      created: true,
    })
    await expect(only()).resolves.toMatchObject({ id: recorded.id, payload: { to: 'a' } })
  })

  test('forgets a task whose transaction rolls back, and keeps a standalone one', async () => {
    const { service } = outbox(registry)

    await expect(
      database.db.transaction(async (tx) => {
        await service.recordIn(tx, mail('inside'))
        await service.recordStandalone(mail('outside'))

        throw new RollbackError()
      }),
    ).rejects.toThrow(RollbackError)

    await expect(only()).resolves.toMatchObject({ key: 'outside' })
  })

  test('refuses the database where a transaction is due, and records nothing', async () => {
    const { service } = outbox(registry)
    const refusal = { code: 'E_OUTBOX_TRANSACTION_REQUIRED' }

    for (const tx of [database.db, undefined, null] as any[]) {
      await expect(service.recordIn(tx, mail('1'))).rejects.toMatchObject(refusal)
    }

    const tx: any = database.db

    await expect(service.record(mail('1'), { tx })).rejects.toMatchObject(refusal)
    await expect(service.recordMany([mail('1')], { tx })).rejects.toMatchObject(refusal)
    await expect(service.release({ kind: 'mail' }, { tx })).rejects.toMatchObject(refusal)
    await expect(countTasks()).resolves.toBe(0)

    await service.recordStandalone(mail('1'))

    await expect(only()).resolves.toMatchObject({ key: '1' })
  })

  test('records in a nested transaction, and forgets it with its savepoint', async () => {
    const { service } = outbox(registry)

    await database.db.transaction(async (tx) => {
      await tx.transaction((nested) => service.recordIn(nested, mail('kept')))

      await expect(
        tx.transaction(async (nested) => {
          await service.recordIn(nested, mail('lost'))

          throw new RollbackError()
        }),
      ).rejects.toThrow(RollbackError)
    })

    await expect(only()).resolves.toMatchObject({ key: 'kept' })
  })

  test('undoes a merge that rolls back', async () => {
    const { service } = outbox(registry)

    await service.record(mail('1', { v: 1 }))

    await expect(
      database.db.transaction(async (tx) => {
        await service.recordIn(tx, mail('1', { v: 2 }))

        throw new RollbackError()
      }),
    ).rejects.toThrow(RollbackError)

    await expect(only()).resolves.toMatchObject({ payload: { v: 1 } })
  })

  test('stores every field of a record', async () => {
    const { service } = outbox(registry, {
      telemetry: { getCorrelationId: () => 'trace-1', getActiveCause: () => 'request-1' },
    })

    await service.record(
      {
        ...mail('1', { nested: { list: [1, 'two', null] }, text: 'it\'s {"quoted"}' }),
        runAt: at(HOUR_MS),
        serialKey: 'provider',
        subject: { type: 'invoice', id: '42' },
      },
      { now: NOW },
    )

    await expect(only()).resolves.toStrictEqual({
      id: expect.any(String),
      kind: 'mail',
      key: '1',
      state: 'QUEUED',
      standing: false,
      subjectType: 'invoice',
      subjectId: '42',
      serialKey: 'provider',
      runAt: at(HOUR_MS),
      attempts: 0,
      runs: 0,
      consecutiveFailures: 0,
      claimToken: null,
      leaseUntil: null,
      workerId: null,
      dirty: false,
      waitReason: null,
      code: null,
      payload: { nested: { list: [1, 'two', null] }, text: 'it\'s {"quoted"}' },
      result: null,
      causedBy: 'request-1',
      createdBy: 'test',
      traceId: 'trace-1',
      lastRunAt: null,
      lastOkAt: null,
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
      settledAt: null,
    })
  })
})

describe('batches', () => {
  const many = Array.from({ length: 2300 }, (_, index) => mail(`k${index}`, { index }))

  test('records thousands of tasks in chunks, in their order', async () => {
    const { service } = outbox(registry)
    const recorded = await service.recordMany(many)

    expect(recorded.map((task) => task.key)).toStrictEqual(many.map((record) => record.key))
    expect(recorded.every((task) => task.created)).toBeTruthy()
    await expect(countTasks()).resolves.toBe(2300)
  })

  test('never deadlocks two batches given in opposite orders, however they are split', async () => {
    const { service } = outbox(registry, { options: { recordBatchSize: 2 } })
    const batch = many.slice(0, 12)

    for (let round = 0; round < 5; round += 1) {
      const recorded = await Promise.all(
        [batch, batch.toReversed(), batch, batch.toReversed()].map((records) =>
          service.recordMany(records),
        ),
      )

      expect(recorded.map((tasks) => tasks.length)).toStrictEqual([12, 12, 12, 12])
    }

    await expect(countTasks()).resolves.toBe(12)
  })

  test('records all of them or none', async () => {
    // The record that fails is in the last chunk, so the first ones were already inserted.
    const refused = { ...mail('z'), createdBy: 'a null byte: \u0000' }
    const broken = many.with(0, refused)
    const { service } = outbox(registry)

    await expect(service.recordMany(broken)).rejects.toThrow(/Failed query/u)
    await expect(countTasks()).resolves.toBe(0)

    await expect(
      database.db.transaction((tx) => service.recordMany(broken, { tx })),
    ).rejects.toThrow(/Failed query/u)
    await expect(countTasks()).resolves.toBe(0)
  })

  test('merges the records of one batch that name the same work', async () => {
    const { service } = outbox(registry)

    const recorded = await service.recordMany(
      [
        { ...mail('1', { v: 1 }), runAt: at(MINUTE_MS) },
        { ...by, kind: 'sms', key: '1' },
        { ...mail('1', { v: 2 }), runAt: at(HOUR_MS) },
      ],
      { now: NOW },
    )

    expect(recorded).toHaveLength(2)

    const stored = await rows()

    expect(stored.find((task) => task.kind === 'mail')).toMatchObject({
      payload: { v: 2 },
      runAt: at(MINUTE_MS),
    })
    expect(stored.find((task) => task.kind === 'sms')).toMatchObject({ key: '1' })
  })

  test('never deadlocks two batches that share their tasks in opposite orders', async () => {
    const { service } = outbox(registry)
    const shared = many.slice(0, 400)

    await service.recordMany(shared)

    const rounds = Array.from({ length: 6 }, (_, index) =>
      service.recordMany(index % 2 === 0 ? shared : shared.toReversed()),
    )

    const answers = await Promise.all(rounds)

    expect(answers.flat().every((task) => !task.created)).toBeTruthy()
    await expect(countTasks()).resolves.toBe(400)
  })

  test('inserts nothing for an empty batch', async () => {
    await expect(
      adapter.insertTasks({ records: [], stickyPayloadKeys: [], now: NOW }),
    ).resolves.toStrictEqual([])
    await expect(adapter.insertStanding({ tasks: [], now: NOW })).resolves.toBeUndefined()
    await expect(countTasks()).resolves.toBe(0)
  })
})

describe('one live task for each kind and key', () => {
  test('merges a record into the queued task: newest payload, earliest time', async () => {
    const { service } = outbox(registry)

    const first = await service.record(
      { ...mail('1', { v: 1, old: true }), runAt: at(HOUR_MS), subject: { type: 'a', id: '1' } },
      { now: NOW },
    )

    const second = await service.record(
      { ...mail('1', { v: 2 }), runAt: at(MINUTE_MS), subject: { type: 'b', id: '2' } },
      { now: at(1) },
    )

    expect(second).toStrictEqual({ ...first, created: false })
    await expect(only()).resolves.toMatchObject({
      payload: { v: 2 },
      runAt: at(MINUTE_MS),
      subjectType: 'a',
      subjectId: '1',
      updatedAt: at(1),
    })

    await service.record({ ...mail('1', { v: 3 }), runAt: at(2 * HOUR_MS) }, { now: at(2) })

    await expect(only()).resolves.toMatchObject({ payload: { v: 3 }, runAt: at(MINUTE_MS) })
  })

  test('lets a hundred callers record the same work at once', async () => {
    const { service } = outbox(registry)

    const recorded = await Promise.all(
      Array.from({ length: 100 }, (_, index) => service.record(mail('1', { index }))),
    )

    expect(new Set(recorded.map((task) => task.id)).size).toBe(1)
    expect(recorded.filter((task) => task.created)).toHaveLength(1)
    await expect(countTasks()).resolves.toBe(1)
  })

  test('starts a new task once the last one is closed', async () => {
    const { service, worker } = outbox(registry)
    const first = await service.record(mail('1'))

    await worker.processDue()

    const second = await service.record(mail('1'))

    expect(second).toMatchObject({ created: true })
    expect(second.id).not.toBe(first.id)
    await expect(countTasks()).resolves.toBe(2)
  })

  test('runs a task recorded while it ran once more, with the newest payload', async () => {
    const started = deferred()
    const release = deferred()
    const seen: unknown[] = []

    const { service, worker } = outbox({
      mail: defineTask({
        payload: unchecked<{ v: number }>(),
        handler: async (task) => {
          seen.push(task.payload.v)

          if (seen.length === 1) {
            started.resolve()
            await release.promise
          }

          return taskDone({ v: task.payload.v })
        },
      }),
    })

    await service.record({ ...by, kind: 'mail', key: '1', payload: { v: 1 } })

    const run = worker.processDue({ limit: 1 })

    await started.promise
    await service.record({ ...by, kind: 'mail', key: '1', payload: { v: 2 } })

    const merged = await service.record({ ...by, kind: 'mail', key: '1', payload: { v: 3 } })

    expect(merged).toMatchObject({ state: 'RUNNING', dirty: true, created: false })

    release.resolve()
    await run

    await expect(only()).resolves.toMatchObject({
      state: 'QUEUED',
      dirty: false,
      payload: { v: 3 },
    })

    await worker.processDue()

    await expect(only()).resolves.toMatchObject({ state: 'DONE', runs: 2, result: { v: 3 } })
    expect(seen).toStrictEqual([1, 3])
    await expect(attempts()).resolves.toMatchObject([
      { number: 1, outcome: 'DONE', result: { v: 1 } },
      { number: 2, outcome: 'DONE', result: { v: 3 } },
    ])
  })

  test('keeps the markers a run left on the payload, unless they are null', async () => {
    const { service } = outbox(registry, {
      options: { stickyPayloadKeys: ['accepted', 'writeStarted'] },
    })

    const { id } = await service.record(mail('1', { v: 1 }))

    await expect(service.accept(id)).resolves.toBeTruthy()

    await adapter.transaction((tx) =>
      adapter.mergePayload(tx, {
        taskId: id,
        values: { writeStarted: { at: 'now', cursor: null, tried: [null] }, other: 1 },
      }),
    )
    await service.record(mail('1', { v: 2 }))

    await expect(only()).resolves.toMatchObject({
      payload: {
        v: 2,
        accepted: true,
        // Only a marker that is null itself is dropped, not what it holds.
        writeStarted: { at: 'now', cursor: null, tried: [null] },
      },
    })

    const merged = await only()

    expect(Object.keys(merged.payload).toSorted()).toStrictEqual(['accepted', 'v', 'writeStarted'])

    await change(id, { payload: { accepted: null } })
    await service.record(mail('1', { v: 3 }))

    const task = await only()

    expect(task.payload).toStrictEqual({ v: 3 })
  })

  test('keeps the markers the application chose, whatever their name', async () => {
    const { service } = outbox(registry, { options: { stickyPayloadKeys: ["it's"] } })

    await service.record(mail('1', { "it's": 1, accepted: true }))
    await service.record(mail('1', { v: 2 }))

    const task = await only()

    expect(task.payload).toStrictEqual({ v: 2, "it's": 1 })
  })

  test('replaces the whole payload without markers to keep', async () => {
    const { service } = outbox(registry, { options: { stickyPayloadKeys: [] } })

    await service.record(mail('1', { accepted: true }))
    await service.record(mail('1', { v: 2 }))

    const task = await only()

    expect(task.payload).toStrictEqual({ v: 2 })
  })
})

const isListening = async () => {
  const { rows: found } = await database.pool.query(
    'select 1 from pg_stat_activity where query ilike $1',
    [`listen %${database.channel}%`],
  )

  return found.length > 0
}

describe('waking the workers', () => {
  const clients: Client[] = []

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.end()))
  })

  const listen = async () => {
    const heard: string[] = []
    const client = new Client({ connectionString: DATABASE_URL })

    clients.push(client)
    await client.connect()
    client.on('notification', ({ channel, payload }) => heard.push(`${channel}:${payload}`))
    await client.query(`listen "${database.channel}"`)

    return { heard, settled: () => client.query('select 1') }
  }

  test('notifies when the transaction commits, not before and not when it rolls back', async () => {
    const { heard, settled } = await listen()
    const { service } = outbox(registry)

    await database.db.transaction(async (tx) => {
      await service.recordIn(tx, mail('1'))
      await settled()

      expect(heard).toStrictEqual([])
    })
    await until(() => heard.length > 0, 'the notification')

    expect(heard).toStrictEqual([`${database.channel}:`])

    await database.db
      .transaction(async (tx) => {
        await service.recordIn(tx, mail('2'))

        throw new RollbackError()
      })
      .catch(() => {})
    await service.record({ ...mail('3'), runAt: new Date(Date.now() + HOUR_MS) })
    await settled()

    expect(heard).toHaveLength(1)
  })

  test('carries a payload when one is given, and waits for the commit with it', async () => {
    const { heard, settled } = await listen()
    const { channel } = database

    await adapter.notify(channel)
    await adapter.notify(channel, undefined, SWITCHES_NOTIFY_PAYLOAD)
    await adapter.transaction(async (tx) => {
      await adapter.notify(channel, tx, "it's")
      await settled()

      expect(heard).not.toContain(`${channel}:it's`)
    })
    await until(() => heard.length > 2, 'the notifications')

    expect(heard).toStrictEqual([
      `${channel}:`,
      `${channel}:${SWITCHES_NOTIFY_PAYLOAD}`,
      `${channel}:it's`,
    ])
  })

  test('runs a task within the poll interval as soon as its transaction commits', async () => {
    const ran = deferred<number>()

    const { createWorker, service } = outbox(
      {
        mail: defineTask({
          handler: async () => {
            ran.resolve(Date.now())

            return taskDone()
          },
        }),
      },
      // A poll alone would take a minute.
      { options: { pollIntervalMs: MINUTE_MS } },
    )

    const listening = createDrizzleAdapter({ db: database.db, schema, listenUrl: DATABASE_URL })
    const worker = createWorker({ listenUrl: listening.listenUrl })

    worker.start()
    await until(() => isListening(), 'the LISTEN connection')
    await until(() => service.workerOnline(), 'the worker')

    const recordedAt = Date.now()

    await database.db.transaction(async (tx) => {
      await service.recordIn(tx, { ...by, kind: 'mail', key: randomUUID() })
    })

    expect((await ran.promise) - recordedAt).toBeLessThan(5000)

    await worker.stop()

    await expect(only()).resolves.toMatchObject({ state: 'DONE' })
  })
})

test('takes the database for what it is given, a transaction included', async () => {
  await database.db.transaction(async (tx) => {
    const nested = createDrizzleAdapter({ db: tx, schema })
    const service = new OutboxService({ registry, adapter: nested })

    await service.record(mail('1'))

    const [found] = await tx.select({ total: count() }).from(schema.tasks)

    expect(found).toStrictEqual({ total: 1 })
    expect(nested.schema).toBe(schema)
  })
})
