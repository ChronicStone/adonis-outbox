import { defineTasks, OutboxInbox, OutboxService, taskDone } from '@adonis-outbox/core'
import type { Knex } from 'knex'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vite-plus/test'
import { createLucidInboxStore } from '../src/index.js'
import type { LucidClient } from '../src/index.js'
import { DAY_MS, FakeLucidDatabase, testOutbox, until, VARIANTS } from './support.js'
import type { FakeTransactionClient } from './support.js'

const NOW = new Date('2026-01-02T03:04:05.678Z')

const message = { consumer: 'stripe', messageId: 'evt_1' } as const

const registry = defineTasks()({
  receipt: { internal: true, handler: async () => taskDone() },
})

const receipt = { kind: 'receipt', key: '1', createdBy: 'test' } as const

/** The process that serves a transaction. */
const backendOf = async (tx: Knex.Transaction | FakeTransactionClient): Promise<number> => {
  const { rows } = await ('knexClient' in tx ? tx.knexClient : tx).raw(
    'select pg_backend_pid() as pid',
  )

  return rows[0].pid
}

describe.each(VARIANTS)('the inbox over $name', (variant) => {
  const { adapter, clear, close, db, open, options, schemaName, taskRows } = testOutbox(variant)
  const client: LucidClient = variant.client(db)
  const store = createLucidInboxStore<any>({ ...options, db: client })
  const inbox = new OutboxInbox<any>({ store })
  const service = new OutboxService({ registry, adapter })
  const snakeCase = variant.columnNaming === 'snake_case'

  const messages = async () => {
    const { rows } = await db.raw(
      'select consumer, ?? as "messageId", ?? as "processedAt" from ??.outbox_inbox order by 3',
      [
        snakeCase ? 'message_id' : 'messageId',
        snakeCase ? 'processed_at' : 'processedAt',
        schemaName,
      ],
    )

    return rows
  }

  const waitsFor = async (pid: number, blocker: number): Promise<boolean> => {
    const { rows } = await db.raw('select pg_blocking_pids(?) as pids', [pid])

    return rows[0].pids.includes(blocker)
  }

  /**
   * Two deliveries of one message: the second starts once the first is running, and the first only
   * ends, committed or not, once Postgres says that the second waits for it.
   */
  const race = async (end: 'commits' | 'rolls back') => {
    const claimed = Promise.withResolvers<number>()
    const finish = Promise.withResolvers<null>()
    const waiting = Promise.withResolvers<number>()
    const runs: string[] = []

    const first = adapter.transaction(async (tx) => {
      const pid = await backendOf(tx)

      return inbox.processInTransaction(tx, {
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

    const second = adapter.transaction(async (tx) => {
      waiting.resolve(await backendOf(tx))

      return inbox.processInTransaction(tx, {
        ...message,
        run: async () => {
          runs.push('second')
          await service.recordIn(tx, receipt)

          return 'second'
        },
      })
    })

    const secondPid = await waiting.promise

    await until(() => waitsFor(secondPid, firstPid), 'the second delivery to wait for the first')

    expect(runs).toStrictEqual(['first'])

    finish.resolve(null)

    const results = await Promise.allSettled([first, second])

    return { results, runs }
  }

  beforeAll(open)

  beforeEach(async () => {
    await clear()
    await db.raw('truncate ??.outbox_inbox', [schemaName])
  })

  afterAll(close)

  it('makes a second delivery wait for the first to commit, and run nothing', async () => {
    const { results, runs } = await race('commits')

    expect(results).toStrictEqual([
      { status: 'fulfilled', value: { duplicate: false, value: 'first' } },
      { status: 'fulfilled', value: { duplicate: true } },
    ])
    expect(runs).toStrictEqual(['first'])
    expect(await messages()).toMatchObject([message])
    expect(await taskRows()).toHaveLength(1)
  })

  it('runs the second delivery when the first rolls back', async () => {
    const { results, runs } = await race('rolls back')

    expect(results).toMatchObject([
      { status: 'rejected', reason: { message: 'no such customer' } },
      { status: 'fulfilled', value: { duplicate: false, value: 'second' } },
    ])
    expect(runs).toStrictEqual(['first', 'second'])
    expect(await messages()).toMatchObject([message])
    expect(await taskRows()).toHaveLength(1)
  })

  it('refuses the client where a transaction is due', async () => {
    const run = vi.fn<() => void>()

    for (const tx of [client, db, undefined, null]) {
      await expect(inbox.processInTransaction(tx, { ...message, run })).rejects.toMatchObject({
        name: 'OutboxTransactionRequiredError',
        code: 'E_OUTBOX_TRANSACTION_REQUIRED',
      })
    }

    expect(run).not.toHaveBeenCalled()
    expect(await messages()).toStrictEqual([])
  })

  it('takes a nested transaction, and forgets the message with its savepoint', async () => {
    await db.transaction(async (trx) => {
      await expect(
        trx.transaction((nested) =>
          inbox.processInTransaction(nested, {
            ...message,
            run: () => {
              throw new Error('refused')
            },
          }),
        ),
      ).rejects.toThrow('refused')

      await expect(
        trx.transaction((nested) =>
          inbox.processInTransaction(nested, { ...message, now: NOW, run: () => 'handled' }),
        ),
      ).resolves.toStrictEqual({ duplicate: false, value: 'handled' })
    })

    expect(await messages()).toStrictEqual([{ ...message, processedAt: NOW }])
  })

  it('processes a message without a transaction, and files it once it ran', async () => {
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
    expect(await messages()).toStrictEqual([{ ...message, processedAt: NOW }])
  })

  it('purges only the expired messages, in batches', async () => {
    for (let day = 0; day < 7; day += 1) {
      await store.record({
        consumer: day % 2 === 0 ? 'stripe' : 'billing',
        messageId: `evt_${day}`,
        processedAt: new Date(NOW.getTime() + day * DAY_MS),
      })
    }

    // The same id as an expired one, for a consumer that got it later.
    await store.record({
      consumer: 'other',
      messageId: 'evt_0',
      processedAt: new Date(NOW.getTime() + 8 * DAY_MS),
    })

    const purge = vi.spyOn(store, 'purge')
    const processedBefore = new Date(NOW.getTime() + 5 * DAY_MS)

    await expect(inbox.purge({ processedBefore, batchSize: 2 })).resolves.toBe(5)
    expect(purge).toHaveBeenCalledTimes(3)

    purge.mockRestore()

    const left: { messageId: string }[] = await messages()

    expect(left.map(({ messageId }) => messageId)).toStrictEqual(['evt_5', 'evt_6', 'evt_0'])
  })
})

it('has the transaction type of its client', () => {
  // Never connected: only its type matters.
  const lucid = new FakeLucidDatabase({} as Knex)
  const store = createLucidInboxStore({ db: lucid })

  expectTypeOf(new OutboxInbox({ store })).toEqualTypeOf<OutboxInbox<FakeTransactionClient>>()

  expect(lucid.connected).toStrictEqual([])
})
