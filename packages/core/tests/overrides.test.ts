import { describe, expect, expectTypeOf, test, vi } from 'vite-plus/test'
import {
  createMemoryAdapter,
  createStaticSwitchStore,
  defineTasks,
  OutboxService,
  OutboxSwitches,
  OutboxTransactionRequiredError,
  OutboxWorker,
  taskDone,
  taskRetry,
} from '../src/index.js'
import type { MemoryAdapter, OutboxAdapter, OutboxTask } from '../src/index.js'
import { deferred, loggingTelemetry, outbox, recordingTelemetry, until } from './support.js'

const base = { createdBy: 'test' }
const handler = async () => taskDone()

const mail = defineTasks()({ mail: { handler } })
const photos = defineTasks()({ photo: { handler } })

describe('outbox.with', () => {
  test('shares everything but what it is given', async () => {
    const { telemetry, logs } = loggingTelemetry()
    const resolved: string[] = []

    class SendMail {
      run = handler

      async abandon() {
        throw new Error('broken')
      }
    }

    const { adapter, service } = outbox(
      { mail: { handler: SendMail } },
      {
        telemetry: { ...telemetry, getCorrelationId: () => 'trace' },
        resolveHandler: (constructor) => {
          resolved.push(constructor.name)

          return new constructor()
        },
      },
    )

    const scoped = service.with({ registry: { letter: { handler: SendMail } } })
    const { id } = await scoped.record({ ...base, kind: 'letter', key: '1' })

    await scoped.cancel({ taskId: id, reason: 'x' })

    expect(scoped).toBeInstanceOf(OutboxService)
    expect(adapter.tasks()).toMatchObject([{ kind: 'letter', traceId: 'trace' }])
    expect(resolved).toStrictEqual(['SendMail'])
    expect(logs).toMatchObject([{ message: 'The abandon handler of letter failed.' }])
    // The first one still only knows its own kinds.
    await expect(service.record({ ...base, kind: 'letter' as 'mail', key: '2' })).rejects.toThrow(
      'letter',
    )
  })

  test('merges its options one by one, and keeps what is undefined', async () => {
    const other = createMemoryAdapter()

    const { adapter, service } = outbox(mail, {
      options: { notifyChannel: 'jobs', settledRetentionMs: 0 },
      telemetry: { getCorrelationId: () => 'trace' },
    })

    const scoped = service.with({
      adapter: other,
      registry: undefined,
      telemetry: undefined,
      options: { notifyChannel: 'photos', settledRetentionMs: undefined },
    })

    const { id } = await scoped.record({ ...base, kind: 'mail', key: '1' })

    expect(adapter.tasks()).toStrictEqual([])
    expect(other.tasks()).toMatchObject([{ traceId: 'trace' }])
    expect(other.notifications).toStrictEqual(['photos'])

    await scoped.cancel({ taskId: id, reason: 'x' })

    await expect(scoped.purgeSettled({ now: new Date(Date.now() + 1000) })).resolves.toMatchObject({
      purgedSettled: 1,
    })

    await service.record({ ...base, kind: 'mail', key: '1' })

    expect(adapter.notifications).toStrictEqual(['jobs'])
  })

  test('chains, and takes its types from what it is given', async () => {
    const { service } = outbox(mail)
    const extended = createMemoryAdapter<{ tenant: string }, { tenant: string }>()
    const scoped = service.with({ registry: photos }).with({ adapter: extended })

    await scoped.record({ ...base, kind: 'photo', key: '1', tenant: 'acme' })

    expectTypeOf(scoped.record).parameter(0).toHaveProperty('tenant')
    expectTypeOf<Parameters<typeof scoped.record>[0]['kind']>().toEqualTypeOf<'photo'>()

    expect(extended.tasks()).toMatchObject([{ kind: 'photo', tenant: 'acme' }])
  })
})

/** The switch of `mail`, on or off for good. */
const switches = (enabled: boolean) =>
  new OutboxSwitches({
    definitions: { mail: {} },
    store: createStaticSwitchStore({ mail: enabled }),
  })

describe('outboxWorker.with', () => {
  test('does not check again the clocks it shares', () => {
    const clocked = defineTasks()({
      daily: { handler, clock: { dailyAt: '04:00', timeZone: 'Europe/Paris' } },
    })

    const { worker } = outbox(clocked)
    const formatter = vi.spyOn(Intl, 'DateTimeFormat')
    const reading = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')

    try {
      worker.with({ workerId: 'second' })

      expect(formatter).not.toHaveBeenCalled()
      expect(reading).not.toHaveBeenCalled()
    } finally {
      formatter.mockRestore()
      reading.mockRestore()
    }
  })

  test('checks again a clock that was changed since', () => {
    const clock = { dailyAt: '04:00', timeZone: 'Europe/Paris' }
    const { worker } = outbox(defineTasks()({ daily: { handler, clock } }))

    clock.timeZone = 'Nowhere/Bad'

    expect(() => worker.with({ workerId: 'second' })).toThrow('The clock of daily is invalid')
  })

  test('shares everything but what it is given, and has a name of its own', async () => {
    const settled: string[] = []
    const { telemetry, events } = recordingTelemetry()

    const { adapter, service, worker } = outbox(mail, {
      telemetry,
      workerId: 'first',
      hooks: {
        onSettled: ({ task }) => {
          settled.push(task.kind)
        },
      },
    })

    const scoped = worker.with({ registry: photos })

    await service.record({ ...base, kind: 'mail', key: '1' })
    await service.with({ registry: photos }).record({ ...base, kind: 'photo', key: '1' })
    await scoped.processDue()

    expect(scoped).toBeInstanceOf(OutboxWorker)
    expect(scoped.workerId).not.toBe('first')
    expect(worker.with({ workerId: 'second' }).workerId).toBe('second')
    expect(settled).toStrictEqual(['photo'])
    expect(events).toMatchObject([{ operation: 'tasks.run', workerId: scoped.workerId }])
    expect(adapter.tasks().map((task) => [task.kind, task.state])).toStrictEqual([
      ['mail', 'QUEUED'],
      ['photo', 'DONE'],
    ])
  })

  test('replaces its hooks, its switches and its options', async () => {
    const settled: string[] = []

    const hookOf = (name: string) => () => {
      settled.push(name)
    }

    const { service, worker, only } = outbox(
      defineTasks<'mail'>()({
        mail: {
          switch: 'mail',
          handler: async () => taskRetry({ code: 'DOWN' }),
        },
      }),
      {
        hooks: { onSettled: hookOf('shared') },
        options: { notifyChannel: 'jobs' },
        switches: switches(false),
      },
    )

    await service.record({ ...base, kind: 'mail', key: '1' })
    await worker.processDue()

    expect(only().state).toBe('QUEUED')
    expect(only().attempts).toBe(0)

    await worker
      .with({
        hooks: { onSettled: hookOf('scoped') },
        options: { retryLadderMs: [] },
        switches: switches(true),
      })
      .processDue()

    expect(only().state).toBe('FAILED')
    expect(settled).toStrictEqual(['scoped'])
  })

  test('listens where the first does, elsewhere, or nowhere', async () => {
    const asked: string[] = []
    const { telemetry, events } = recordingTelemetry()

    const urlOf = (name: string) => () => {
      asked.push(name)

      throw new Error('no such secret')
    }

    const { worker } = outbox(mail, {
      telemetry,
      getListenUrl: urlOf('shared'),
      options: { listenRetryInitialMs: 60_000 },
    })

    const run = async (scoped: Pick<OutboxWorker, 'start' | 'stop'>, tries: number) => {
      scoped.start()
      await until(() => asked.length === tries)
      await scoped.stop()
    }

    await run(worker.with({}), 1)
    await run(worker.with({ getListenUrl: urlOf('own') }), 2)
    await run(worker.with({ getListenUrl: null }), 2)

    expect(asked).toStrictEqual(['shared', 'own'])
    expect(events.filter((event) => event.operation === 'tasks.listen')).toHaveLength(2)
  })

  test('does not start, stop or wait for the first', async () => {
    const gate = deferred()

    const { service, worker, only } = outbox(
      defineTasks()({
        mail: {
          handler: async () => {
            await gate.promise

            return taskDone()
          },
        },
      }),
    )

    const scoped = worker.with({ options: { pollIntervalMs: 5 } })

    await service.record({ ...base, kind: 'mail', key: '1' })
    scoped.start()
    await until(() => only().state === 'RUNNING')
    await worker.stop()

    expect(only().state).toBe('RUNNING')

    gate.resolve()
    await scoped.stop()

    expect(only().state).toBe('DONE')
  })
})

/** A transaction of a database that is not the memory. */
class Transaction {
  readonly name = 'application'
}

const refused = async () => {
  throw new Error('The database was used.')
}

/** The outbox of an application that records in transactions of its own database. */
const application = () => {
  const memory: OutboxAdapter<OutboxTask, any> = createMemoryAdapter()

  const adapter: OutboxAdapter<OutboxTask, Transaction> = {
    ...memory,
    transaction: refused,
    insertTasks: refused,
    isTransaction: (tx) => tx instanceof Transaction,
  }

  const config = { registry: mail, adapter }

  return { service: new OutboxService(config), worker: new OutboxWorker(config) }
}

const keysOf = (memory: MemoryAdapter) => memory.tasks().map((task) => task.key)

describe('outbox.fake', () => {
  test('keeps in memory what the application records in its own transactions', async () => {
    const { service, worker } = application()
    const tasks = service.fake()
    const tx = new Transaction()

    await service.recordIn(tx, { ...base, kind: 'mail', key: '1' })
    await service.recordMany([{ ...base, kind: 'mail', key: '2' }], { tx })
    await service.recordStandalone({ ...base, kind: 'mail', key: '3' })
    await tasks.transaction((own) =>
      service.with({ adapter: tasks }).recordIn(own, { ...base, kind: 'mail', key: '4' }),
    )

    expect(tasks.tasks().map((task) => task.key)).toStrictEqual(['1', '2', '3', '4'])

    await worker.with({ adapter: tasks }).processDue()

    expect(tasks.tasks().map((task) => task.state)).toStrictEqual(['DONE', 'DONE', 'DONE', 'DONE'])
  })

  test('still refuses what is no transaction', async () => {
    const { service } = application()

    service.fake()

    await expect(
      service.recordIn({ database: true } as never, { ...base, kind: 'mail', key: '1' }),
    ).rejects.toThrow(OutboxTransactionRequiredError)
  })

  test('answers the operator and the readers from memory', async () => {
    const { service } = application()
    const tasks = service.fake()
    const { id } = await service.record({ ...base, kind: 'mail', key: '1' })

    await service.cancel({ taskId: id, reason: 'x' })
    await service.requeue({ taskId: id, reason: 'x' })
    await service.runNow({ taskId: id, reason: 'x' })
    await service.release({ kind: 'mail', keys: ['1'] }, { tx: new Transaction() })

    await expect(service.getTask(id)).resolves.toMatchObject({ id, state: 'QUEUED' })
    await expect(service.getAttempts(id)).resolves.toHaveLength(tasks.attempts().length)
  })

  test('starts empty again at each call, until it is restored', async () => {
    const { adapter, service } = outbox(mail)
    const first = service.fake()

    await service.record({ ...base, kind: 'mail', key: '1' })

    const second = service.fake()

    await service.record({ ...base, kind: 'mail', key: '2' })
    service.restore()
    await service.record({ ...base, kind: 'mail', key: '3' })
    // Nothing is faked any more.
    service.restore()

    expect([first, second, adapter].map(keysOf)).toStrictEqual([['1'], ['2'], ['3']])
  })

  test('is the memory of the outboxes made from it meanwhile', async () => {
    const { adapter, service } = outbox(mail)
    const tasks = service.fake()

    await service.with({ registry: photos }).record({ ...base, kind: 'photo', key: '1' })
    service.restore()

    expect(adapter.tasks()).toStrictEqual([])
    expect(tasks.tasks()).toHaveLength(1)
  })
})
