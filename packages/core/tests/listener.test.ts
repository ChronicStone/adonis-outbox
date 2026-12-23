import { describe, expect, test } from 'vite-plus/test'
import { createMemoryAdapter, taskDone } from '../src/index.js'
import { notification, postgres, server } from './postgres_server.js'
import { loggingTelemetry, outbox, recordingTelemetry, until } from './support.js'

const registry = { mail: { handler: async () => taskDone() } } as const

describe('the LISTEN connection', () => {
  test('wakes the worker long before its next poll', async () => {
    const statements: string[] = []
    const database = await server(postgres(statements))

    const setup = outbox(registry, {
      listenUrl: database.url,
      options: { pollIntervalMs: 60_000, notifyChannel: 'Mine"d' },
    })

    try {
      setup.worker.start()
      await until(() => statements.length > 0, 'the LISTEN statement')

      expect(statements).toStrictEqual(['listen "Mine""d"'])

      await setup.service.record({ kind: 'mail', key: '1', createdBy: 'test' })
      database.sockets[0]?.write(notification('Mine"d'))
      await until(() => setup.only().state === 'DONE', 'the task to run')
    } finally {
      await setup.worker.stop()
      await database.close()
    }
  })

  test.each([
    { options: {}, name: 'adonis-outbox-listen' },
    { options: { listenApplicationName: 'billing-worker' }, name: 'billing-worker' },
  ])('tells Postgres its name, $name', async ({ options, name }) => {
    const statements: string[] = []
    const logins: string[][] = []
    const database = await server(postgres(statements, logins))
    const { worker } = outbox(registry, { listenUrl: database.url, options })

    try {
      worker.start()
      await until(() => statements.length > 0, 'the LISTEN statement')

      const [login = []] = logins

      expect(login[login.indexOf('application_name') + 1]).toBe(name)
    } finally {
      await worker.stop()
      await database.close()
    }
  })

  test('is opened again after it drops', async () => {
    const statements: string[] = []
    const database = await server(postgres(statements))
    const urls: string[] = []

    const { worker } = outbox(registry, {
      getListenUrl: async () => {
        urls.push(database.url)

        return database.url
      },
      options: { listenRetryInitialMs: 5 },
    })

    try {
      worker.start()
      await until(() => statements.length === 1, 'the first LISTEN')
      database.sockets[0]?.destroy()
      await until(() => statements.length === 2, 'the second LISTEN')

      expect(urls).toHaveLength(2)
    } finally {
      await worker.stop()
      await database.close()
    }
  })

  test('tells that it is down once, however many retries it takes, then that it is back', async () => {
    const events = recordingTelemetry()
    const logs = loggingTelemetry()
    const database = await server(postgres([]))

    const listen = ({ telemetry }: Pick<typeof logs, 'telemetry'>) => {
      let tries = 0

      const { worker } = outbox(registry, {
        telemetry,
        getListenUrl: () => {
          tries += 1

          if (tries < 4) {
            throw new Error('no such secret')
          }

          return database.url
        },
        options: { listenRetryInitialMs: 2 },
      })

      worker.start()

      return worker
    }

    const workers = [listen(events), listen(logs)]
    const listens = () => events.events.filter((event) => event.operation === 'tasks.listen')

    try {
      await until(() => listens().length === 2, 'the end of the outage')
      await until(() => logs.logs.length === 2, 'the log of its end')

      expect(listens()).toMatchObject([
        { outcome: 'failed', error: 'no such secret' },
        { outcome: 'recovered' },
      ])
      expect(events.logs).toStrictEqual([])
      expect(logs.logs).toMatchObject([
        { level: 'warn', error: { message: 'no such secret' } },
        { level: 'info', message: 'The LISTEN connection is back.' },
      ])
    } finally {
      await Promise.all(workers.map((worker) => worker.stop()))
      await database.close()
    }
  })

  test('does not hold stop() when its handshake never completes', async () => {
    const database = await server()

    const { worker } = outbox(registry, {
      listenUrl: database.url,
      options: { listenCloseWaitMs: 50 },
    })

    try {
      worker.start()
      await until(() => database.sockets.length === 1, 'the connection')

      const stopping = Date.now()

      await worker.stop()

      expect(Date.now() - stopping).toBeLessThan(500)

      await until(() => database.sockets[0]?.destroyed === true, 'the socket to be cut')

      expect(database.sockets).toHaveLength(1)
    } finally {
      await database.close()
    }
  })

  test('times out and tries again when nobody answers', async () => {
    const database = await server()

    const { worker } = outbox(registry, {
      listenUrl: database.url,
      options: { listenConnectTimeoutMs: 20, listenRetryInitialMs: 5, listenCloseWaitMs: 20 },
    })

    try {
      worker.start()
      await until(() => database.sockets.length >= 3, 'two retries')

      expect(database.sockets.length).toBeGreaterThanOrEqual(3)
    } finally {
      await worker.stop()
      await database.close()
    }
  })

  test('never holds the tasks back when its URL cannot be found', async () => {
    const setup = outbox(registry, {
      adapter: createMemoryAdapter(),
      getListenUrl: () => {
        throw new Error('no such secret')
      },
      options: { pollIntervalMs: 5, listenRetryInitialMs: 5 },
    })

    try {
      await setup.service.record({ kind: 'mail', key: '1', createdBy: 'test' })
      setup.worker.start()
      await until(() => setup.only().state === 'DONE')

      expect(setup.only().state).toBe('DONE')
    } finally {
      await setup.worker.stop()
    }
  })
})
