import { describe, expect, test, vi } from 'vite-plus/test'
import {
  createMemoryAdapter,
  createMemoryInboxStore,
  defineTasks,
  inboxProcessChannel,
  OutboxError,
  OutboxInbox,
  OutboxService,
  OutboxTransactionRequiredError,
  taskDone,
} from '../src/index.js'
import type { InboxStore, MemoryTransaction } from '../src/index.js'
import { DAY_MS, deferred } from './support.js'

const NOW = new Date('2026-01-02T03:04:05.000Z')

const message = { consumer: 'stripe', messageId: 'evt_1' } as const

const registry = defineTasks()({
  receipt: { internal: true, handler: async () => taskDone() },
})

/** An inbox and an outbox over one database in memory. */
const setup = (options?: { purgeBatchSize?: number }) => {
  const adapter = createMemoryAdapter()
  const store = createMemoryInboxStore(adapter.database)

  return {
    adapter,
    store,
    inbox: new OutboxInbox({ store, options }),
    service: new OutboxService({ registry, adapter }),
  }
}

describe('processInTransaction', () => {
  test('runs a message the first time, and only says so after that', async () => {
    const { adapter, inbox, store } = setup()
    const run = vi.fn<() => Promise<string>>(async () => 'paid')

    const receive = () =>
      adapter.transaction((tx) => inbox.processInTransaction(tx, { ...message, now: NOW, run }))

    await expect(receive()).resolves.toStrictEqual({ duplicate: false, value: 'paid' })
    await expect(receive()).resolves.toStrictEqual({ duplicate: true })
    expect(run).toHaveBeenCalledOnce()
    expect(store.messages()).toStrictEqual([{ ...message, processedAt: NOW }])
  })

  test('processes a message once by consumer, whatever their names look like', async () => {
    const { adapter, inbox } = setup()
    const seen: string[] = []

    const messages = [
      ['a', 'b:c'],
      ['a:b', 'c'],
      ['a', 'c'],
      ['a', 'b:c'],
    ] as const

    for (const [consumer, messageId] of messages) {
      await adapter.transaction((tx) =>
        inbox.processInTransaction(tx, {
          consumer,
          messageId,
          run: () => seen.push(`${consumer} ${messageId}`),
        }),
      )
    }

    expect(seen).toStrictEqual(['a b:c', 'a:b c', 'a c'])
  })

  test('commits the message with the tasks it records', async () => {
    const { adapter, inbox, service, store } = setup()

    const receive = (fail: boolean) =>
      adapter.transaction((tx) =>
        inbox.processInTransaction(tx, {
          ...message,
          run: async () => {
            await service.recordIn(tx, { kind: 'receipt', key: '1', createdBy: 'test' })

            if (fail) {
              throw new Error('no such customer')
            }
          },
        }),
      )

    await expect(receive(true)).rejects.toThrow('no such customer')
    expect(adapter.tasks()).toHaveLength(0)
    expect(store.messages()).toHaveLength(0)

    // Rolled back with the rest, so its next delivery runs it.
    await expect(receive(false)).resolves.toMatchObject({ duplicate: false })
    await expect(receive(false)).resolves.toStrictEqual({ duplicate: true })
    expect(adapter.tasks()).toHaveLength(1)
  })

  test('waits for the delivery that is running', async () => {
    const { adapter, inbox } = setup()
    const { promise, resolve } = deferred()
    const order: string[] = []

    const first = adapter.transaction((tx) =>
      inbox.processInTransaction(tx, {
        ...message,
        run: async () => {
          await promise
          order.push('first ran')
        },
      }),
    )

    const second = adapter.transaction(async (tx) => {
      const result = await inbox.processInTransaction(tx, {
        ...message,
        run: () => order.push('second ran'),
      })

      order.push('second answered')

      return result
    })

    resolve()

    await expect(first).resolves.toMatchObject({ duplicate: false })
    await expect(second).resolves.toStrictEqual({ duplicate: true })
    expect(order).toStrictEqual(['first ran', 'second answered'])
  })

  test.each([
    ['the database', 'database'],
    ['undefined', undefined],
    ['null', null],
  ])('refuses %s where a transaction is due', async (_name, handle) => {
    const { adapter, inbox, store } = setup()
    const run = vi.fn<() => void>()
    const tx: any = handle === 'database' ? adapter.database : handle
    const refused = inbox.processInTransaction(tx, { ...message, run })

    await expect(refused).rejects.toBeInstanceOf(OutboxTransactionRequiredError)
    await expect(refused).rejects.toThrow('or call `process`')
    expect(run).not.toHaveBeenCalled()
    expect(store.messages()).toHaveLength(0)
  })

  test('trusts the transaction of a store that cannot tell', async () => {
    const { adapter, store } = setup()
    const { isTransaction: _, ...unable } = store
    const inbox = new OutboxInbox({ store: unable })

    await expect(
      adapter.transaction((tx) => inbox.processInTransaction(tx, { ...message, run: () => 1 })),
    ).resolves.toStrictEqual({ duplicate: false, value: 1 })
    await expect(
      inbox.processInTransaction(undefined as any, { ...message, run: () => 1 }),
    ).rejects.toThrow(OutboxTransactionRequiredError)
  })
})

describe('process', () => {
  test('runs a message once without a transaction', async () => {
    const { inbox, store } = setup()
    const run = vi.fn<() => string>(() => 'sent')

    await expect(inbox.process({ ...message, now: NOW, run })).resolves.toStrictEqual({
      duplicate: false,
      value: 'sent',
    })
    await expect(inbox.process({ ...message, run })).resolves.toStrictEqual({ duplicate: true })
    expect(run).toHaveBeenCalledOnce()
    expect(store.messages()).toStrictEqual([{ ...message, processedAt: NOW }])
  })

  test('files the message after it ran, so one that failed runs again', async () => {
    const { inbox, store } = setup()

    await expect(
      inbox.process({
        ...message,
        run: () => {
          throw new Error('the provider is down')
        },
      }),
    ).rejects.toThrow('the provider is down')
    expect(store.messages()).toHaveLength(0)

    await expect(
      inbox.process({
        ...message,
        run: () => store.messages().length,
      }),
    ).resolves.toStrictEqual({ duplicate: false, value: 0 })
    expect(store.messages()).toHaveLength(1)
  })

  test('shares its messages with processInTransaction', async () => {
    const { adapter, inbox } = setup()

    await inbox.process({ ...message, run: () => 1 })

    await expect(
      adapter.transaction((tx) => inbox.processInTransaction(tx, { ...message, run: () => 2 })),
    ).resolves.toStrictEqual({ duplicate: true })
  })
})

test.each([
  ['consumer', ''],
  ['consumer', '  '],
  ['messageId', ''],
  ['messageId', undefined],
])('refuses a message whose %s is %j', async (name, value) => {
  const { adapter, inbox, store } = setup()
  const run = vi.fn<() => void>()
  const input = { ...message, [name]: value, run }

  const calls = [
    inbox.process(input),
    adapter.transaction((tx) => inbox.processInTransaction(tx, input)),
  ]

  for (const refused of await Promise.allSettled(calls)) {
    expect(refused).toMatchObject({
      status: 'rejected',
      reason: { code: 'E_INBOX_INVALID_INPUT', message: expect.stringContaining(`\`${name}\``) },
    })
  }

  expect(run).not.toHaveBeenCalled()
  expect(store.messages()).toHaveLength(0)
})

const fill = async (store: InboxStore<MemoryTransaction>, count: number) => {
  for (let day = 0; day < count; day += 1) {
    await store.record({
      consumer: 'stripe',
      messageId: `evt_${day}`,
      processedAt: new Date(NOW.getTime() + day * DAY_MS),
    })
  }
}

describe('purge', () => {
  test('deletes what was processed before the date, batch after batch', async () => {
    const { inbox, store } = setup({ purgeBatchSize: 2 })
    const purge = vi.spyOn(store, 'purge')

    await fill(store, 7)

    const processedBefore = new Date(NOW.getTime() + 5 * DAY_MS)

    await expect(inbox.purge({ processedBefore })).resolves.toBe(5)
    expect(purge.mock.calls).toStrictEqual(
      Array.from({ length: 3 }, () => [{ processedBefore, limit: 2 }]),
    )
    expect(store.messages().map(({ messageId }) => messageId)).toStrictEqual(['evt_5', 'evt_6'])
    await expect(inbox.purge({ processedBefore })).resolves.toBe(0)
  })

  test('takes a batch size of its own, and forgets what it deleted', async () => {
    const { inbox, store } = setup()
    const purge = vi.spyOn(store, 'purge')

    await fill(store, 2)
    await inbox.purge({ processedBefore: new Date(NOW.getTime() + DAY_MS), batchSize: 10 })

    expect(purge).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ limit: 10 }))
    await expect(
      inbox.process({ consumer: 'stripe', messageId: 'evt_0', run: () => 'again' }),
    ).resolves.toStrictEqual({ duplicate: false, value: 'again' })
  })

  test.each([0, -1, 1.5, Number.NaN])('refuses batches of %d', async (batchSize) => {
    const { inbox } = setup()
    const refused = inbox.purge({ processedBefore: NOW, batchSize })

    await expect(refused).rejects.toBeInstanceOf(OutboxError)
    await expect(refused).rejects.toMatchObject({ code: 'E_INBOX_INVALID_INPUT' })
  })
})

test('traces each message on its diagnostics channel', async () => {
  const { adapter, inbox } = setup()
  const ended: unknown[] = []
  const failed: unknown[] = []

  const subscriber = {
    asyncEnd: (context: object) => {
      ended.push({ ...context })
    },
    error: (context: { error: unknown }) => {
      failed.push(context.error)
    },
  }

  inboxProcessChannel.subscribe(subscriber)

  try {
    await inbox.process({ ...message, run: () => 1 })
    await adapter.transaction((tx) => inbox.processInTransaction(tx, { ...message, run: () => 1 }))

    await expect(
      inbox.process({
        consumer: 'stripe',
        messageId: 'evt_2',
        run: () => {
          throw new Error('refused')
        },
      }),
    ).rejects.toThrow('refused')
  } finally {
    inboxProcessChannel.unsubscribe(subscriber)
  }

  expect(ended).toMatchObject([
    { ...message, transactional: false, duplicate: false },
    { ...message, transactional: true, duplicate: true },
    { messageId: 'evt_2', transactional: false },
  ])
  expect(failed).toStrictEqual([new Error('refused')])
})

test('a store of its own has a database of its own', async () => {
  const store = createMemoryInboxStore()
  const inbox = new OutboxInbox({ store })

  await expect(
    store.database.transaction((tx) =>
      inbox.processInTransaction(tx, { ...message, run: () => 1 }),
    ),
  ).resolves.toStrictEqual({ duplicate: false, value: 1 })
  await expect(store.has(message)).resolves.toBeTruthy()
  await expect(store.has({ ...message, consumer: 'other' })).resolves.toBeFalsy()
})
