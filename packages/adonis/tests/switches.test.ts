import { randomUUID } from 'node:crypto'
import { createMemorySwitchStore, taskDone } from '@adonis-outbox/core'
import type { SwitchReadValue, SwitchStore } from '@adonis-outbox/core'
import type { ApplicationService } from '@adonisjs/core/types'
import { drizzle } from 'drizzle-orm/node-postgres'
import knex from 'knex'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { createOutboxSchema, generateDrizzleOutboxSql } from '../src/drizzle.js'
import { defineSwitches, defineTasks, drivers } from '../src/index.js'
import { createOutboxTables } from '../src/lucid.js'
import { createPool, DATABASE_URL, FakeLucid } from './database.js'
import Mailer from './fixtures/app/mailer.js'
import AppSwitchStore from './fixtures/app/switch_store.js'
import { switches } from './fixtures/app/switches.js'
import { createApp, until } from './support.js'

const mail = { kind: 'mail.send', createdBy: 'test', payload: { to: 'ada@example.com' } } as const
const change = { reason: 'outage', actorId: 'ada' }

const { signal } = new AbortController()

const read = async (store: SwitchStore<any>) => {
  const values = await store.read(['mailer', 'crm'], { signal })

  return Object.fromEntries(values)
}

describe('the providers of a catalog', () => {
  test('is the catalog `defineTasks` takes, and may be taken apart', () => {
    const { definitions, static: fixed } = defineSwitches({ mailer: { description: 'E-mails' } })

    expect(definitions).toStrictEqual({ mailer: { description: 'E-mails' } })
    expect(fixed({ mailer: false }).definitions).toBe(definitions)
    expect(
      defineTasks(switches)({ job: { switch: 'crm', handler: async () => taskDone() } }),
    ).toHaveProperty('job.switch', 'crm')
  })

  test('database() is the store of the driver', async () => {
    const app = await createApp()
    const switchStore = createMemorySwitchStore()

    expect(switches.database().resolve(app, { switchStore })).toBe(switchStore)
  })

  test('database() says what to do with a driver that has none', async () => {
    const { switches: _, ...earlier } = createOutboxSchema()

    const app = await createApp({
      outbox: {
        driver: drivers.drizzle({ db: drizzle.mock(), schema: earlier }),
        switches: switches.database(),
      },
    })

    await expect(app.container.make('outbox')).rejects.toMatchObject({
      code: 'E_SWITCHES_NOT_CONFIGURED',
      message: expect.stringContaining('`switches` table'),
    })
  })

  test('env() reads the values, and refuses a wrong one while the configuration loads', async () => {
    const app = await createApp()
    const store = await switches.env({ mailer: '0' }).resolve(app, {})

    expect(store.source).toBe('env')
    await expect(read(store)).resolves.toStrictEqual({ mailer: false, crm: 'default' })

    expect(() => switches.env({ mailer: 'off' })).toThrow('cannot be "off"')
  })

  test('env() with `requireAll` refuses a switch left out as well as one without a value', () => {
    const requireAll = { requireAll: true }

    expect(() => switches.env({ mailer: '1' }, requireAll)).toThrow('The switch crm has no value')
    expect(() => switches.env({ mailer: '1', crm: undefined }, requireAll)).toThrow('crm')
    expect(() => switches.env({ mailer: '1', crm: '0' }, requireAll)).not.toThrow()
  })

  test('static() keeps what the code says', async () => {
    const app = await createApp()
    const store = await switches.static({ crm: true }).resolve(app, {})

    expect(store).not.toHaveProperty('write')
    await expect(read(store)).resolves.toStrictEqual({ mailer: 'default', crm: true })
  })

  test('memory() starts again for each application', async () => {
    const memory = switches.memory({ mailer: false })

    const [first, second] = await Promise.all([
      createApp({ outbox: { switches: memory } }),
      createApp({ outbox: { switches: memory } }),
    ])

    const own = await first.container.make('outbox.switches')
    const other = await second.container.make('outbox.switches')

    await own.enable('mailer', change)

    await expect(own.isEnabled('mailer')).resolves.toBeTruthy()
    await expect(other.isEnabled('mailer')).resolves.toBeFalsy()
  })
})

describe('switches.custom', () => {
  /** A store written for any switch, as one over a feature flag service is. */
  class Flags implements SwitchStore {
    readonly source = 'flags'
    readonly #enabled = new Set(['crm'])

    async read(keys: readonly string[]) {
      return new Map<string, SwitchReadValue>(keys.map((key) => [key, this.#enabled.has(key)]))
    }

    async write() {
      return { enabled: true }
    }
  }

  test('builds a class it loads with the container', async () => {
    const mailer = new Mailer()
    const app = await createApp()

    app.container.singleton(Mailer, () => mailer)

    const own = await app.container.make('outbox.switches')
    const load = switches.custom(() => import('./fixtures/app/switch_store.js'), { writable: true })
    const store = await load.resolve(app, {})

    expect(store).toBeInstanceOf(AppSwitchStore)
    expect(store).toHaveProperty('mailer', mailer)
    // The configuration of the fixture has the same one.
    await expect(own.disable('mailer', change)).resolves.toMatchObject({
      state: 'disabled',
      source: 'app',
      writable: true,
    })
  })

  test('gives the application to a function that builds the store', async () => {
    const build = vi.fn<(app: ApplicationService) => Promise<Flags>>(async () => new Flags())
    const app = await createApp({ outbox: { switches: switches.custom(build) } })
    const own = await app.container.make('outbox.switches')

    expect(build).toHaveBeenCalledExactlyOnceWith(app)
    await expect(own.list()).resolves.toMatchObject([
      { key: 'mailer', state: 'disabled', source: 'flags' },
      { key: 'crm', state: 'enabled', source: 'flags' },
    ])
  })

  test.each([undefined, {}, { writable: false } as const])(
    'is read-only with %j, even when its store can write',
    async (options) => {
      const flags = new Flags()
      const write = vi.spyOn(flags, 'write')

      const app = await createApp({
        outbox: { switches: switches.custom(() => flags, options) },
      })

      const own = await app.container.make('outbox.switches')

      expect(own.writable).toBeFalsy()
      await expect(own.disable('mailer', change)).rejects.toMatchObject({
        code: 'E_SWITCH_READ_ONLY',
      })
      expect(write).not.toHaveBeenCalled()
    },
  )

  test('refuses `writable: true` for a store that cannot write', async () => {
    const provider = switches.custom(() => ({ read: async () => new Map() }) as any, {
      writable: true,
    })

    const app = await createApp({ outbox: { switches: provider } })

    await expect(app.container.make('outbox.switches')).rejects.toMatchObject({
      code: 'E_SWITCH_READ_ONLY',
    })
  })

  test.each([
    ['nothing', undefined],
    ['a module without a class', { default: {} }],
    ['a class that is no store', { default: Mailer }],
  ])('refuses %s', async (_, given) => {
    const app = await createApp({ outbox: { switches: switches.custom(() => given as any) } })

    await expect(app.container.make('outbox')).rejects.toMatchObject({ code: 'E_OUTBOX_OPTIONS' })
  })
})

/** What opens an application over tables of its own. Each call gives another process. */
const databases = {
  drizzle: async () => {
    const { pool } = await createPool()
    const schema = createOutboxSchema()
    const db = drizzle({ client: pool })

    await pool.query(generateDrizzleOutboxSql(schema))

    return { pool, driver: drivers.drizzle({ db, schema, listenUrl: DATABASE_URL }) }
  },
  lucid: async () => {
    const { name, pool } = await createPool()
    const client = knex({ client: 'pg', connection: DATABASE_URL, searchPath: [name] })

    onTestFinished(async () => client.destroy())
    await createOutboxTables(client)

    return {
      pool,
      driver: drivers.lucid({ listenUrl: DATABASE_URL }),
      database: new FakeLucid(client),
    }
  },
}

describe.each(['drizzle', 'lucid'] as const)('switches.database() on %s', (name) => {
  const setup = async () => {
    const { driver, pool, ...rest } = await databases[name]()
    const notifyChannel = `channel_${randomUUID().replaceAll('-', '')}`

    const open = async () => {
      const app = await createApp({
        outbox: {
          driver,
          switches: switches.database(),
          // Only a notification is fast enough for these tests.
          options: { notifyChannel, pollIntervalMs: 60_000, switchCacheMs: 60_000 },
        },
      })

      if ('database' in rest) {
        app.container.singleton('lucid.db' as any, () => rest.database as any)
      }

      return app
    }

    return { open, pool }
  }

  test('keeps what an operator says, for every process', async () => {
    const { open, pool } = await setup()
    const [app, other] = await Promise.all([open(), open()])
    const own = await app.container.make('outbox.switches')
    const elsewhere = await other.container.make('outbox.switches')
    const { revision } = await own.disable('mailer', change)

    await expect(elsewhere.get('mailer')).resolves.toMatchObject({
      state: 'disabled',
      source: 'database',
      writable: true,
      revision,
      ...change,
    })
    await expect(
      elsewhere.enable('mailer', { ...change, ifRevision: randomUUID() }),
    ).rejects.toMatchObject({ code: 'E_SWITCH_CONFLICT' })

    const { rows } = await pool.query('select key, enabled from outbox_switch')

    expect(rows).toStrictEqual([{ key: 'mailer', enabled: false }])
  })

  test('a change wakes a worker of another process, and its event stays in its own', async () => {
    const { open } = await setup()
    const [app, other] = await Promise.all([open(), open()])
    const own = await app.container.make('outbox.switches')
    const outbox = await other.container.make('outbox')
    const worker = await other.container.make('outbox.worker')
    const emitter = await app.container.make('emitter')
    const otherEmitter = await other.container.make('emitter')
    const events = emitter.fake(['outbox:switch:changed'])
    const otherEvents = otherEmitter.fake(['outbox:switch:changed'])

    await own.disable('mailer', change)

    const { id } = await outbox.record({ ...mail, key: 'a' })

    const state = async () => {
      const task = await outbox.getTask(id)

      return task?.state
    }

    worker.start()
    await until(() => outbox.workerOnline())
    // Long enough to listen, and to read that the switch is off.
    await new Promise((resolve) => {
      setTimeout(resolve, 300)
    })

    await expect(state()).resolves.toBe('QUEUED')

    await own.enable('mailer', change)
    await until(async () => (await state()) === 'DONE')

    expect(events.all().map(({ data }) => data)).toMatchObject([
      { key: 'mailer', action: 'disable' },
      { key: 'mailer', action: 'enable' },
    ])
    expect(otherEvents.all()).toStrictEqual([])
  })

  test('is never read without a switch, so an earlier database still works', async () => {
    const { driver, pool, ...rest } = await databases[name]()

    await pool.query('drop table outbox_switch')

    const app = await createApp({ outbox: { driver, tasks: {}, switches: undefined } })

    if ('database' in rest) {
      app.container.singleton('lucid.db' as any, () => rest.database as any)
    }

    const overview = await app.container.make('outbox.overview')
    const worker = await app.container.make('outbox.worker')

    await expect(overview.overview()).resolves.toMatchObject({ switches: [] })
    await expect(worker.processDue()).resolves.toBe(0)
  })
})
