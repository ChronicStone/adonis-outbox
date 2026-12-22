import type { TaskInsert, TaskPatch } from '@adonis-outbox/core'
import knex from 'knex'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createLucidAdapter, createLucidDeliveryStore } from '../src/index.js'
import { DATABASE_URL, defined, HOUR_MS, testOutbox, VARIANTS } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR_MS)

const record = (key: string, values: Partial<TaskInsert> = {}): TaskInsert => ({
  kind: 'job',
  key,
  payload: {},
  runAt: NOW,
  subjectType: null,
  subjectId: null,
  serialKey: null,
  causedBy: null,
  createdBy: 'test',
  traceId: null,
  extra: {},
  ...values,
})

/** Whether a promise is still pending after a while: whether it waits for a lock. */
const isBlocked = async (work: Promise<unknown>) => {
  const waited = Symbol('waited')

  const timer = new Promise((resolve) => {
    setTimeout(() => resolve(waited), 100)
  })

  return (await Promise.race([work, timer])) === waited
}

/** What the engine relies on but would hide when broken. */
describe.each(VARIANTS)('$name', (variant) => {
  const outbox = testOutbox(variant)
  const { adapter, db, schemaName } = outbox

  const insert = async (...records: TaskInsert[]) => {
    const recorded = await adapter.insertTasks({ records, stickyPayloadKeys: [], now: NOW })

    return recorded.map((task) => task.id)
  }

  const patch = (taskId: string | undefined, values: TaskPatch) =>
    adapter.transaction((tx) => adapter.updateTask(tx, { taskId: defined(taskId), patch: values }))

  const claim = () =>
    adapter.claimTask({
      kinds: ['job'],
      claimToken: 'token',
      leaseUntil: at(1),
      workerId: 'w',
      now: NOW,
    })

  const purge = () =>
    adapter.purgeTasks({ states: ['DONE', 'SKIPPED'], settledBefore: NOW, limit: 2 })

  beforeAll(outbox.open)

  beforeEach(outbox.clear)

  afterAll(outbox.close)

  it('claims by run time, whatever order the rows were inserted in', async () => {
    await insert(record('a', { runAt: at(-1) }), record('b', { runAt: at(-3) }))
    await insert(record('c', { runAt: at(-2) }))

    const claimed = [await claim(), await claim(), await claim()]

    expect(claimed.map((task) => task?.key)).toStrictEqual(['b', 'c', 'a'])
  })

  it('claims other work while a serial key is busy', async () => {
    await insert(
      record('a', { serialKey: 'provider', runAt: at(-3) }),
      record('b', { serialKey: 'provider', runAt: at(-2) }),
      record('c', { serialKey: 'other', runAt: at(-1) }),
    )

    const claimed = [await claim(), await claim(), await claim()]

    expect(claimed.map((task) => task?.key)).toStrictEqual(['a', 'c', undefined])
  })

  it('never purges more than it was asked, oldest first', async () => {
    const ids = await insert(record('a'), record('b'), record('c'))

    await patch(ids[0], { state: 'DONE', settledAt: at(-1) })
    await patch(ids[1], { state: 'SKIPPED', settledAt: at(-3) })
    await patch(ids[2], { state: 'DONE', settledAt: at(-2) })

    expect(await purge()).toBe(2)
    expect(await outbox.taskKeys()).toStrictEqual(['a'])
    expect(await purge()).toBe(1)
    expect(await purge()).toBe(0)
  })

  it('tells the standing tasks from the others', async () => {
    await insert(record('one-off'))
    await adapter.insertStanding({
      tasks: [{ kind: 'job', key: 'clock', serialKey: 'provider', runAt: NOW, createdBy: 'clock' }],
      now: NOW,
    })

    const standing = await adapter.findStandingTasks()

    expect(standing).toMatchObject([{ key: 'clock', serialKey: 'provider', createdBy: 'clock' }])

    await patch(standing[0]?.id, { state: 'FAILED', settledAt: NOW })

    expect(await adapter.findStandingTasks()).toStrictEqual([])
    expect(await adapter.findOpenFailures()).toStrictEqual([])
  })

  it('makes a second reader wait for a locked task', async () => {
    const [id] = await insert(record('a'))
    const taskId = defined(id)
    const reads: Promise<unknown>[] = []

    await adapter.transaction(async (tx) => {
      await adapter.lockTask(tx, { taskId })
      reads.push(adapter.transaction((other) => adapter.lockTask(other, { taskId })))

      expect(await isBlocked(defined(reads[0]))).toBeTruthy()

      await adapter.updateTask(tx, { taskId, patch: { code: 'CHANGED' } })
    })

    // It then reads what the first one wrote.
    expect(await reads[0]).toMatchObject({ code: 'CHANGED' })
  })

  it('leaves out of a patch what is undefined, and writes what is null', async () => {
    const [id] = await insert(record('a'))

    await patch(id, { code: 'KEPT', result: { v: 1 }, waitReason: 'WHY' })

    expect(await patch(id, {})).toMatchObject({ code: 'KEPT', result: { v: 1 } })
    expect(await patch(id, { code: undefined, result: undefined, waitReason: null })).toMatchObject(
      { code: 'KEPT', result: { v: 1 }, waitReason: null },
    )
    expect(await patch(id, { result: null })).toMatchObject({ code: 'KEPT', result: null })
  })

  it('answers an empty input without a statement', async () => {
    expect(await insert()).toStrictEqual([])
    expect(await adapter.findTasks([])).toStrictEqual([])

    await adapter.insertStanding({ tasks: [], now: NOW })
    await adapter.transaction((tx) => adapter.insertAttempts(tx, []))

    expect(await outbox.taskRows()).toStrictEqual([])
  })

  it('reads dates whatever parser the application gave to pg', async () => {
    const asText = knex({
      client: 'pg',
      connection: {
        connectionString: DATABASE_URL,
        types: { getTypeParser: () => String },
      },
    })

    const textual = createLucidAdapter({ ...outbox.options, db: asText })

    try {
      const [id] = await insert(record('a', { runAt: at(-1) }))

      expect(await textual.findTask(defined(id))).toMatchObject({
        runAt: at(-1),
        createdAt: NOW,
        settledAt: null,
        visibleAt: null,
      })
      expect(await textual.countByKind({ now: NOW })).toMatchObject([{ oldestDueAt: at(-1) }])
    } finally {
      await asText.destroy()
    }
  })

  describe('a delivery table', () => {
    const store = createLucidDeliveryStore({
      db: variant.client(db),
      columnNaming: 'snake_case',
      deliveries: { table: 'delivery', schemaName },
      recipients: { table: 'person', schemaName },
    })

    beforeAll(async () => {
      await db.raw(
        `create table ??.delivery (id text primary key, status text, attempt_count integer default 0,
          claim_token text, claimed_at timestamptz, claim_expires_at timestamptz, last_error text,
          sent_at timestamptz, updated_at timestamptz)`,
        [schemaName],
      )
      await db.raw(
        `create table ??.person (id integer primary key, delivery_id text, status text,
          attempt_count integer default 0, last_error text, sent_at timestamptz,
          updated_at timestamptz)`,
        [schemaName],
      )
      await db.raw(`insert into ??.delivery (id, status) values ('d', 'PLANNED')`, [schemaName])
      await db.raw(
        `insert into ??.person (id, delivery_id, status)
          values (10, 'd', 'PENDING'), (9, 'd', 'FAILED'), (1, 'd', 'SENT'), (2, 'other', 'PENDING')`,
        [schemaName],
      )
    })

    it('makes a second run wait for a locked delivery', async () => {
      const reads: Promise<unknown>[] = []

      await store.transaction(async (tx) => {
        await store.lockDelivery(tx, { id: 'd' })
        reads.push(store.transaction((other) => store.lockDelivery(other, { id: 'd' })))

        expect(await isBlocked(defined(reads[0]))).toBeTruthy()
      })

      expect(await reads[0]).toMatchObject({ status: 'PLANNED' })
    })

    it('lists its own people by id, in the statuses asked', async () => {
      const statuses = ['PENDING', 'FAILED'] as const

      const people = await store.transaction((tx) =>
        store.findRecipients(tx, { deliveryId: 'd', statuses }),
      )

      expect(people).toStrictEqual([
        { id: '9', lastError: null },
        { id: '10', lastError: null },
      ])
    })

    it('updates only the people of the delivery in those statuses', async () => {
      await store.transaction((tx) =>
        store.updateRecipients(tx, {
          deliveryId: 'd',
          statuses: ['PENDING'],
          patch: { status: 'SKIPPED', updatedAt: NOW },
        }),
      )

      const { rows } = await db.raw('select id, status from ??.person order by id', [schemaName])

      expect(rows).toStrictEqual([
        { id: 1, status: 'SENT' },
        { id: 2, status: 'PENDING' },
        { id: 9, status: 'FAILED' },
        { id: 10, status: 'SKIPPED' },
      ])
    })
  })
})
