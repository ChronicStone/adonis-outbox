import { defineTasks, OutboxInbox, OutboxService, taskDone } from '@adonis-outbox/core'
import { sql } from 'drizzle-orm'
import { describe, expect, expectTypeOf, test, vi } from 'vite-plus/test'
import { createDrizzleAdapter, createDrizzleInboxStore, createOutboxSchema } from '../src/index.js'
import { DAY_MS, deferred, until, useDatabase } from './support.js'
import type { TestTx } from './support.js'

const NOW = new Date('2026-01-02T03:04:05.678Z')

const message = { consumer: 'stripe', messageId: 'evt_1' } as const

const schema = createOutboxSchema()
const { db } = useDatabase({ schema, tables: ['outbox_inbox'] })
const store = createDrizzleInboxStore({ db, schema })
const inbox = new OutboxInbox({ store })

const registry = defineTasks()({
  receipt: { internal: true, handler: async () => taskDone() },
})

const service = new OutboxService({ registry, adapter: createDrizzleAdapter({ db, schema }) })

const receipt = { kind: 'receipt', key: '1', createdBy: 'test' } as const

const messages = () => db.select().from(schema.inbox).orderBy(schema.inbox.processedAt)

/** The process that serves a transaction. */
const backendOf = async (tx: TestTx) => {
  const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)

  return rows[0]?.pid ?? 0
}

/** Which processes keep this one waiting for a lock. */
const blockersOf = async (pid: number) => {
  const { rows } = await db.execute<{ pids: number[] }>(
    sql`select pg_blocking_pids(${pid}) as pids`,
  )

  return rows[0]?.pids ?? []
}

/**
 * Two deliveries of one message: the second starts once the first is running, and the first only
 * ends, committed or not, once Postgres says that the second waits for it.
 */
const race = async (end: 'commits' | 'rolls back') => {
  const claimed = deferred<number>()
  const finish = deferred()
  const waiting = deferred<number>()
  const runs: string[] = []

  const first = db.transaction(async (tx) => {
    const pid = await backendOf(tx)

    return await inbox.processInTransaction(tx, {
      ...message,
      run: async () => {
        runs.push('first')
        await service.recordIn(tx, receipt)
        claimed.resolve(pid)
        await finish.promise

        if (end === 'rolls back') {
          throw new Error('no such customer')
        }

        return 'first'
      },
    })
  })

  const firstPid = await claimed.promise

  const second = db.transaction(async (tx) => {
    waiting.resolve(await backendOf(tx))

    return await inbox.processInTransaction(tx, {
      ...message,
      run: async () => {
        runs.push('second')
        await service.recordIn(tx, receipt)

        return 'second'
      },
    })
  })

  const secondPid = await waiting.promise

  await until(async () => {
    const pids = await blockersOf(secondPid)

    return pids.includes(firstPid)
  }, 'the second delivery to wait for the first')

  expect(runs).toStrictEqual(['first'])

  finish.resolve()

  const results = await Promise.allSettled([first, second])

  return { results, runs }
}

describe('two deliveries at once', () => {
  test('the second waits for the first to commit, and runs nothing', async () => {
    const { results, runs } = await race('commits')

    expect(results).toStrictEqual([
      { status: 'fulfilled', value: { duplicate: false, value: 'first' } },
      { status: 'fulfilled', value: { duplicate: true } },
    ])
    expect(runs).toStrictEqual(['first'])
    await expect(messages()).resolves.toMatchObject([message])
    await expect(db.$count(schema.tasks)).resolves.toBe(1)
  })

  test('the second runs when the first rolls back', async () => {
    const { results, runs } = await race('rolls back')

    expect(results).toMatchObject([
      { status: 'rejected', reason: { message: 'no such customer' } },
      { status: 'fulfilled', value: { duplicate: false, value: 'second' } },
    ])
    expect(runs).toStrictEqual(['first', 'second'])
    await expect(messages()).resolves.toMatchObject([message])
    // The task of the first one went with it.
    await expect(db.$count(schema.tasks)).resolves.toBe(1)
  })

  test('twenty of them run it once', async () => {
    const run = vi.fn<() => void>()

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        db.transaction((tx) => inbox.processInTransaction(tx, { ...message, run })),
      ),
    )

    expect(run).toHaveBeenCalledOnce()
    expect(results.filter(({ duplicate }) => !duplicate)).toHaveLength(1)
  })

  test('other messages, and other consumers, do not wait', async () => {
    const others = [
      { consumer: 'stripe', messageId: 'evt_2' },
      { consumer: 'billing', messageId: 'evt_1' },
    ]

    await db.transaction(async (tx) => {
      await inbox.processInTransaction(tx, { ...message, run: () => 1 })

      for (const other of others) {
        await expect(
          db.transaction((another) =>
            inbox.processInTransaction(another, { ...other, run: () => 2 }),
          ),
        ).resolves.toStrictEqual({ duplicate: false, value: 2 })
      }
    })

    await expect(messages()).resolves.toHaveLength(3)
  })
})

describe('the transaction', () => {
  test('is not the database, and not nothing', async () => {
    const run = vi.fn<() => void>()

    for (const tx of [db, undefined, null] as any[]) {
      await expect(inbox.processInTransaction(tx, { ...message, run })).rejects.toMatchObject({
        name: 'OutboxTransactionRequiredError',
        code: 'E_OUTBOX_TRANSACTION_REQUIRED',
      })
    }

    expect(run).not.toHaveBeenCalled()
    await expect(messages()).resolves.toHaveLength(0)
  })

  test('may be nested, and forgets the message with its savepoint', async () => {
    await db.transaction(async (tx) => {
      await expect(
        tx.transaction((nested) =>
          inbox.processInTransaction(nested, {
            ...message,
            run: () => {
              throw new Error('refused')
            },
          }),
        ),
      ).rejects.toThrow('refused')

      await expect(
        tx.transaction((nested) =>
          inbox.processInTransaction(nested, { ...message, now: NOW, run: () => 'handled' }),
        ),
      ).resolves.toStrictEqual({ duplicate: false, value: 'handled' })
    })

    await expect(messages()).resolves.toStrictEqual([{ ...message, processedAt: NOW }])
  })

  test('has the type of the database', () => {
    expectTypeOf(inbox).toEqualTypeOf<OutboxInbox<TestTx>>()

    expect(store.isTransaction).toBeTypeOf('function')
  })
})

test('process files a message once it ran', async () => {
  const run = vi.fn<() => string>(() => 'sent')

  await expect(
    inbox.process({
      ...message,
      run: () => {
        throw new Error('the provider is down')
      },
    }),
  ).rejects.toThrow('the provider is down')
  await expect(inbox.process({ ...message, now: NOW, run })).resolves.toStrictEqual({
    duplicate: false,
    value: 'sent',
  })
  await expect(inbox.process({ ...message, run })).resolves.toStrictEqual({ duplicate: true })
  expect(run).toHaveBeenCalledOnce()
  await expect(messages()).resolves.toStrictEqual([{ ...message, processedAt: NOW }])
})

const fill = (days: number) =>
  db.insert(schema.inbox).values(
    Array.from({ length: days }, (_, day) => ({
      consumer: day % 2 === 0 ? 'stripe' : 'billing',
      messageId: `evt_${day}`,
      processedAt: new Date(NOW.getTime() + day * DAY_MS),
    })),
  )

describe('purge', () => {
  test('deletes only the expired messages, in batches', async () => {
    await fill(7)

    const purge = vi.spyOn(store, 'purge')
    const processedBefore = new Date(NOW.getTime() + 5 * DAY_MS)

    await expect(inbox.purge({ processedBefore, batchSize: 2 })).resolves.toBe(5)
    expect(purge).toHaveBeenCalledTimes(3)

    purge.mockRestore()

    const left = await messages()

    expect(left.map(({ messageId }) => messageId)).toStrictEqual(['evt_5', 'evt_6'])
  })

  test('deletes the oldest first, and never the namesake of another consumer', async () => {
    await fill(3)
    await db.insert(schema.inbox).values({
      consumer: 'other',
      messageId: 'evt_0',
      processedAt: new Date(NOW.getTime() + DAY_MS),
    })

    await expect(
      store.purge({ processedBefore: new Date(NOW.getTime() + DAY_MS * 9), limit: 1 }),
    ).resolves.toBe(1)

    const left = await messages()

    expect(left).toHaveLength(3)
    expect(left).not.toContainEqual(expect.objectContaining({ ...message, messageId: 'evt_0' }))
    expect(left).toContainEqual(expect.objectContaining({ consumer: 'other', messageId: 'evt_0' }))
  })

  test('two at once share the work', async () => {
    await fill(40)

    const processedBefore = new Date(NOW.getTime() + 100 * DAY_MS)

    const purged = await Promise.all([
      inbox.purge({ processedBefore, batchSize: 3 }),
      inbox.purge({ processedBefore, batchSize: 3 }),
    ])

    // A batch cut short by the other one ends early, and the rest waits for the next purge.
    const rest = await inbox.purge({ processedBefore })

    expect(purged.reduce((total, count) => total + count, rest)).toBe(40)
    await expect(messages()).resolves.toHaveLength(0)
  })
})

test('uses the table name it is given', async () => {
  const renamed = createOutboxSchema({ tableNames: { inbox: 'seen_message' } })
  const other = new OutboxInbox({ store: createDrizzleInboxStore({ db, schema: renamed }) })

  await db.execute(sql`create table seen_message (like outbox_inbox including all)`)
  await other.process({ ...message, run: () => 1 })

  await expect(db.$count(renamed.inbox)).resolves.toBe(1)
  await expect(messages()).resolves.toHaveLength(0)
})
