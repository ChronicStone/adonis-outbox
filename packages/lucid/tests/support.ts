import { randomUUID } from 'node:crypto'
import { OutboxFence, OutboxOverview, OutboxService, OutboxWorker } from '@adonis-outbox/core'
import type { AnyTaskRegistry, OutboxWorkerConfig } from '@adonis-outbox/core'
import knex from 'knex'
import type { Knex } from 'knex'
import { createLucidAdapter, createOutboxTables } from '../src/index.js'
import type { ColumnNaming, LucidClient } from '../src/index.js'

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://outbox:outbox@localhost:5452/outbox_test'

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

/** A Postgres schema of its own, so no other test file or package ever sees these tables. */
export const testDatabase = () => {
  const schemaName = `lucid_test_${randomUUID().replaceAll('-', '')}`
  const db = knex({ client: 'pg', connection: DATABASE_URL, pool: { min: 0, max: 10 } })

  return {
    db,
    schemaName,
    open: async () => {
      await db.raw('create schema ??', [schemaName])
    },
    close: async () => {
      await db.raw('drop schema if exists ?? cascade', [schemaName])
      await db.destroy()
    },
  }
}

/** Has the methods of Lucid's `TransactionClient` the package may touch, and none of Knex's. */
export class FakeTransactionClient {
  readonly isTransaction = true
  readonly knexClient: Knex.Transaction

  constructor(knexClient: Knex.Transaction) {
    this.knexClient = knexClient
  }

  getWriteClient() {
    return this.knexClient
  }

  async transaction<T>(run: (tx: FakeTransactionClient) => Promise<T>): Promise<T> {
    return this.knexClient.transaction((trx) => run(new FakeTransactionClient(trx)))
  }
}

/** Lucid's `QueryClient`: it owns a write and a read client, and opens transactions. */
export class FakeQueryClient {
  readonly isTransaction = false

  constructor(private readonly client: Knex) {}

  getReadClient(): Knex {
    throw new Error('The outbox must never use the read replica.')
  }

  getWriteClient() {
    return this.client
  }

  async transaction<T>(run: (tx: FakeTransactionClient) => Promise<T>): Promise<T> {
    return this.client.transaction((trx) => run(new FakeTransactionClient(trx)))
  }
}

/** Lucid's `Database` service: it has no client of its own, only connections. */
export class FakeLucidDatabase {
  readonly connected: string[] = []

  constructor(private readonly client: Knex) {}

  connection(name = 'primary') {
    this.connected.push(name)

    return new FakeQueryClient(this.client)
  }

  async transaction<T>(run: (tx: FakeTransactionClient) => Promise<T>): Promise<T> {
    return this.connection().transaction(run)
  }
}

export const EXTRA_COLUMNS = [
  { name: 'accountId', sqlType: 'text' },
  { name: 'notifyUserId', sqlType: 'text' },
  { name: 'priority', sqlType: 'integer', nullable: false, defaultSql: '5' },
  { name: 'labels', sqlType: 'jsonb' },
  { name: 'visibleAt', sqlType: 'timestamptz' },
] as const

export interface Variant {
  name: string
  columnNaming: ColumnNaming
  client: (db: Knex) => LucidClient
}

export const VARIANTS: Variant[] = [
  { name: 'Knex, snake_case', columnNaming: 'snake_case', client: (db) => db },
  {
    name: 'Lucid, camelCase',
    columnNaming: 'camelCase',
    client: (db) => new FakeLucidDatabase(db),
  },
]

/** The outbox of one variant in its own schema, empty before each test. */
export const testOutbox = (variant: Variant) => {
  const database = testDatabase()
  const { db, schemaName } = database

  const options = {
    schemaName,
    columnNaming: variant.columnNaming,
    extraTaskColumns: EXTRA_COLUMNS,
  } as const

  const adapter = createLucidAdapter({
    ...options,
    db: variant.client(db),
    conflictMergeColumns: ['notifyUserId', 'priority'],
    filterColumns: { accountIds: 'accountId' },
  })

  type Config<TRegistry extends AnyTaskRegistry> = Partial<
    Omit<OutboxWorkerConfig<TRegistry, any, any, any, any>, 'adapter' | 'registry'>
  >

  const rows = async (table: string): Promise<any[]> => {
    const { rows: found } = await db.raw('select * from ??.??', [schemaName, table])

    return found
  }

  return {
    ...database,
    adapter,
    options,
    open: async () => {
      await database.open()
      await createOutboxTables(variant.client(db), options)
    },
    clear: async () => {
      await db.raw('truncate ??.??, ??.?? cascade', [
        schemaName,
        'outbox_task',
        schemaName,
        'outbox_worker',
      ])
    },
    /** The raw rows, as the table holds them. */
    taskRows: () => rows('outbox_task'),
    taskKeys: async () => {
      const found = await rows('outbox_task')

      return found.map((row): string => row.key).toSorted()
    },
    allDone: async () => {
      const found = await rows('outbox_task')

      return found.every((row) => row.state === 'DONE')
    },
    isDone: async (taskId: string) => {
      const task = await adapter.findTask(taskId)

      return task?.state === 'DONE'
    },
    attemptRows: () => rows('outbox_task_attempt'),
    workerRows: () => rows('outbox_worker'),
    services: <TRegistry extends AnyTaskRegistry>(
      registry: TRegistry,
      overrides: Config<TRegistry> = {},
    ) => {
      const config = {
        ...overrides,
        // The database is shared with other packages, and a channel is not in a schema.
        options: { notifyChannel: schemaName, ...overrides.options },
        registry,
        adapter,
      }

      return {
        service: new OutboxService(config),
        worker: new OutboxWorker(config),
        overview: new OutboxOverview(config),
        fence: new OutboxFence(config),
        newWorker: (more: Config<TRegistry> = {}) => new OutboxWorker({ ...config, ...more }),
      }
    },
  }
}

/** The value, or a clear failure when a query found nothing. */
export const defined = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.')
  }

  return value
}

/** Waits until the condition holds, or fails after five seconds. */
export const until = async (condition: () => boolean | Promise<boolean>, what: string) => {
  const deadline = Date.now() + 5000

  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}.`)
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 10)
    })
  }
}
