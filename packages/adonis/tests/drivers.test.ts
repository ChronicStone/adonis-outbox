import { randomUUID } from 'node:crypto'
import type {
  DeliveryMessageSentEvent,
  MemoryTransaction,
  OutboxService,
  OutboxTask,
} from '@adonis-outbox/core'
import { configProvider } from '@adonisjs/core'
import { drizzle } from 'drizzle-orm/node-postgres'
import { integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import knex from 'knex'
import { describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { createOutboxSchema, generateDrizzleOutboxSql } from '../src/drizzle.js'
import { createMemoryAdapter, createMemoryDeliveryStore, drivers } from '../src/index.js'
import { createOutboxTables } from '../src/lucid.js'
import type { OutboxDriver } from '../src/types.js'
import { createPool, DATABASE_URL, FakeLucid } from './database.js'
import { createApp } from './support.js'

const mail = { kind: 'mail.send', createdBy: 'test', payload: { to: 'ada@example.com' } } as const

const event = { consumer: 'stripe', messageId: 'evt_1' }

/** One message in one row, with the names of its own statuses. */
const letters = pgTable('letter', {
  id: text().primaryKey(),
  status: text({ enum: ['waiting', 'sending', 'gone', 'failed'] })
    .notNull()
    .default('waiting'),
  attemptCount: integer('attempt_count').notNull().default(0),
  claimToken: text('claim_token'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
  lastError: text('last_error'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

const LETTER_TABLE = `create table letter (
  id text primary key, status text not null default 'waiting', attempt_count int not null default 0,
  claim_token text, claimed_at timestamptz, claim_expires_at timestamptz, last_error text,
  sent_at timestamptz, updated_at timestamptz not null default now()
)`

const LETTER_STATUSES = {
  PLANNED: 'waiting',
  PROCESSING: 'sending',
  SENT: 'gone',
  FAILED: 'failed',
} as const

const letterPlan = (recipient: string) => async () => ({
  messages: [{ recipient, prepare: async () => ({ send: async () => ({ id: 'receipt' }) }) }],
})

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

    expect(resolved).toMatchObject({ listenUrl: DATABASE_URL, switchStore: { source: 'database' } })
  })

  test('keeps the deliveries of a definition in the same database', async () => {
    const { pool } = await createPool()
    const schema = createOutboxSchema()
    const db = drizzle({ client: pool })
    const onMessageSent = vi.fn<(event: DeliveryMessageSentEvent) => void>()
    const mayHaveLeft = vi.fn<(cause: unknown) => boolean>(() => false)

    await pool.query(LETTER_TABLE)
    await db.insert(letters).values([{ id: 'sent' }, { id: 'refused' }])

    const app = await createApp({
      outbox: {
        driver: drivers.drizzle({ db: async () => db, schema }),
        delivery: async () => ({ mayHaveLeft, onMessageSent }),
      },
    })

    const outbox: OutboxService<any, any, any, any, any> = await app.container.make('outbox')

    const definition = {
      taskKind: 'mail.send',
      table: letters,
      statuses: LETTER_STATUSES,
      subjectType: 'letter',
    }

    const runner = outbox.createDeliveryRunner({ definition, name: 'letter' })

    await expect(runner.run({ id: 'sent', plan: letterPlan('ada') })).resolves.toMatchObject({
      sent: 1,
    })
    expect(onMessageSent).toHaveBeenCalledExactlyOnceWith({
      name: 'letter',
      deliveryId: 'sent',
      recipientId: null,
      recipient: 'ada',
      receipt: { id: 'receipt' },
      definition,
    })

    const refusal = new Error('refused')

    const statuses = async () => {
      const rows = await db.select().from(letters).orderBy(letters.id)

      return rows.map((row) => row.status)
    }

    await runner.run({
      id: 'refused',
      plan: async () => ({
        messages: [
          {
            recipient: 'bob',
            prepare: async () => ({
              send: async () => {
                throw refusal
              },
            }),
          },
        ],
      }),
    })

    expect(mayHaveLeft).toHaveBeenCalledExactlyOnceWith(refusal)
    await expect(statuses()).resolves.toStrictEqual(['failed', 'gone'])

    // A requeue resets the delivery with its task, in one transaction.
    await expect(
      db.transaction(async (tx) => {
        await runner.reset({ id: 'refused', tx })

        throw new Error('rolled back')
      }),
    ).rejects.toThrow('rolled back')
    await expect(statuses()).resolves.toStrictEqual(['failed', 'gone'])

    await db.transaction((tx) => runner.reset({ id: 'refused', tx }))

    await expect(statuses()).resolves.toStrictEqual(['waiting', 'gone'])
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

  test.each([
    ['of the outbox', { schema: { columnNaming: 'snake_case' } }, {}],
    [
      'of the definition',
      { schema: { columnNaming: 'camelCase' } },
      { columnNaming: 'snake_case' },
    ],
  ] as const)(
    'keeps the deliveries of a definition there too, by the column names %s',
    async (_, options, naming) => {
      const { name, pool } = await createPool()
      const client = knex({ client: 'pg', connection: DATABASE_URL, searchPath: [name] })
      const database = new FakeLucid(client)

      onTestFinished(async () => client.destroy())
      await pool.query(LETTER_TABLE)
      await pool.query(`insert into letter (id) values ('sent')`)

      const app = await createApp({
        outbox: { driver: drivers.lucid({ ...options, connectionName: 'jobs' }) },
      })

      app.container.singleton('lucid.db' as any, () => database as any)

      const outbox: OutboxService<any, any, any, any, any> = await app.container.make('outbox')

      const runner = outbox.createDeliveryRunner({
        definition: {
          ...naming,
          deliveries: { table: 'letter', statuses: { ...LETTER_STATUSES, SKIPPED: null } },
        },
      })

      await expect(runner.run({ id: 'sent', plan: letterPlan('ada') })).resolves.toMatchObject({
        sent: 1,
      })

      const { rows } = await pool.query('select id, status, attempt_count from letter')

      expect(rows).toStrictEqual([{ id: 'sent', status: 'gone', attempt_count: 1 }])
      expect(new Set(database.connections)).toStrictEqual(new Set(['jobs']))
    },
  )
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
  test('keeps the `this` of a driver that builds its own delivery stores', async () => {
    class Driver {
      readonly adapter = createMemoryAdapter()
      readonly tables: string[] = []

      createDeliveryStore({ table }: { table: string }) {
        this.tables.push(table)

        return createMemoryDeliveryStore({ database: this.adapter.database })
      }
    }

    const driver = new Driver()
    const app = await createApp({ outbox: { driver: drivers.custom(() => driver) } })
    const outbox: OutboxService<any, any, any, any, any> = await app.container.make('outbox')

    outbox.createDeliveryRunner({ definition: { table: 'letter' } })

    expect(driver.tables).toStrictEqual(['letter'])
  })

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
