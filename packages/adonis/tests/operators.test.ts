import { defineTasks, taskDone, taskFail, taskWait } from '@adonis-outbox/core'
import type { OutboxService } from '@adonis-outbox/core'
import { drizzle } from 'drizzle-orm/node-postgres'
import { text } from 'drizzle-orm/pg-core'
import knex from 'knex'
import { describe, expect, onTestFinished, test } from 'vite-plus/test'
import { createOutboxSchema, generateDrizzleOutboxSql } from '../src/drizzle.js'
import { drivers } from '../src/index.js'
import { createOutboxTables } from '../src/lucid.js'
import { createPool, DATABASE_URL, FakeLucid } from './database.js'
import Operations from './fixtures/app/operations.js'
import { createApp } from './support.js'

const tasks = defineTasks()({ invoice: { internal: true, handler: async () => taskDone() } })

type AnyOutbox = OutboxService<any, any, any, any, any>

/** An application whose tasks have an `accountId`, and what opens a transaction of its database. */
const applications = {
  drizzle: async () => {
    const { pool } = await createPool()

    const schema = createOutboxSchema({
      extraTaskColumns: { accountId: text('account_id').notNull() },
    })

    const db = drizzle({ client: pool })

    await pool.query(generateDrizzleOutboxSql(schema))

    const app = await createApp({ outbox: { tasks, driver: drivers.drizzle({ db, schema }) } })

    return { app, transaction: (run: (tx: any) => Promise<any>) => db.transaction(run) }
  },
  lucid: async () => {
    const { name } = await createPool()
    const client = knex({ client: 'pg', connection: DATABASE_URL, searchPath: [name] })
    const database = new FakeLucid(client)

    const schema = {
      extraTaskColumns: [{ name: 'account_id', sqlType: 'text', nullable: false }],
    } as const

    onTestFinished(async () => client.destroy())
    await createOutboxTables(client, schema)

    const app = await createApp({ outbox: { tasks, driver: drivers.lucid({ schema }) } })

    app.container.singleton('lucid.db' as any, () => database as any)

    return {
      app,
      transaction: (run: (tx: any) => Promise<any>) => database.connection().transaction(run),
    }
  },
}

const invoice = (key: string, accountId: string) => ({
  kind: 'invoice',
  key,
  accountId,
  createdBy: 'test',
  subject: { type: 'account', id: accountId },
})

describe.each(['drizzle', 'lucid'] as const)('an outbox that is injected, on %s', (driver) => {
  /** The outbox as a class of the application gets it from the container. */
  const setup = async () => {
    const { app, transaction } = await applications[driver]()
    const operations = await app.container.make(Operations)
    const outbox: AnyOutbox = operations.outbox

    return { outbox, transaction, worker: operations.worker }
  }

  test('records the columns of the application, in its transaction or not', async () => {
    const { outbox, transaction } = await setup()

    const { id } = await transaction((tx) => outbox.recordIn(tx, invoice('1', 'acme')))
    const many = await outbox.recordMany([invoice('2', 'acme'), invoice('3', 'other')])
    const alone = await outbox.recordStandalone(invoice('4', 'other'))
    const ids = [id, ...many.map((task) => task.id), alone.id]

    const rows = await Promise.all(ids.map((taskId) => outbox.getTask(taskId)))

    expect(rows.map((task) => [task?.key, task?.accountId, task?.serialKey])).toStrictEqual([
      ['1', 'acme', null],
      ['2', 'acme', null],
      ['3', 'other', null],
      ['4', 'other', null],
    ])
  })

  test('releases by the columns of the application, in its transaction or not', async () => {
    const { outbox, transaction, worker } = await setup()
    const until = new Date(Date.now() + 3_600_000)

    const waiting = {
      invoice: { internal: true, handler: async () => taskWait({ reason: 'APPROVAL', until }) },
    } as const

    await outbox.recordMany([invoice('1', 'acme'), invoice('2', 'acme'), invoice('3', 'other')])
    await worker.with({ registry: waiting }).processDue()

    await expect(
      outbox.release({ kind: 'invoice', extraFilters: { accountId: 'acme' } }),
    ).resolves.toBe(2)
    await expect(
      transaction((tx) =>
        outbox.release(
          { kind: 'invoice', keys: ['3'], extraFilters: { accountId: ['other', 'none'] } },
          { tx },
        ),
      ),
    ).resolves.toBe(1)
    await expect(
      outbox.release({ kind: 'invoice', extraFilters: { accountId: 'none' } }),
    ).resolves.toBe(0)
  })

  test('takes every action of an operator, and tells what became of the task', async () => {
    const { outbox, worker } = await setup()
    const { id } = await outbox.record(invoice('1', 'acme'))

    const state = async () => {
      const task = await outbox.getTask(id)

      return task?.state
    }

    await outbox.cancel({ taskId: id, reason: 'wrong amount', actorId: 'ada' })

    await expect(state()).resolves.toBe('CANCELLED')

    await outbox.requeue({ taskId: id, reason: 'fixed', actorId: 'ada' })

    await expect(state()).resolves.toBe('QUEUED')

    await outbox.runNow({ taskId: id, reason: 'urgent', actorId: 'ada' })

    await expect(worker.processDue()).resolves.toBe(1)
    await expect(outbox.getTask(id)).resolves.toMatchObject({ state: 'DONE', accountId: 'acme' })

    const attempts = await outbox.getAttempts(id)

    expect(attempts.length).toBeGreaterThan(0)
  })

  test('ignores a task that failed', async () => {
    const { outbox, worker } = await setup()

    const failing = {
      invoice: { internal: true, handler: async () => taskFail({ code: 'REFUSED' }) },
    } as const

    const { id } = await outbox.record(invoice('1', 'acme'))

    await worker.with({ registry: failing }).processDue()

    await expect(outbox.getTask(id)).resolves.toMatchObject({ state: 'FAILED' })

    await outbox.ignore({ taskId: id, reason: 'known' })

    await expect(outbox.getTask(id)).resolves.toMatchObject({ state: 'CANCELLED' })
  })

  test('is faked in the transactions of the application, then restored', async () => {
    const { outbox, transaction, worker } = await setup()
    const fake = outbox.fake()

    await transaction(async (tx) => {
      await outbox.recordIn(tx, invoice('1', 'acme'))
      await outbox.recordMany([invoice('2', 'other')], { tx })
    })

    expect(fake.tasks()).toMatchObject([
      { key: '1', accountId: 'acme', state: 'QUEUED' },
      { key: '2', accountId: 'other', state: 'QUEUED' },
    ])
    await expect(worker.processDue()).resolves.toBe(0)
    await expect(worker.with({ adapter: fake }).processDue()).resolves.toBe(2)

    outbox.restore()

    const { id } = await outbox.record(invoice('3', 'acme'))

    expect(fake.tasks()).toHaveLength(2)
    await expect(worker.processDue()).resolves.toBe(1)
    await expect(outbox.getTask(id)).resolves.toMatchObject({ state: 'DONE' })
  })
})
