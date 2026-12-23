import {
  createMemoryAdapter,
  createMemoryDeliveryStore,
  createMemoryInboxStore,
  defineTasks,
  OutboxFence,
  OutboxInbox,
  OutboxOverview,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
  taskFail,
} from '@adonis-outbox/core'
import type { OutboxAdapter } from '@adonis-outbox/core'
import type { EventsList } from '@adonisjs/core/types'
import { describe, expect, expectTypeOf, test, vi } from 'vite-plus/test'
import { drivers } from '../src/drivers.js'
import OutboxProvider from '../src/provider.js'
import { defineSwitches } from '../src/switches.js'
import Mailer from './fixtures/app/mailer.js'
import Operations from './fixtures/app/operations.js'
import { switches } from './fixtures/app/switches.js'
import type { ExtraColumns } from './fixtures/app/tasks.js'
import { createApp, until } from './support.js'

const mail = { kind: 'mail.send', createdBy: 'test', payload: { to: 'ada@example.com' } } as const

const failingTasks = {
  'job.fail': { handler: async () => taskFail({ code: 'NOPE' }) },
} as const

const memoryDriver = () => {
  const adapter = createMemoryAdapter<ExtraColumns>()

  const inboxStore = createMemoryInboxStore(adapter.database)

  return {
    adapter,
    inboxStore,
    driver: drivers.custom(async () => ({ adapter, inboxStore })),
  }
}

describe('container bindings', () => {
  test('the services share one adapter', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const outbox = await app.container.make('outbox')
    const overview = await app.container.make('outbox.overview')

    await outbox.record({ ...mail, key: 'a' })

    const report = await overview.overview()

    expect(adapter.tasks()).toHaveLength(1)
    expect(report.totals.queued).toBe(1)
    await expect(app.container.make('outbox')).resolves.toBe(outbox)
  })

  test('the fence reads the same tasks as the worker', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const outbox = await app.container.make('outbox')
    const fence = await app.container.make('outbox.fence')

    await outbox.record({ ...mail, key: 'a' })

    const claimed = await adapter.claimTask({
      kinds: ['mail.send'],
      claimToken: 'token',
      leaseUntil: new Date(Date.now() + 60_000),
      workerId: 'w',
      now: new Date(),
    })

    await expect(
      fence.assertHeld({ id: claimed?.id ?? '', claimToken: 'token' }),
    ).resolves.toBeUndefined()
    await expect(fence.assertHeld({ id: claimed?.id ?? '', claimToken: 'other' })).rejects.toThrow(
      'lease was lost',
    )
  })

  test('handler classes are built by the container, with what they inject', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const mailer = new Mailer()

    app.container.singleton(Mailer, () => mailer)

    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')

    await outbox.record({ ...mail, key: 'a', accountId: 'acme' })

    await expect(worker.processDue()).resolves.toBe(1)

    expect(mailer.sent).toStrictEqual(['ada@example.com'])
    expect(adapter.tasks()[0]).toMatchObject({
      state: 'DONE',
      result: { messageId: 'message-1:acme' },
    })
  })

  test('@inject() gives the same instances as the names', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const operations = await app.container.make(Operations)

    await expect(app.container.make('outbox')).resolves.toBe(operations.outbox)
    await expect(app.container.make('outbox.worker')).resolves.toBe(operations.worker)
    await expect(app.container.make('outbox.fence')).resolves.toBe(operations.fence)
    await expect(app.container.make('outbox.overview')).resolves.toBe(operations.overview)
    await expect(app.container.make('outbox.inbox')).resolves.toBe(operations.inbox)
    await expect(app.container.make('outbox.switches')).resolves.toBe(operations.switches)

    expect(operations.outbox).toBeInstanceOf(OutboxService)
    expect(operations.worker).toBeInstanceOf(OutboxWorker)
    expect(operations.fence).toBeInstanceOf(OutboxFence)
    expect(operations.overview).toBeInstanceOf(OutboxOverview)
    expect(operations.inbox).toBeInstanceOf(OutboxInbox)
    expect(operations.switches).toBeInstanceOf(OutboxSwitches)

    await operations.outbox.record({ ...mail, key: 'a' })

    expect(adapter.tasks()).toHaveLength(1)
  })

  test('swapping a class in a test swaps its name too', async () => {
    const { driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })

    const fake = new OutboxService<any, any, any, any, any>({
      registry: {},
      adapter: createMemoryAdapter(),
    })

    app.container.swap(OutboxService, () => fake)

    await expect(app.container.make('outbox')).resolves.toBe(fake)

    app.container.restore(OutboxService)

    await expect(app.container.make('outbox')).resolves.not.toBe(fake)
  })

  test('an outbox that could not be built is built again the next time', async () => {
    const adapter = createMemoryAdapter<ExtraColumns>()
    let down = true

    const app = await createApp({
      outbox: {
        driver: drivers.custom(async () => {
          if (down) {
            throw new Error('no secrets yet')
          }

          return { adapter }
        }),
      },
    })

    await Promise.all([
      expect(app.container.make('outbox')).rejects.toThrow('no secrets yet'),
      expect(app.container.make('outbox.worker')).rejects.toThrow('no secrets yet'),
    ])

    down = false

    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')

    await outbox.record({ ...mail, key: 'a' })

    await expect(worker.processDue()).resolves.toBe(1)
    expect(adapter.tasks()).toMatchObject([{ state: 'DONE' }])
  })

  test('says what to do without a configuration', async () => {
    const app = await createApp({ outbox: null })

    await expect(app.container.make('outbox')).rejects.toThrow('node ace configure adonis-outbox')
  })
})

describe('the inbox', () => {
  const event = { consumer: 'stripe', messageId: 'evt_1' }

  test('files a message with the task its handling records, once', async () => {
    const { adapter, driver, inboxStore } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const { inbox, outbox } = await app.container.make(Operations)

    const receive = () =>
      adapter.transaction((tx) =>
        inbox.processInTransaction(tx, {
          ...event,
          run: () => outbox.recordIn(tx, { ...mail, key: 'a' }),
        }),
      )

    await expect(receive()).resolves.toMatchObject({ duplicate: false, value: { created: true } })
    await expect(receive()).resolves.toStrictEqual({ duplicate: true })

    expect(adapter.tasks()).toHaveLength(1)
    expect(inboxStore.messages()).toMatchObject([event])
  })

  test('purges by the batches of the options', async () => {
    const { driver, inboxStore } = memoryDriver()
    const purge = vi.spyOn(inboxStore, 'purge')
    const app = await createApp({ outbox: { driver, options: { purgeBatchSize: 7 } } })
    const inbox = await app.container.make('outbox.inbox')
    const processedBefore = new Date()

    await expect(inbox.purge({ processedBefore })).resolves.toBe(0)
    expect(purge).toHaveBeenCalledExactlyOnceWith({ limit: 7, processedBefore })
  })

  test('is only refused when used, with a driver that has none', async () => {
    const adapter = createMemoryAdapter<ExtraColumns>()
    const app = await createApp({ outbox: { driver: drivers.custom(() => ({ adapter })) } })
    const outbox = await app.container.make('outbox')
    const inbox = await app.container.make('outbox.inbox')
    const run = vi.fn<() => void>()

    await expect(outbox.record({ ...mail, key: 'a' })).resolves.toMatchObject({ created: true })

    const refused = { code: 'E_INBOX_NOT_CONFIGURED' }

    await expect(inbox.process({ ...event, run })).rejects.toMatchObject(refused)
    await expect(
      adapter.transaction((tx) => inbox.processInTransaction(tx, { ...event, run })),
    ).rejects.toMatchObject(refused)
    await expect(inbox.purge({ processedBefore: new Date() })).rejects.toMatchObject(refused)
    expect(run).not.toHaveBeenCalled()
  })
})

describe('configuration', () => {
  test('a store of the switches, hooks and telemetry may be built from the application', async () => {
    const { driver } = memoryDriver()
    const onSettled = vi.fn<() => void>()
    const reportBacklog = vi.fn<() => void>()

    const app = await createApp({
      outbox: {
        driver,
        switches: switches.custom(async (service) => {
          expect(service.isBooted).toBeTruthy()

          return { read: async (keys) => new Map(keys.map((key) => [key, false])) }
        }),
        hooks: () => ({ onSettled }),
        telemetry: () => ({ reportBacklog, getCorrelationId: () => 'trace-1' }),
      },
    })

    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')
    const { id } = await outbox.record({ ...mail, key: 'held' })

    await outbox.record({
      kind: 'report.build',
      key: 'a',
      createdBy: 'test',
      payload: { day: '2026-01-02' },
    })

    // `mail.send` waits behind its switch.
    await expect(worker.processDue()).resolves.toBe(1)
    expect(onSettled).toHaveBeenCalledOnce()

    const held = await outbox.getTask(id)

    expect(held).toMatchObject({ state: 'QUEUED', traceId: 'trace-1' })
  })

  test('a delivery runner of the outbox has the options and the telemetry of the config', async () => {
    const { driver } = memoryDriver()
    const log = vi.fn<() => void>()

    const app = await createApp({
      outbox: {
        driver,
        options: { deliveryClaimLeaseMs: 3_600_000 },
        telemetry: () => ({ log }),
      },
    })

    const outbox = await app.container.make('outbox')
    const store = createMemoryDeliveryStore()
    let lease = 0

    await store.add({ id: 'd' })
    await outbox.createDeliveryRunner({ store }).run({
      id: 'd',
      plan: async () => {
        lease = (store.delivery('d')?.claimExpiresAt?.getTime() ?? 0) - Date.now()

        return {
          messages: [
            {
              recipient: 'ada@example.com',
              prepare: async () => {
                throw new Error('no template')
              },
            },
          ],
        }
      },
    })

    expect(lease).toBeGreaterThan(3_000_000)
    expect(log).toHaveBeenCalledOnce()
  })

  test('hooks keep their own `this`', async () => {
    const { driver } = memoryDriver()

    class Hooks {
      readonly #seen: string[] = []

      async onSettledInTx(_tx: unknown, { task }: { task: { key: string } }) {
        this.#seen.push(task.key)

        return this.#seen.length
      }

      onSettled({ txResult }: { txResult: number }) {
        this.#seen.push(`settled ${txResult}`)
      }

      get seen() {
        return this.#seen
      }
    }

    const hooks = new Hooks()
    const app = await createApp({ outbox: { driver, hooks } })
    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')

    await outbox.record({ ...mail, key: 'a' })
    await worker.processDue()

    expect(hooks.seen).toStrictEqual(['a', 'settled 1'])
  })
})

describe('events', () => {
  test('recording says what was recorded, and whether it is committed', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const emitter = await app.container.make('emitter')
    const outbox = await app.container.make('outbox')
    const recorded: EventsList['outbox:recorded'][] = []

    emitter.on('outbox:recorded', (event) => {
      recorded.push(event)
    })

    await outbox.recordStandalone({ ...mail, key: 'a' })
    await adapter.transaction(async (tx) => outbox.recordIn(tx, { ...mail, key: 'b' }))
    await outbox.recordMany([
      { ...mail, key: 'c' },
      { ...mail, key: 'd' },
    ])
    await outbox.recordMany([])
    await until(() => recorded.length === 3)

    expect(
      recorded.map((event) => [event.transactional, event.tasks.map((task) => task.key)]),
    ).toStrictEqual([
      [false, ['a']],
      [true, ['b']],
      [false, ['c', 'd']],
    ])
  })

  test('a listener that throws does not fail the record', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const emitter = await app.container.make('emitter')
    const outbox = await app.container.make('outbox')

    emitter.on('outbox:recorded', () => {
      throw new Error('listener failed')
    })

    await expect(outbox.record({ ...mail, key: 'a' })).resolves.toMatchObject({ created: true })
    expect(adapter.tasks()).toHaveLength(1)
  })

  test('settled, exhausted and cancelled follow the hooks, even one that throws', async () => {
    const { driver } = memoryDriver()

    const app = await createApp({
      outbox: {
        driver,
        tasks: failingTasks,
        hooks: {
          onSettled: () => {
            throw new Error('hook failed')
          },
        },
      },
    })

    const emitter = await app.container.make('emitter')
    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')
    const events = emitter.fake()

    // The fixture types the kinds, and this application has others.
    const { id } = await outbox.record({ kind: 'job.fail', key: 'a', createdBy: 'test' } as any)

    await worker.processDue()

    await outbox.ignore({ taskId: id, reason: 'known' })

    expect(events.find('outbox:settled')?.data.next.state).toBe('FAILED')
    expect(events.find('outbox:exhausted')?.data.task.id).toBe(id)
    expect(events.find('outbox:cancelled')?.data.reason).toBe('known')
  })

  test('reclaimed says which tasks lost their worker', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const emitter = await app.container.make('emitter')
    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')
    const events = emitter.fake(['outbox:reclaimed'])

    await outbox.record({ ...mail, key: 'a' })
    await adapter.claimTask({
      kinds: ['mail.send'],
      claimToken: 'token',
      leaseUntil: new Date(Date.now() - 1),
      workerId: 'dead',
      now: new Date(),
    })

    await expect(worker.reclaimExpired()).resolves.toBe(1)

    const event = events.find('outbox:reclaimed')

    expect(event?.data.expired[0]?.workerId).toBe('dead')
  })
})

describe('the switches of the application', () => {
  const change = { reason: 'outage', actorId: 'ada' }

  test('the ones injected hold the tasks of the worker, and are counted by the overview', async () => {
    const { driver } = memoryDriver()
    const app = await createApp({ outbox: { driver, switches: switches.memory() } })
    const { outbox, overview, worker } = await app.container.make(Operations)
    const own = await app.container.make('outbox.switches')

    await own.disable('mailer', change)
    await outbox.record({ ...mail, key: 'a' })

    await expect(worker.processDue()).resolves.toBe(0)

    const report = await overview.overview()

    expect(report.switches).toMatchObject([
      { key: 'mailer', state: 'disabled', held: 1, kinds: ['mail.send'], reason: 'outage' },
      { key: 'crm', state: 'disabled', held: 0, kinds: [] },
    ])

    await own.enable('mailer', change)

    await expect(worker.processDue()).resolves.toBe(1)
  })

  test('faking them holds the tasks of the worker too', async () => {
    const { driver } = memoryDriver()
    const app = await createApp({ outbox: { driver, switches: switches.static() } })
    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')
    const own = await app.container.make('outbox.switches')

    await outbox.record({ ...mail, key: 'a' })
    own.fake({ mailer: false })

    await expect(worker.processDue()).resolves.toBe(0)

    own.restore()

    await expect(worker.processDue()).resolves.toBe(1)
  })

  test('a change notifies the workers, runs the hook, then emits one event', async () => {
    const { adapter, driver } = memoryDriver()
    const notify = vi.spyOn(adapter, 'notify')
    const calls: string[] = []

    class Hooks {
      readonly #calls = calls

      onSwitchChanged({ key }: { key: string }) {
        this.#calls.push(`hook ${key}`)
      }
    }

    const app = await createApp({
      outbox: {
        driver,
        switches: switches.memory(),
        hooks: new Hooks(),
        options: { notifyChannel: 'channel' },
      },
    })

    const emitter = await app.container.make('emitter')
    const own = await app.container.make('outbox.switches')
    const changed: EventsList['outbox:switch:changed'][] = []

    emitter.on('outbox:switch:changed', (event) => {
      calls.push('event')
      changed.push(event)
    })

    await own.disable('mailer', change)

    expect(notify).toHaveBeenCalledExactlyOnceWith('channel', undefined, SWITCHES_NOTIFY_PAYLOAD)
    expect(calls).toStrictEqual(['hook mailer', 'event'])
    expect(changed).toMatchObject([
      { key: 'mailer', action: 'disable', status: { state: 'disabled', ...change } },
    ])
  })

  test('a hook or a listener that throws is logged, and does not undo the change', async () => {
    const { driver } = memoryDriver()
    const log = vi.fn<(entry: { message: string }) => void>()

    const app = await createApp({
      outbox: {
        driver,
        switches: switches.memory(),
        telemetry: { log },
        hooks: {
          onSwitchChanged: () => {
            throw new Error('hook failed')
          },
        },
      },
    })

    const emitter = await app.container.make('emitter')
    const own = await app.container.make('outbox.switches')
    const events = emitter.fake(['outbox:switch:changed'])

    await expect(own.disable('mailer', change)).resolves.toMatchObject({ state: 'disabled' })

    expect(events.find('outbox:switch:changed')?.data.key).toBe('mailer')
    expect(log).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'The onSwitchChanged hook failed.' }),
    )
  })

  test('without any, the outbox runs and there is none to list or change', async () => {
    const { driver } = memoryDriver()
    const app = await createApp({ outbox: { driver, tasks: failingTasks, switches: undefined } })
    const own = await app.container.make(OutboxSwitches)

    await expect(app.container.make('outbox')).resolves.toBeInstanceOf(OutboxService)
    await expect(own.list()).resolves.toStrictEqual([])
    await expect(own.get('anything')).rejects.toMatchObject({ code: 'E_SWITCH_UNKNOWN' })
    await expect(own.disable('anything', change)).rejects.toMatchObject({
      code: 'E_SWITCH_UNKNOWN',
    })

    expect(own.writable).toBeFalsy()
  })

  test.each([
    ['none', undefined, 'E_SWITCHES_NOT_CONFIGURED'],
    ['others', defineSwitches({ crm: {} }).memory(), 'E_SWITCH_UNKNOWN'],
  ])('a task that names a switch is refused with %s', async (_, given, code) => {
    const { driver } = memoryDriver()
    const app = await createApp({ outbox: { driver, switches: given } })

    await expect(app.container.make('outbox')).rejects.toMatchObject({ code })
    await expect(app.container.make('outbox.worker')).rejects.toMatchObject({ code })
  })
})

describe('a scoped outbox', () => {
  const letters = defineTasks()({ letter: { handler: async () => taskDone() } })

  test('emits the same events, runs the same hooks and injects its handlers', async () => {
    const { adapter, driver } = memoryDriver()
    const onSettled = vi.fn<() => void>()
    const app = await createApp({ outbox: { driver, hooks: { onSettled } } })
    const emitter = await app.container.make('emitter')
    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')
    const events = emitter.fake()
    const mailer = new Mailer()

    app.container.singleton(Mailer, () => mailer)

    await outbox
      .with({ registry: letters })
      .recordStandalone({ kind: 'letter', key: '1', createdBy: 'test', accountId: 'acme' })
    await worker.with({ registry: letters }).processDue()

    expect(adapter.tasks()).toMatchObject([{ kind: 'letter', accountId: 'acme', state: 'DONE' }])
    expect(events.find('outbox:recorded')?.data.tasks).toMatchObject([{ kind: 'letter' }])
    expect(events.find('outbox:settled')?.data.next.state).toBe('DONE')
    expect(onSettled).toHaveBeenCalledOnce()

    await outbox.with({}).record({ ...mail, key: 'a' })
    await worker.with({ options: { concurrency: 1 } }).processDue()

    expect(mailer.sent).toStrictEqual(['ada@example.com'])
  })

  test('is faked behind the injected class, the name and the service alike', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const outbox = await app.container.make('outbox')
    const operations = await app.container.make(Operations)
    const fake = outbox.fake()

    await operations.outbox.record({ ...mail, key: 'a' })

    expectTypeOf(fake.tasks()).items.toHaveProperty('accountId')

    expect(fake.tasks()).toMatchObject([{ kind: 'mail.send', key: 'a' }])
    expect(adapter.tasks()).toStrictEqual([])

    outbox.restore()
    await operations.outbox.record({ ...mail, key: 'b' })

    expect(adapter.tasks()).toMatchObject([{ key: 'b' }])
  })
})

describe('warmup', () => {
  test('never asks the driver, and records in memory', async () => {
    const resolver = vi.fn<() => Promise<{ adapter: OutboxAdapter; listenUrl: string }>>()
    const fromApp = vi.fn<() => any>()
    const resolve = vi.fn<() => any>()
    const delivery = vi.fn<() => any>()
    let state: string | undefined
    let received: unknown
    let listed: unknown

    const app = await createApp({
      warmup: true,
      outbox: {
        driver: drivers.custom(resolver),
        delivery,
        switches: { ...switches.database(), resolve },
        hooks: fromApp,
        telemetry: fromApp,
      },
      preload: async (service) => {
        const outbox: OutboxService<any, any, any, any, any> =
          await service.container.make('outbox')

        // A module of the application may make its runner while it loads.
        outbox.createDeliveryRunner({ definition: { table: 'letter' } })

        ;({ state } = await outbox.record({ ...mail, key: 'preloaded' }))

        const inbox = await service.container.make('outbox.inbox')

        received = await inbox.process({
          consumer: 'stripe',
          messageId: 'evt_1',
          run: () => 'handled',
        })

        const ownSwitches = await service.container.make('outbox.switches')

        listed = await ownSwitches.list()
      },
    })

    await app.warmUp()
    await app.container.make('outbox.worker')
    await app.terminate()

    expect(state).toBe('QUEUED')
    expect(received).toStrictEqual({ duplicate: false, value: 'handled' })
    expect(resolver).not.toHaveBeenCalled()
    expect(fromApp).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
    expect(listed).toMatchObject([
      { key: 'mailer', state: 'enabled', source: 'memory', kinds: ['mail.send'] },
      { key: 'crm', state: 'disabled', source: 'memory', kinds: [] },
    ])
    expect(delivery).not.toHaveBeenCalled()
  })
})

describe('shutdown', () => {
  test('never builds the outbox of an application that did not use it', async () => {
    const resolver = vi.fn<() => any>()
    const app = await createApp({ outbox: { driver: drivers.custom(resolver) } })

    await app.terminate()

    expect(resolver).not.toHaveBeenCalled()
  })

  test('leaves alone a worker that was never started', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const worker = await app.container.make('outbox.worker')
    const stop = vi.spyOn(worker, 'stop')

    vi.spyOn(adapter, 'deleteWorker')
    await app.terminate()

    expect(stop).not.toHaveBeenCalled()
    expect(adapter.deleteWorker).not.toHaveBeenCalled()
  })

  test('waits for the running tasks of a started worker', async () => {
    const { adapter, driver } = memoryDriver()
    const { promise, resolve } = Promise.withResolvers<string>()
    const app = await createApp({ outbox: { driver } })

    app.container.singleton(Mailer, () => ({ sent: [], send: async () => promise }) as Mailer)

    const outbox = await app.container.make('outbox')
    const worker = await app.container.make('outbox.worker')

    await outbox.record({ ...mail, key: 'a' })
    worker.start()
    await until(() => adapter.tasks()[0]?.state === 'RUNNING')

    const terminated = app.terminate()

    resolve('late')
    await terminated

    expect(adapter.tasks()[0]?.state).toBe('DONE')
    expect(adapter.workers()).toStrictEqual([])
  })

  test('stops the workers made from the one of the application, but for those already stopped', async () => {
    const { adapter, driver } = memoryDriver()
    const app = await createApp({ outbox: { driver } })
    const worker = await app.container.make('outbox.worker')
    const scoped = ['first', 'second'].map((workerId) => worker.with({ workerId }))
    const [first, second] = scoped.map((each) => vi.spyOn(each, 'stop'))

    for (const each of scoped) {
      each.start()
    }

    await until(() => adapter.workers().length === 2)
    await scoped[0]?.stop()
    await app.terminate()

    expect(first).toHaveBeenCalledOnce()
    expect(second).toHaveBeenCalledOnce()
    expect(adapter.workers()).toStrictEqual([])
  })
})

test('the provider only needs the container to register', () => {
  const singleton = vi.fn<(binding: unknown) => void>()
  const alias = vi.fn<(name: string, binding: unknown) => void>()

  new OutboxProvider({ container: { singleton, alias } } as any).register()

  expect(singleton.mock.calls.map(([binding]) => binding)).toStrictEqual([
    OutboxService,
    OutboxWorker,
    OutboxFence,
    OutboxOverview,
    OutboxInbox,
    OutboxSwitches,
  ])
  expect(alias.mock.calls).toStrictEqual([
    ['outbox', OutboxService],
    ['outbox.worker', OutboxWorker],
    ['outbox.fence', OutboxFence],
    ['outbox.overview', OutboxOverview],
    ['outbox.inbox', OutboxInbox],
    ['outbox.switches', OutboxSwitches],
  ])
})
