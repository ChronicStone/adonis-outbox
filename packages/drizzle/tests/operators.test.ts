import {
  defineTasks,
  taskDone,
  taskFail,
  TaskLiveDuplicateError,
  TaskNotFoundError,
  TaskStandingCancelError,
  TaskStateConflictError,
} from '@adonis-outbox/core'
import { eq } from 'drizzle-orm'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { describe, expect, test } from 'vite-plus/test'
import { createOutboxSchema } from '../src/index.js'
import { deferred, HOUR_MS, until, useDatabase, useOutbox } from './support.js'
import type { TestTx } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const by = { createdBy: 'test' }

/** What the tasks of this application work on. */
const invoices = pgTable('invoice', {
  id: text().primaryKey(),
  status: text().notNull(),
  sent: integer().notNull().default(0),
})

const schema = createOutboxSchema()

const database = useDatabase({
  schema,
  setup: `create table invoice (id text primary key, status text not null, sent int not null default 0)`,
  tables: ['invoice'],
})

const { adapter, attempts, change, only, outbox, rows } = useOutbox(database, { schema })
const { db } = database

const registry = defineTasks<never, TestTx>()({
  invoice: {
    internal: true,
    handler: {
      run: async () => taskFail({ code: 'REFUSED' }),
      requeue: async (task, tx) => {
        await tx.update(invoices).set({ status: 'planned' }).where(eq(invoices.id, task.key))

        if (task.payload.broken === true) {
          throw new Error('the invoice cannot be reset')
        }
      },
    },
  },
  sync: { internal: true, clock: { every: HOUR_MS }, handler: async () => taskDone() },
})

const invoice = async () => {
  const [found] = await db.select().from(invoices)

  return found
}

const lockWaiters = async () => {
  const { rows: waiting } = await database.pool.query(
    `select 1 from pg_stat_activity
     where wait_event_type = 'Lock' and query ilike '%outbox_task%'
       and pid <> pg_backend_pid()`,
  )

  return waiting.length
}

/** A failed invoice task, and its invoice. */
const failedInvoice = async (payload: Record<string, unknown> = {}) => {
  const setup = outbox(registry)

  await db.insert(invoices).values({ id: '1', status: 'failed' })

  const { id } = await setup.service.record(
    { ...by, kind: 'invoice', key: '1', payload },
    { now: NOW },
  )

  await setup.worker.processDue({ now: NOW })

  return { ...setup, id }
}

describe('answering a caller while the task may be refused', () => {
  test('tells the caller, or leaves the refusal to them, never both', async () => {
    const { service } = outbox(registry)
    const first = await service.record({ ...by, kind: 'invoice', key: '1' })
    const told: string[] = []

    await expect(service.accept(first.id)).resolves.toBeTruthy()
    await expect(
      service.refuse({
        taskId: first.id,
        reason: 'NO_CREDIT',
        tell: async (tx) => {
          await tx.insert(invoices).values({ id: '1', status: 'refused' })

          return told.push('first')
        },
      }),
    ).resolves.toStrictEqual({ told: true, value: 1 })
    await expect(invoice()).resolves.toMatchObject({ status: 'refused' })

    const second = await service.record({ ...by, kind: 'invoice', key: '2' })

    await expect(
      service.refuse({
        taskId: second.id,
        reason: 'NO_CREDIT',
        tell: async () => told.push('second'),
      }),
    ).resolves.toStrictEqual({ told: false })
    await expect(service.accept(second.id)).resolves.toBeFalsy()
    await expect(service.getTask(second.id)).resolves.toMatchObject({
      payload: { refused: 'NO_CREDIT' },
    })
    expect(told).toStrictEqual(['first'])
  })

  test('makes an answer wait for the refusal being decided', async () => {
    const { service } = outbox(registry)
    const { id } = await service.record({ ...by, kind: 'invoice', key: '1' })

    await service.accept(id)

    const telling = deferred()
    const release = deferred()

    const refusal = service.refuse({
      taskId: id,
      reason: 'NO_CREDIT',
      tell: async () => {
        telling.resolve()
        await release.promise
      },
    })

    await telling.promise

    let answered = false

    const answer = service.accept(id).finally(() => {
      answered = true
    })

    await until(async () => (await lockWaiters()) > 0, 'the answer to wait')

    expect(answered).toBeFalsy()

    release.resolve()

    await expect(refusal).resolves.toMatchObject({ told: true })
    await expect(answer).resolves.toBeTruthy()
  })

  test('settles every race one way', async () => {
    const { service } = outbox(registry)

    const recorded = await service.recordMany(
      Array.from({ length: 30 }, (_, index) => ({
        ...by,
        kind: 'invoice' as const,
        key: `${index}`,
      })),
    )

    for (const { id } of recorded) {
      const [accepted, refusal] = await Promise.all([
        service.accept(id),
        service.refuse({ taskId: id, reason: 'NO_CREDIT', tell: async () => 'told' }),
      ])

      // The caller was told "accepted" exactly when the requester hears of the refusal.
      expect(refusal.told).toBe(accepted)
    }
  })

  test('refuses nothing once the task is over or gone', async () => {
    const { id, service } = await failedInvoice()
    const nobody = '00000000-0000-4000-8000-000000000000'
    const patch: any = { runs: 1 }

    await expect(service.accept(id)).resolves.toBeFalsy()
    await expect(service.accept(nobody)).resolves.toBeFalsy()
    await expect(
      service.refuse({ taskId: nobody, reason: 'x', tell: async () => {} }),
    ).resolves.toStrictEqual({ told: false })
    await expect(service.getTask(nobody)).rejects.toThrow(TaskNotFoundError)
    await expect(
      adapter.transaction((tx) => adapter.updateTask(tx, { taskId: nobody, patch })),
    ).rejects.toThrow(TaskNotFoundError)
  })
})

describe('requeue', () => {
  test('puts the task and what it works on back to work', async () => {
    const { id, service } = await failedInvoice()

    await expect(
      service.requeue({ taskId: id, reason: 'fixed', actorId: 'ann' }),
    ).resolves.toMatchObject({ id, state: 'QUEUED' })
    await expect(only()).resolves.toMatchObject({
      state: 'QUEUED',
      runAt: expect.any(Date),
      attempts: 0,
      consecutiveFailures: 0,
      code: null,
      settledAt: null,
      runs: 1,
    })
    await expect(invoice()).resolves.toMatchObject({ status: 'planned' })
    await expect(attempts()).resolves.toMatchObject([
      { outcome: 'FAIL', code: 'REFUSED', actorId: null },
      {
        outcome: 'REQUEUED',
        code: 'OPERATOR_REQUEUE',
        actorId: 'ann',
        reason: 'fixed',
        number: 1,
        workerId: null,
      },
    ])
  })

  test('changes nothing when what it works on cannot be reset', async () => {
    const { id, service } = await failedInvoice({ broken: true })
    const before = await only()

    await expect(service.requeue({ taskId: id, reason: 'again' })).rejects.toThrow(
      'the invoice cannot be reset',
    )
    await expect(only()).resolves.toStrictEqual(before)
    await expect(invoice()).resolves.toMatchObject({ status: 'failed' })
    await expect(attempts()).resolves.toHaveLength(1)
  })

  test('refuses a task that has a live twin, or that is not over', async () => {
    const { id, service } = await failedInvoice()
    const twin = await service.record({ ...by, kind: 'invoice', key: '1' })

    await expect(service.requeue({ taskId: id, reason: 'again' })).rejects.toThrow(
      TaskLiveDuplicateError,
    )
    await expect(service.requeue({ taskId: twin.id, reason: 'again' })).rejects.toThrow(
      TaskStateConflictError,
    )
    await expect(invoice()).resolves.toMatchObject({ status: 'failed' })
  })
})

describe('cancel, ignore and run now', () => {
  test('cancel ends a queued task, never a clock', async () => {
    const { service, worker } = outbox(registry)
    const { id } = await service.record({ ...by, kind: 'invoice', key: '1' })

    await expect(
      service.cancel({ taskId: id, reason: 'mistake', actorId: 'ann', now: NOW }),
    ).resolves.toMatchObject({ state: 'CANCELLED', settledAt: NOW, code: 'OPERATOR_CANCEL' })
    await expect(service.cancel({ taskId: id, reason: 'again' })).rejects.toThrow(
      TaskStateConflictError,
    )

    await worker.ensureStanding()

    const stored = await rows()
    const clock = stored.find((task) => task.standing)

    await expect(service.cancel({ taskId: clock?.id ?? '', reason: 'stop' })).rejects.toThrow(
      TaskStandingCancelError,
    )
    await expect(service.getTask(clock?.id ?? '')).resolves.toStrictEqual(clock)
  })

  test('ignore clears an open failure', async () => {
    const { id, overview, service } = await failedInvoice()

    await expect(overview.openFailures()).resolves.toStrictEqual([
      { id, kind: 'invoice', failures: 1 },
    ])

    await service.ignore({ taskId: id, reason: 'known', actorId: 'ann' })

    await expect(overview.openFailures()).resolves.toStrictEqual([])
    await expect(only()).resolves.toMatchObject({
      state: 'CANCELLED',
      code: 'OPERATOR_IGNORE',
      settledAt: NOW,
    })
  })

  test('run now skips the wait and spends no retry', async () => {
    const { service } = outbox(registry)
    const { id } = await service.record({ ...by, kind: 'invoice', key: '1', runAt: at(HOUR_MS) })

    await change(id, { attempts: 2, waitReason: 'QUOTA' })
    await service.runNow({ taskId: id, reason: 'urgent', now: NOW })

    await expect(only()).resolves.toMatchObject({ runAt: NOW, waitReason: null, attempts: 2 })
    await expect(attempts()).resolves.toMatchObject([
      { outcome: 'REQUEUED', code: 'OPERATOR_RUN_NOW', reason: 'urgent' },
    ])
  })
})
