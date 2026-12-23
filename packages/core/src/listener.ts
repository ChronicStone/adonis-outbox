import { Socket } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { SWITCHES_NOTIFY_PAYLOAD } from './constants.js'
import type { OutboxOptions } from './constants.js'
import { isObject } from './json.js'
import { noop } from './noop.js'
import { Outage } from './outage.js'
import type { OutboxTelemetry } from './telemetry.js'

/** The part of a `pg.Client` the listener uses, so the package's types never need `pg`. */
interface ListenClient {
  connect: () => Promise<object>
  query: (statement: string) => Promise<object>
  end: () => Promise<void>
  on: ((event: 'error', listener: (cause: Error) => void) => void) &
    ((event: 'end', listener: () => void) => void) &
    ((event: 'notification', listener: (message: { payload?: string }) => void) => void)
}

interface ListenClientConfig {
  connectionString: string
  application_name: string
  keepAlive: boolean
  connectionTimeoutMillis: number
}

type ListenClientConstructor = new (config: ListenClientConfig) => ListenClient

/**
 * Holds one `LISTEN` connection and says when a task was recorded or a switch changed.
 *
 * Polling stays the safety net; a notification only shortens the wait. A dropped or never-made
 * connection therefore costs latency (the poll interval), never a missed task.
 */
export class NotificationListener {
  private readonly retry = new AbortController()
  private client: ListenClient | null = null
  private listening: Promise<void> | null = null
  private stopping = false
  private readonly outage: Outage

  constructor(
    private readonly input: {
      url: () => string | Promise<string>
      options: OutboxOptions
      telemetry: Pick<OutboxTelemetry, 'log' | 'runWithEvent' | 'sanitizeError'>
      workerId: string
      /** Given `SWITCHES_NOTIFY_PAYLOAD` when the switches may have changed. */
      onNotify: (payload?: string) => void
    },
  ) {
    this.outage = new Outage({
      telemetry: input.telemetry,
      operation: 'tasks.listen',
      level: 'warn',
      fields: { workerId: input.workerId },
      recovered: 'The LISTEN connection is back.',
    })
  }

  start() {
    this.listening ??= this.listen()
  }

  async stop() {
    this.stopping = true
    this.retry.abort()

    const { client } = this

    this.client = null

    if (client) {
      await this.close(client)
    }

    await within(this.listening, this.input.options.listenCloseWaitMs)
  }

  private async listen() {
    const { listenRetryInitialMs, listenRetryMaxMs } = this.input.options
    const Client = await loadClient()

    if (!Client) {
      this.input.telemetry.log({
        level: 'warn',
        message: 'The pg package is not installed, so new tasks are only found by polling.',
      })

      return
    }

    let delay = listenRetryInitialMs

    while (!this.stopping) {
      const connected = await this.session(Client)

      if (!this.stopping) {
        delay = connected ? listenRetryInitialMs : delay
        // Aborted by stop(), so a pending retry never holds a shutting-down worker open.
        await sleep(delay, undefined, { signal: this.retry.signal }).catch(noop)
        delay = Math.min(delay * 2, listenRetryMaxMs)
      }
    }
  }

  /** Listens until the connection closes. True when it had been listening. */
  private async session(Client: ListenClientConstructor): Promise<boolean> {
    let client: ListenClient | null = null
    let connected = false

    try {
      const connectionString = await this.input.url()

      // stop() may have run while the URL resolved: it found no client, so none may start now.
      if (this.stopping) {
        return false
      }

      const current = new Client({
        connectionString,
        application_name: this.input.options.listenApplicationName,
        keepAlive: true,
        connectionTimeoutMillis: this.input.options.listenConnectTimeoutMs,
      })

      client = current
      // Kept from the start, so stop() also ends a client that is still connecting.
      this.client = current

      const closed = new Promise<Error>((resolve) => {
        current.on('error', resolve)
        current.on('end', () => resolve(new Error('The LISTEN connection closed.')))
      })

      current.on('notification', ({ payload }) => this.input.onNotify(payload))

      // pg never settles connect() once end() was called during the handshake (stop() does), so
      // the client closing is what ends the wait too.
      const connecting = current.connect()

      connecting.catch(noop)
      await Promise.race([
        connecting,
        closed.then((cause) => {
          throw cause
        }),
      ])
      await current.query(`listen ${quoteIdentifier(this.input.options.notifyChannel)}`)
      connected = true

      if (!this.stopping) {
        // A task recorded, or a switch changed, before the LISTEN was in place never notified this
        // worker.
        this.input.onNotify(SWITCHES_NOTIFY_PAYLOAD)
        await this.outage.end()

        throw await closed
      }
    } catch (error) {
      // Retried by the caller; polling keeps the worker correct meanwhile.
      if (!this.stopping) {
        await this.outage.start({
          error,
          message: 'The LISTEN connection is down, so new tasks are only found by polling.',
        })
      }
    }

    if (client) {
      if (this.client === client) {
        this.client = null
      }

      await this.close(client)
    }

    return connected
  }

  /**
   * Ends a client, even one still in its handshake. A server that never answers would hold end()
   * open, so after a short wait the socket is cut instead.
   */
  private async close(client: ListenClient) {
    client.on('error', noop)
    await within(client.end(), this.input.options.listenCloseWaitMs)

    // pg keeps the socket on a private `connection`; cutting it is the only way to stop a handshake.
    const connection = 'connection' in client ? client.connection : null
    const stream = isObject(connection) ? connection.stream : null

    if (stream instanceof Socket) {
      stream.destroy()
    }
  }
}

/** `pg` is an optional peer: without it, the worker only polls. */
const loadClient = async (): Promise<ListenClientConstructor | null> => {
  try {
    const { default: pg } = await import('pg')

    return pg.Client
  } catch {
    return null
  }
}

const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`

/** Waits for a promise to settle, but never longer than the given time. */
const within = async (promise: Promise<unknown> | null, ms: number) => {
  const giveUp = new AbortController()

  await Promise.race([
    promise?.catch(noop),
    sleep(ms, undefined, { signal: giveUp.signal }).catch(noop),
  ])
  giveUp.abort()
}
