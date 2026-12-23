import {
  defineSwitches,
  defineTasks,
  DeliveryRunner,
  OutboxOverview,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  taskDone,
  unchecked,
} from '@adonis-outbox/core'
import type {
  DeliveryStore,
  JsonRecord,
  OutboxTaskColumns,
  TaskState,
  WritableSwitchStore,
} from '@adonis-outbox/core'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { NodePgDatabase, NodePgTransaction } from 'drizzle-orm/node-postgres'
import type { EmptyRelations } from 'drizzle-orm'
import { index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { describe, expect, expectTypeOf, test } from 'vite-plus/test'
import {
  createDrizzleAdapter,
  createDrizzleDeliveryStore,
  createDrizzleSwitchStore,
  createOutboxSchema,
} from '../src/index.js'
import type {
  InferDrizzleTransaction,
  InferOutboxExtraColumns,
  InferOutboxExtraFilters,
  InferOutboxExtraInput,
  InferOutboxTaskRow,
  OutboxSchema,
  OutboxSchemaLike,
} from '../src/index.js'

/*
 * What is written here is checked by `bun run typecheck`. A call that must be refused sits in a
 * function nobody runs.
 */

const accounts = pgTable('account', { id: uuid().primaryKey() })
const user = pgTable('user', { id: text().primaryKey() })

const plain = createOutboxSchema()

const extended = createOutboxSchema({
  tableNames: { tasks: 'task', attempts: 'task_attempt', workers: 'task_worker' },
  enumNames: { state: 'task_state', outcome: 'task_attempt_outcome' },
  idDefault: sql`uuidv7()`,
  actorColumnName: 'actorUserId',
  extraTaskColumns: {
    accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    region: text({ enum: ['EU', 'US'] }).notNull(),
    priority: text().notNull().default('normal'),
    dueOn: timestamp({ withTimezone: true }),
  },
  extraTaskIndexes: (table) => [
    index('task_account_created_idx').on(table.accountId, table.createdAt),
    index('task_updated_id_text_idx').on(table.updatedAt, sql`(${table.id}::text)`),
  ],
  extraAttemptColumns: {
    actorUserId: text().references(() => user.id, { onDelete: 'set null' }),
  },
})

// Never connected: only its type matters.
const db = drizzle.mock()

type Db = NodePgDatabase

type Tx = NodePgTransaction<EmptyRelations>

const connect = (): Db => {
  const mock: any = db

  return mock
}

const adapter = createDrizzleAdapter({ db: connect(), schema: extended })

const catalog = defineSwitches({ mailer: {} })

const switches = new OutboxSwitches({
  ...catalog,
  store: createDrizzleSwitchStore({ db: connect(), schema: extended }),
})

const registry = defineTasks<typeof catalog, Tx, { accountId: string | null }>(catalog)({
  mail: {
    switch: 'mailer',
    payload: unchecked<{ to: string }>(),
    result: unchecked<{ id: string }>(),
    handler: {
      run: async (task) => {
        expectTypeOf(task.payload.to).toEqualTypeOf<string>()
        expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

        return taskDone({ id: task.id })
      },
      requeue: async (_task, tx) => {
        expectTypeOf(tx).toEqualTypeOf<Tx>()
      },
    },
  },
})

const service = new OutboxService({ registry, adapter, switches })

const mail = { kind: 'mail', key: '1', createdBy: 'test', payload: { to: 'a' } } as const

/** Only its types are checked. */
const neverRun = (check: () => unknown) => check

describe('a schema', () => {
  test('is accepted wherever any outbox schema is', () => {
    expectTypeOf(plain).toExtend<OutboxSchema>()
    expectTypeOf(extended).toExtend<OutboxSchema>()

    expect(plain.actorColumn).toBe('actorId')
  })

  test('may have no table for the inbox and the switches', () => {
    const { inbox: _inbox, switches: _switches, ...earlier } = plain

    expectTypeOf(earlier).toExtend<OutboxSchema>()
    expectTypeOf(earlier).toExtend<OutboxSchemaLike>()
    expectTypeOf(plain).toExtend<OutboxSchemaLike>()
    expectTypeOf(extended).toExtend<OutboxSchemaLike>()

    expect(createDrizzleAdapter({ db: connect(), schema: earlier }).schema).toBe(earlier)
  })

  test('keeps the names it was given', () => {
    expectTypeOf<(typeof plain.tasks)['_']['name']>().toEqualTypeOf<'outbox_task'>()
    expectTypeOf<(typeof plain.taskAttempts)['_']['name']>().toEqualTypeOf<'outbox_task_attempt'>()
    expectTypeOf<(typeof plain.taskWorkers)['_']['name']>().toEqualTypeOf<'outbox_worker'>()
    expectTypeOf<(typeof extended.tasks)['_']['name']>().toEqualTypeOf<'task'>()
    expectTypeOf(extended.actorColumn).toEqualTypeOf<'actorUserId'>()
    expectTypeOf<(typeof extended.taskAttempts.$inferSelect)['actorUserId']>().toEqualTypeOf<
      string | null
    >()
    expectTypeOf<(typeof plain.taskAttempts.$inferSelect)['actorId']>().toEqualTypeOf<
      string | null
    >()
  })

  test('has exactly the columns of the engine, then those of the application', () => {
    expectTypeOf<typeof plain.tasks.$inferSelect>().toEqualTypeOf<
      OutboxTaskColumns<JsonRecord, JsonRecord>
    >()

    type Row = InferOutboxTaskRow<typeof extended>

    expectTypeOf<Row>().toExtend<OutboxTaskColumns>()
    expectTypeOf<Row['accountId']>().toEqualTypeOf<string | null>()
    expectTypeOf<Row['region']>().toEqualTypeOf<'EU' | 'US'>()
    expectTypeOf<Row['dueOn']>().toEqualTypeOf<Date | null>()
    expectTypeOf<Row['state']>().toEqualTypeOf<TaskState>()
  })

  test('says what a record needs and what a release filters on', () => {
    // As a handler reads them: every one is there, and null when the table allows it.
    expectTypeOf<InferOutboxExtraColumns<typeof extended>>().toEqualTypeOf<{
      accountId: string | null
      region: 'EU' | 'US'
      priority: string
      dueOn: Date | null
    }>()
    expectTypeOf<keyof InferOutboxExtraColumns<typeof plain>>().toEqualTypeOf<never>()
    expectTypeOf<InferOutboxExtraInput<typeof extended>>().toEqualTypeOf<{
      accountId?: string | null
      region: 'EU' | 'US'
      priority?: string
      dueOn?: Date | null
    }>()
    expectTypeOf<InferOutboxExtraFilters<typeof extended>>().toEqualTypeOf<{
      accountId?: string | readonly string[] | null
      region?: 'EU' | 'US' | readonly ('EU' | 'US')[]
      priority?: string | readonly string[]
      dueOn?: Date | readonly Date[] | null
    }>()
    expectTypeOf<keyof InferOutboxExtraInput<typeof plain>>().toEqualTypeOf<never>()
    expectTypeOf<keyof InferOutboxExtraFilters<typeof plain>>().toEqualTypeOf<never>()
  })

  test('refuses a column the engine owns', () => {
    expect(
      neverRun(() => {
        createOutboxSchema({
          // @ts-expect-error the engine owns this column
          extraTaskColumns: { kind: text() },
        })
        createOutboxSchema({
          extraTaskIndexes: (table) => [
            // @ts-expect-error no such column
            index('nothing').on(table.nothing),
          ],
        })
      }),
    ).toBeTypeOf('function')
  })
})

describe('an adapter', () => {
  test('hands out the transaction of its database', () => {
    expectTypeOf<InferDrizzleTransaction<Db>>().toEqualTypeOf<Tx>()

    expect(
      neverRun(() =>
        adapter.transaction(async (tx) => {
          expectTypeOf(tx).toEqualTypeOf<Tx>()
        }),
      ),
    ).toBeTypeOf('function')
  })

  test('types an inline schema like a named one', () => {
    const inline = createDrizzleAdapter({
      db: connect(),
      schema: createOutboxSchema({
        actorColumnName: 'by',
        extraTaskColumns: { accountId: uuid() },
      }),
    })

    expectTypeOf(inline.schema.actorColumn).toEqualTypeOf<'by'>()
    expectTypeOf(inline.findTask).returns.resolves.toExtend<{ accountId: string | null } | null>()

    expect(inline.schema.actorColumn).toBe('by')
  })

  test('only merges and names columns that exist', () => {
    expect(
      neverRun(() => {
        createDrizzleAdapter({
          db: connect(),
          schema: extended,
          conflictMergeColumns: ['accountId', 'dueOn'],
          actorColumn: 'actorUserId',
        })
        createDrizzleAdapter({
          db: connect(),
          schema: extended,
          // @ts-expect-error an engine column is merged by the engine
          conflictMergeColumns: ['payload'],
        })
        createDrizzleAdapter({
          db: connect(),
          schema: plain,
          // @ts-expect-error no such column
          actorColumn: 'actorUserId',
        })
      }),
    ).toBeTypeOf('function')
  })

  test('refuses a column its tables do not have, even untyped', () => {
    expect(() =>
      createDrizzleAdapter({
        db: connect(),
        schema: plain,
        conflictMergeColumns: ['nothing'] as never[],
      }),
    ).toThrow('The outbox schema has no column nothing in `tasks`.')
    expect(() =>
      createDrizzleAdapter({ db: connect(), schema: plain, actorColumn: 'nobody' as 'actorId' }),
    ).toThrow('The outbox schema has no column nobody in `taskAttempts`.')
  })
})

describe('the services over an adapter', () => {
  test('record the columns of the application', () => {
    expect(
      neverRun(async () => {
        await service.record({ ...mail, region: 'EU', accountId: null, dueOn: new Date() })
        await connect().transaction((tx) => service.recordIn(tx, { ...mail, region: 'US' }))

        // @ts-expect-error `region` is not null and has no default
        await service.record({ ...mail })
        // @ts-expect-error not a region
        await service.record({ ...mail, region: 'FR' })
        // @ts-expect-error not the payload of this kind
        await service.record({ ...mail, region: 'EU', payload: { from: 'a' } })
      }),
    ).toBeTypeOf('function')
  })

  test('release by those columns', () => {
    expect(
      neverRun(async () => {
        await service.release({ kind: 'mail', extraFilters: { accountId: ['a'], region: 'EU' } })
        // @ts-expect-error no such column
        await service.release({ kind: 'mail', extraFilters: { nothing: 'a' } })
        // @ts-expect-error not a region
        await service.release({ kind: 'mail', extraFilters: { region: ['FR'] } })
      }),
    ).toBeTypeOf('function')
  })

  test('read those columns back', () => {
    expectTypeOf(service.getTask).returns.resolves.toExtend<{
      accountId: string | null
      region: 'EU' | 'US'
    }>()

    const worker = new OutboxWorker({
      registry,
      adapter,
      switches,
      hooks: {
        onSettledInTx: async (tx, { task }) => {
          expectTypeOf(tx).toEqualTypeOf<Tx>()
          expectTypeOf(task.region).toEqualTypeOf<'EU' | 'US'>()
          expectTypeOf(task.payload).toEqualTypeOf<{ to: string }>()
        },
      },
    })

    const overview = new OutboxOverview({ registry, adapter, switches })

    expect(
      neverRun(async () => {
        const { failures } = await overview.overview()

        expectTypeOf(failures[0]?.region).toEqualTypeOf<'EU' | 'US' | undefined>()
      }),
    ).toBeTypeOf('function')

    expect(worker.workerId).toContain('worker-')
  })
})

describe('a switch store', () => {
  test('takes the keys it is told, and a schema with its table', () => {
    const store = createDrizzleSwitchStore<'mailer'>({ db: connect(), schema: plain })

    const renamed = createOutboxSchema({ tableNames: { switches: 'flag' } })

    expectTypeOf(store).toEqualTypeOf<WritableSwitchStore<'mailer'>>()
    expectTypeOf<(typeof plain.switches)['_']['name']>().toEqualTypeOf<'outbox_switch'>()
    expectTypeOf<(typeof renamed.switches)['_']['name']>().toEqualTypeOf<'flag'>()

    expect(
      neverRun(() => {
        const { switches: _switches, ...earlier } = plain

        // @ts-expect-error there is no table to keep them in
        createDrizzleSwitchStore({ db: connect(), schema: earlier })
      }),
    ).toBeTypeOf('function')
  })
})

describe('a delivery store', () => {
  const columns = {
    id: uuid().primaryKey(),
    attemptCount: integer().notNull().default(0),
    claimToken: uuid(),
    claimedAt: timestamp({ withTimezone: true }),
    claimExpiresAt: timestamp({ withTimezone: true }),
    lastError: text(),
    sentAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  }

  const letters = pgTable('letter', {
    ...columns,
    status: text({ enum: ['planned', 'processing', 'sent', 'failed'] }).notNull(),
  })

  const statuses = {
    PLANNED: 'planned',
    PROCESSING: 'processing',
    SENT: 'sent',
    FAILED: 'failed',
  } as const

  test('hands out the transaction of its database, to the runner too', () => {
    const store = createDrizzleDeliveryStore({
      db: connect(),
      definition: { taskKind: 'mail', table: letters, statuses },
    })

    const runner = new DeliveryRunner({ store })

    expectTypeOf(store).toEqualTypeOf<DeliveryStore<Tx>>()
    expectTypeOf(runner.reset).parameter(0).toEqualTypeOf<{ id: string; tx: Tx }>()

    expect(store).toMatchObject({ hasRecipients: false, canSkip: false })
  })

  test('only takes the statuses its column knows, and a table with its columns', () => {
    expect(
      neverRun(() => {
        createDrizzleDeliveryStore({
          db: connect(),
          definition: {
            taskKind: 'mail',
            table: letters,
            // @ts-expect-error the column has no such status
            statuses: { ...statuses, SENT: 'gone' },
          },
        })
        createDrizzleDeliveryStore({
          db: connect(),
          // @ts-expect-error not a delivery table
          definition: { taskKind: 'mail', table: accounts, statuses },
        })
      }),
    ).toBeTypeOf('function')
  })
})
