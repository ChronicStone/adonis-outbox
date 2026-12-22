import { randomUUID } from 'node:crypto'
import { OutboxOverview, OutboxService, OutboxWorker, TASK_STATES } from '@adonis-outbox/core'
import type { AnyTaskRegistry, OutboxOptions, OutboxWorkerConfig } from '@adonis-outbox/core'
import { getTableName, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach } from 'vite-plus/test'
import { createDrizzleAdapter, generateDrizzleOutboxSql } from '../src/index.js'
import type {
  DrizzleAdapterOptions,
  InferDrizzleTransaction,
  InferOutboxExtraFilters,
  InferOutboxExtraInput,
  InferOutboxTaskRow,
  OutboxSchema,
} from '../src/index.js'

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://outbox:outbox@localhost:5452/outbox_test'

export type TestDb = NodePgDatabase

export type TestTx = InferDrizzleTransaction<TestDb>

export interface TestDatabase {
  db: TestDb
  pool: Pool
  /** `LISTEN` channels are shared by the whole database, whatever the schema. */
  channel: string
}

/**
 * A Postgres schema of its own for one test file, created before its tests and dropped after them.
 * `setup` runs first, for the tables the outbox columns reference. `create` replaces the statements
 * that create the outbox tables.
 */
export const useDatabase = (input: {
  schema: OutboxSchema
  setup?: string
  create?: string
  tables?: readonly string[]
}): TestDatabase => {
  const name = `drizzle_test_${randomUUID().replaceAll('-', '')}`

  const pool = new Pool({
    connectionString: DATABASE_URL,
    max: 12,
    options: `-c search_path=${name}`,
  })

  const { taskAttempts, tasks, taskWorkers } = input.schema

  const tables = [
    ...[tasks, taskAttempts, taskWorkers].map((table) => getTableName(table)),
    ...(input.tables ?? []),
  ].map((table) => `"${table}"`)

  beforeAll(async () => {
    await pool.query(`create schema ${name}`)

    if (input.setup) {
      await pool.query(input.setup)
    }

    await pool.query(input.create ?? generateDrizzleOutboxSql(input.schema))
  })

  beforeEach(async () => {
    await pool.query(`truncate ${tables.join(', ')} cascade`)
  })

  afterAll(async () => {
    await pool.query(`drop schema ${name} cascade`)
    await pool.end()
  })

  return { db: drizzle({ client: pool }), pool, channel: name }
}

type Overrides<TRegistry extends AnyTaskRegistry, TSchema extends OutboxSchema> = Omit<
  Partial<
    OutboxWorkerConfig<
      TRegistry,
      InferOutboxTaskRow<TSchema>,
      TestTx,
      InferOutboxExtraInput<TSchema>,
      InferOutboxExtraFilters<TSchema>
    >
  >,
  'adapter' | 'registry'
>

/** Makes the services of a registry over the test database. The workers they start stop by themselves. */
export const useOutbox = <TSchema extends OutboxSchema>(
  database: TestDatabase,
  options: Omit<DrizzleAdapterOptions<TestDb, TSchema>, 'db'>,
) => {
  const { channel, db } = database
  const adapter = createDrizzleAdapter({ ...options, db })
  const { taskAttempts, tasks } = options.schema
  const running: { stop: () => Promise<void> }[] = []

  afterEach(async () => {
    await Promise.all(running.splice(0).map((worker) => worker.stop()))
  })

  const rows = async (): Promise<InferOutboxTaskRow<TSchema>[]> => {
    const found = await db.select({ id: tasks.id }).from(tasks).orderBy(tasks.createdAt, tasks.id)
    const tasksFound = await adapter.findTasks(found.map(({ id }) => id))
    const byId = new Map(tasksFound.map((task) => [task.id, task]))

    return found.flatMap(({ id }) => byId.get(id) ?? [])
  }

  const only = async () => {
    const [task, ...others] = await rows()

    if (!task || others.length > 0) {
      throw new Error(`Expected one task, found ${others.length + (task ? 1 : 0)}.`)
    }

    return task
  }

  const outbox = <TRegistry extends AnyTaskRegistry>(
    registry: TRegistry,
    overrides: Overrides<TRegistry, TSchema> = {},
  ) => {
    const channelOptions: Partial<OutboxOptions> = { notifyChannel: channel, ...overrides.options }
    const config = { ...overrides, options: channelOptions, registry, adapter }

    const createWorker = (more: Overrides<TRegistry, TSchema> = {}) => {
      const worker = new OutboxWorker({
        ...config,
        ...more,
        options: { ...channelOptions, ...more.options },
      })

      running.push(worker)

      return worker
    }

    return {
      service: new OutboxService(config),
      overview: new OutboxOverview(config),
      worker: createWorker(),
      createWorker,
    }
  }

  return {
    adapter,
    outbox,
    /** Every task, oldest first. */
    rows,
    /** The one task there is. */
    only,
    /** What was filed for a task, oldest first. */
    attempts: async (taskId?: string) => {
      const task = taskId === undefined ? await only() : { id: taskId }
      const latest = await adapter.findAttempts({ taskId: task.id, limit: 100 })

      return latest.toReversed()
    },
    countTasks: () => db.$count(tasks),
    countAttempts: () => db.$count(taskAttempts),
    /** Sets any column of a task, as time or another process would. */
    change: async (taskId: string, values: Partial<OutboxSchema['tasks']['$inferSelect']>) => {
      const table: OutboxSchema['tasks'] = tasks

      await db
        .update(table)
        .set(values)
        .where(sql`${table.id} = ${taskId}`)
    },
    /** Hands a running task to another worker, as a reclaim followed by a claim does. */
    steal: async (taskId: string) => {
      const table: OutboxSchema['tasks'] = tasks

      await db
        .update(table)
        .set({ state: TASK_STATES.RUNNING, claimToken: randomUUID(), workerId: 'thief' })
        .where(sql`${table.id} = ${taskId}`)
    },
  }
}

export const deferred = <T = void>() => Promise.withResolvers<T>()

export const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })

/** Waits until the condition holds, or fails after five seconds. */
export const until = async (
  condition: () => boolean | Promise<boolean>,
  what = 'the condition',
) => {
  const deadline = Date.now() + 5000

  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}.`)
    }

    await pause(5)
  }
}
