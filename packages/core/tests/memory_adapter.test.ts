import { describe, expect, test } from 'vite-plus/test'
import {
  createMemoryAdapter,
  createMemoryDeliveryStore,
  isUniqueViolation,
  MemoryDatabase,
  taskDone,
} from '../src/index.js'
import { deferred, outbox } from './support.js'

const registry = { mail: { internal: true, handler: async () => taskDone() } } as const
const base = { kind: 'mail', createdBy: 'test' } as const

describe('a transaction', () => {
  test('hides its writes until it commits, and forgets them when it fails', async () => {
    const { adapter, service } = outbox(registry)

    await adapter.transaction(async (tx) => {
      const { id } = await service.recordIn(tx, { ...base, key: '1' })

      expect(adapter.tasks()).toStrictEqual([])
      await expect(adapter.lockTask(tx, { taskId: id })).resolves.toMatchObject({ key: '1' })
      expect(adapter.notifications).toStrictEqual([])
    })

    expect(adapter.tasks()).toHaveLength(1)
    expect(adapter.notifications).toHaveLength(1)

    await expect(
      adapter.transaction(async (tx) => {
        await service.recordIn(tx, { ...base, key: '2' })
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(adapter.tasks()).toHaveLength(1)
    expect(adapter.notifications).toHaveLength(1)
  })

  test('makes another one wait for its locks, and frees them when it fails', async () => {
    const database = new MemoryDatabase()
    const gate = deferred()
    const order: string[] = []

    const first = database.transaction(async (tx) => {
      await database.lock(tx, 'row')
      await gate.promise
      order.push('first')
      throw new Error('undo')
    })

    const second = database.transaction(async (tx) => {
      expect(database.tryLock(tx, 'row')).toBeFalsy()

      await database.lock(tx, 'row')
      order.push('second')
    })

    gate.resolve()

    await expect(first).rejects.toThrow('undo')

    await second

    expect(order).toStrictEqual(['first', 'second'])
  })

  test('is shared by the tasks and the deliveries of one database', async () => {
    const database = new MemoryDatabase()
    const store = createMemoryDeliveryStore({ database })
    const { adapter, service } = outbox(registry, { adapter: createMemoryAdapter({ database }) })

    await store.add({ id: 'd' })

    await expect(
      adapter.transaction(async (tx) => {
        await service.recordIn(tx, { ...base, key: 'd' })
        await store.updateDelivery(
          { id: 'd', patch: { status: 'SENT', updatedAt: new Date() } },
          tx,
        )
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(adapter.tasks()).toStrictEqual([])
    expect(store.delivery('d')?.status).toBe('PLANNED')
  })
})

test('a transaction of another database is refused rather than waited for', async () => {
  const store = createMemoryDeliveryStore()

  await store.add({ id: 'd' })

  await expect(
    new MemoryDatabase().transaction((tx) => store.lockDelivery(tx, { id: 'd' })),
  ).rejects.toThrow('another MemoryDatabase')
})

test('rows are copies: changing one changes nothing stored', async () => {
  const { adapter, service, only } = outbox(registry)

  await service.record({ ...base, key: '1', payload: { nested: { v: 1 } } })
  ;(only().payload.nested as { v: number }).v = 2

  expect(only().payload).toStrictEqual({ nested: { v: 1 } })
  expect(adapter.tasks()).toHaveLength(1)
})

test('one work keeps one live task when many record it at once', async () => {
  const { adapter, service } = outbox(registry)

  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      service.record({ ...base, key: '1', payload: { [`k${index}`]: index } }),
    ),
  )

  expect(adapter.tasks()).toHaveLength(1)
})

test('two workers never hold the same serial key', async () => {
  const { adapter, service } = outbox(registry)

  await service.recordMany(['1', '2'].map((key) => ({ ...base, key, serialKey: 's' })))

  const claim = (token: string) =>
    adapter.claimTask({
      kinds: ['mail'],
      claimToken: token,
      leaseUntil: new Date(Date.now() + 60_000),
      workerId: token,
      now: new Date(),
    })

  const claimed = await Promise.all([claim('a'), claim('b')])

  expect(claimed.filter(Boolean)).toHaveLength(1)
  await expect(claim('c')).resolves.toBeNull()
})

test('a second live task for the same work is refused as Postgres would', async () => {
  const { adapter, service } = outbox(registry)
  const { id } = await service.record({ ...base, key: '1' })

  await adapter.transaction((tx) =>
    adapter.updateTask(tx, { taskId: id, patch: { state: 'DONE' } }),
  )
  await service.record({ ...base, key: '1' })

  const error = await adapter
    .transaction((tx) => adapter.updateTask(tx, { taskId: id, patch: { state: 'QUEUED' } }))
    .catch((error_: unknown) => error_)

  expect(isUniqueViolation(error)).toBeTruthy()
})

test('extra filters are refused when nothing can apply them', async () => {
  const adapter = createMemoryAdapter<{ tenant: string }, { tenant: string }>()

  await expect(
    adapter.releaseTasks({ kind: 'mail', now: new Date(), extraFilters: { tenant: 'a' } }),
  ).rejects.toThrow('matchesFilters')
})
