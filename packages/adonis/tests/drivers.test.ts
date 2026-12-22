import { randomUUID } from 'node:crypto'
import type { MemoryTransaction, OutboxTask } from '@adonis-outbox/core'
import { configProvider } from '@adonisjs/core'
import { drizzle } from 'drizzle-orm/node-postgres'
import knex from 'knex'
import type { Knex } from 'knex'
import { Pool } from 'pg'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { createOutboxSchema, generateDrizzleOutboxSql } from '../src/drizzle.js'
import { createMemoryAdapter, drivers } from '../src/index.js'
import { createOutboxTables } from '../src/lucid.js'
import type { OutboxDriver } from '../src/types.js'
import { createApp } from './support.js'

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://outbox:outbox@localhost:5452/outbox_test'

const mail = { kind: 'mail.send', createdBy: 'test', payload: { to: 'ada@example.com' } } as const

const event = { consumer: 'stripe', messageId: 'evt_1' }

/** A Postgres schema of its own, dropped with the test. */
const createPool = async () => {
  const name = `adonis_test_${randomUUID().replaceAll('-', '')}`
  const pool = new Pool({ connectionString: DATABASE_URL, options: `-c search_path=${name}` })

  await pool.query(`create schema ${name}`)
  onTestFinished(async () => {
    await pool.query(`drop schema ${name} cascade`)
    await pool.end()
  })

  return { name, pool }
}

/** Answers like the `Database` service of `@adonisjs/lucid`, over one Knex client. */
class FakeLucid {
  readonly connections: (string | undefined)[] = []

  constructor(private readonly client: Knex) {}

  connection(name?: string) {
    this.connections.push(name)

    const { client } = this

    return {
      getWriteClient: () => client,
      transaction: async <T>(run: (tx: { knexClient: Knex.Transaction }) => Promise<T>) =>
        client.transaction(async (trx) => run(Object.assign(trx, { knexClient: trx }))),
    }
  }
}

describe('drivers.drizzle', () => {
  test('keeps the tasks in the database the application gives', async () => {
    const { pool } = await createPool()
    const schema = createOutboxSchema()
    const db = drizzle({ client: pool })
    const getDb = vi.fn<() => Promise<typeof db>>(async () => db)

    await pool.query(generateDrizzleOutboxSql(schema))

    const app = await createApp({ outbox: { driver: drivers.drizzle({ db: getDb, schema }) } })

    expect(getDb).not.toHaveBeenCalled()

    const outbox = await app.container.make('outbox')
    const { id } = await outbox.record({ ...mail, key: 'a' })

    await expect(
      db.transaction(async (tx) => {
        await outbox.record({ ...mail, key: 'b' }, { tx: tx as any })

        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')

    const rows = await db.select().from(schema.tasks)

    expect(rows.map((row) => row.id)).toStrictEqual([id])
    expect(getDb).toHaveBeenCalledExactlyOnceWith(app)
  })

  test('keeps the inbox in the same database, and in the same transaction', async () => {
    const { pool } = await createPool()
    const schema = createOutboxSchema()
    const db = drizzle({ client: pool })

    await pool.query(generateDrizzleOutboxSql(schema))

    const app = await createApp({ outbox: { driver: drivers.drizzle({ db, schema }) } })
    const outbox = await app.container.make('outbox')
    const inbox = await app.container.make('outbox.inbox')

    const receive = () =>
      db.transaction(async (tx) =>
        inbox.processInTransaction(tx as any, {
          ...event,
          run: () => outbox.recordIn(tx as any, { ...mail, key: 'a' }),
        }),
      )

    await expect(receive()).resolves.toMatchObject({ duplicate: false })
    await expect(receive()).resolves.toStrictEqual({ duplicate: true })
    await expect(db.select().from(schema.inbox)).resolves.toMatchObject([event])
    await expect(db.$count(schema.tasks)).resolves.toBe(1)
  })

  test('works on tables without an inbox, whether or not the schema has one', async () => {
    const { pool } = await createPool()
    const schema = createOutboxSchema()
    const { inbox: _inbox, ...earlier } = schema
    const db = drizzle({ client: pool })

    await pool.query(generateDrizzleOutboxSql(earlier))

    const appOf = async (given: typeof earlier) => {
      const app = await createApp({
        outbox: { driver: drivers.drizzle({ db, schema: given }) },
      })

      const outbox = await app.container.make('outbox')
      const worker = await app.container.make('outbox.worker')

      await outbox.record({ ...mail, key: randomUUID() })

      await expect(worker.processDue()).resolves.toBe(1)

      await outbox.purgeSettled({ now: new Date(Date.now() + 365 * 86_400_000) })

      return await app.container.make('outbox.inbox')
    }

    const absent = await appOf(earlier)
    const unmigrated = await appOf(schema)

    await expect(absent.process({ ...event, run: () => 1 })).rejects.toMatchObject({
      code: 'E_INBOX_NOT_CONFIGURED',
    })
    await expect(unmigrated.process({ ...event, run: () => 1 })).rejects.toMatchObject({
      cause: { code: '42P01' },
    })
  })

  test('takes the instance itself, and passes the listen URL on', async () => {
    const { pool } = await createPool()

    const driver = drivers.drizzle({
      db: drizzle({ client: pool }),
      schema: createOutboxSchema(),
      listenUrl: DATABASE_URL,
    })

    const app = await createApp()
    const resolved = await configProvider.resolve(app, driver)

    expect(resolved).toMatchObject({ listenUrl: DATABASE_URL })
  })
})

describe('drivers.lucid', () => {
  test('keeps the tasks in the connection it names', async () => {
    const { name, pool } = await createPool()
    const client = knex({ client: 'pg', connection: DATABASE_URL, searchPath: [name] })
    const database = new FakeLucid(client)

    onTestFinished(async () => client.destroy())
    await createOutboxTables(client)

    const app = await createApp({ outbox: { driver: drivers.lucid({ connectionName: 'jobs' }) } })

    app.container.singleton('lucid.db' as any, () => database as any)

    const outbox = await app.container.make('outbox')
    const { id } = await outbox.record({ ...mail, key: 'a' })

    await expect(
      database.connection('jobs').transaction(async (tx) => {
        await outbox.record({ ...mail, key: 'b' }, { tx: tx as any })

        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')

    const { rows } = await pool.query('select * from outbox_task')

    expect(rows.map((row) => row.id)).toStrictEqual([id])

    const inbox = await app.container.make('outbox.inbox')

    const receive = () =>
      database
        .connection('jobs')
        .transaction(async (tx) =>
          inbox.processInTransaction(tx as any, { ...event, run: () => 1 }),
        )

    await expect(receive()).resolves.toStrictEqual({ duplicate: false, value: 1 })
    await expect(receive()).resolves.toStrictEqual({ duplicate: true })

    const { rows: messages } = await pool.query('select * from outbox_inbox')

    expect(messages).toMatchObject([{ consumer: 'stripe', message_id: 'evt_1' }])
    expect(new Set(database.connections)).toStrictEqual(new Set(['jobs']))
  })
})

describe('drivers.memory', () => {
  test('rolls a message back with the tasks of its transaction', async () => {
    const resolved = await configProvider.resolve(await createApp(), drivers.memory())
    const memory = resolved as OutboxDriver<OutboxTask, MemoryTransaction>
    const app = await createApp({ outbox: { driver: drivers.custom(() => memory) } })
    const outbox = await app.container.make('outbox')
    const inbox = await app.container.make('outbox.inbox')

    const receive = (fail: boolean) =>
      memory.adapter.transaction((tx) =>
        inbox.processInTransaction(tx, {
          ...event,
          run: async () => {
            await outbox.recordIn(tx, { ...mail, key: 'a' })

            if (fail) {
              throw new Error('no such customer')
            }
          },
        }),
      )

    await expect(receive(true)).rejects.toThrow('no such customer')
    await expect(memory.adapter.countByKind({ now: new Date() })).resolves.toStrictEqual([])
    await expect(receive(false)).resolves.toMatchObject({ duplicate: false })
    await expect(receive(false)).resolves.toStrictEqual({ duplicate: true })
  })
})

describe('drivers.custom', () => {
  test('gives the application to the resolver, synchronous or not', async () => {
    const app = await createApp()
    const adapter = createMemoryAdapter()

    const getDriver = vi.fn<(app: object) => { adapter: typeof adapter; listenUrl: string }>(
      () => ({
        adapter,
        listenUrl: 'postgres://db',
      }),
    )

    await expect(configProvider.resolve(app, drivers.custom(getDriver))).resolves.toStrictEqual({
      adapter,
      listenUrl: 'postgres://db',
    })
    expect(getDriver).toHaveBeenCalledExactlyOnceWith(app)
  })
})
