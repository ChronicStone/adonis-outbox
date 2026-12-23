import type {
  AnyTaskRegistry,
  DeliveryRunner,
  DeliveryStore,
  MemoryTransaction,
  OutboxAdapter,
  OutboxFence,
  OutboxInbox,
  OutboxService,
  OutboxSwitchesHandle,
  OutboxTask,
  TaskOutcome,
  WritableSwitchStore,
} from '@adonis-outbox/core'
import {
  createMemoryAdapter,
  createMemorySwitchStore,
  defineTasks,
  taskDone,
} from '@adonis-outbox/core'
import type { ContainerBindings, EventsList } from '@adonisjs/core/types'
import vine from '@vinejs/vine'
import { integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { expect, expectTypeOf, test } from 'vite-plus/test'
import { z } from 'zod'
import { createOutboxSchema } from '../src/drizzle.js'
import type {
  DrizzleDeliveryDefinition,
  DrizzleDeliveryDefinitionLike,
  InferDrizzleTransaction,
} from '../src/drizzle.js'
import { defineConfig, defineSwitches, drivers } from '../src/index.js'
import type { LucidDeliveryDefinition, LucidTransactionLike } from '../src/lucid.js'
import type {
  InferOutboxConfig,
  NoDeliveryDefinition,
  OutboxRecordInput,
  OutboxTaskOf,
  RegisteredExtraInput,
  RegisteredOutboxInbox,
  RegisteredOutboxService,
  RegisteredOutboxSwitches,
  RegisteredSwitchesWritable,
  RegisteredSwitchKey,
  RegisteredTx,
  TaskHandlerOf,
} from '../src/types.js'
import type { outboxSwitches } from '../src/service.js'
import type { tasks as fixtureTasks } from './fixtures/app/tasks.js'

const switches = defineSwitches({ mailer: {} })

const tasks = defineTasks(switches)({
  'mail.send': {
    switch: 'mailer',
    payload: vine.create({ to: vine.string().email(), copies: vine.number().optional() }),
    result: z.object({ messageId: z.string() }),
    handler: async () => taskDone({ messageId: 'a' }),
  },
  'report.build': {
    switch: false,
    payload: z.object({ day: z.coerce.date() }),
    handler: async () => taskDone(),
  },
})

const db = {} as NodePgDatabase

test('a configuration holds its tasks, its transaction and its extra columns', () => {
  const config = defineConfig({
    driver: drivers.memory<{ accountId: string | null }>(),
    tasks,
    switches: switches.memory(),
  })

  type Types = InferOutboxConfig<typeof config>

  expectTypeOf<Types['tasks']>().toEqualTypeOf<typeof tasks>()
  expectTypeOf<Types['tx']>().toEqualTypeOf<MemoryTransaction>()
  expectTypeOf<Types['task']['accountId']>().toEqualTypeOf<string | null>()
  expectTypeOf<Types['task']['kind']>().toEqualTypeOf<string>()
  expectTypeOf<Types['extraInput']>().toEqualTypeOf<Partial<{ accountId: string | null }>>()

  expect(config.tasks).toBe(tasks)
})

type SwitchTypes<TConfig extends { readonly '~types'?: object }> = {
  [K in 'switchKey' | 'switchesWritable']: InferOutboxConfig<TConfig> extends Record<K, infer TType>
    ? TType
    : 'missing'
}

type SwitchesOf<TConfig extends { readonly '~types'?: object }> =
  InferOutboxConfig<TConfig> extends {
    switchKey: infer TKey extends string
    switchesWritable: infer TWritable extends boolean
  }
    ? OutboxSwitchesHandle<TKey, TWritable>
    : never

test('`switches` is only required by tasks that name one, and must define each of them', () => {
  const driver = drivers.memory()
  const plain = defineTasks()({ job: { handler: async () => taskDone() } })
  const provisioned = defineSwitches({ mailer: {}, crm: { default: 'disabled' }, billing: {} })

  const switched = defineTasks(provisioned)({
    'mail.send': { switch: 'mailer', handler: async () => taskDone() },
    'crm.sync': { switch: 'crm', handler: async () => taskDone() },
    purge: { switch: false, handler: async () => taskDone() },
  })

  const without = defineConfig({ driver, tasks: plain })
  const early = defineConfig({ driver, tasks: plain, switches: provisioned.database() })
  // `billing` has no task yet.
  const complete = defineConfig({ driver, tasks: switched, switches: provisioned.database() })

  expectTypeOf<SwitchTypes<typeof without>>().toEqualTypeOf<{
    switchKey: never
    switchesWritable: false
  }>()
  expectTypeOf<SwitchTypes<typeof early>>().toEqualTypeOf<{
    switchKey: 'billing' | 'crm' | 'mailer'
    switchesWritable: true
  }>()
  expectTypeOf<SwitchTypes<typeof complete>>().toEqualTypeOf<{
    switchKey: 'billing' | 'crm' | 'mailer'
    switchesWritable: true
  }>()

  // @ts-expect-error -- the tasks name switches
  defineConfig({ driver, tasks: switched })
  // @ts-expect-error -- the tasks name switches
  defineConfig({ driver, tasks: switched, switches: undefined })
  // @ts-expect-error -- `crm` is not defined
  defineConfig({ driver, tasks: switched, switches: defineSwitches({ mailer: {} }).database() })
  // @ts-expect-error -- says no store
  defineConfig({ driver, tasks: switched, switches: provisioned })

  // Its kinds are only known when it runs, and so are their switches.
  const unknown: AnyTaskRegistry = switched

  expect(defineConfig({ driver, tasks: unknown }).switches).toBeUndefined()
  expect(complete.switches?.definitions).toBe(provisioned.definitions)
})

test('switches can only be changed where their store can be written', () => {
  const driver = drivers.memory()
  const input = { reason: 'outage' }
  const inProduction: boolean = [true, false].length > 1
  const store: WritableSwitchStore = createMemorySwitchStore()

  const database = defineConfig({ driver, tasks, switches: switches.database() })
  const env = defineConfig({ driver, tasks, switches: switches.env({ mailer: '1' }) })
  const fixed = defineConfig({ driver, tasks, switches: switches.static({ mailer: true }) })
  const readOnly = defineConfig({ driver, tasks, switches: switches.custom(() => store) })

  const writable = defineConfig({
    driver,
    tasks,
    switches: switches.custom(async () => store, { writable: true }),
  })

  const either = defineConfig({
    driver,
    tasks,
    switches: inProduction ? switches.database() : switches.env({ mailer: '1' }),
  })

  expectTypeOf<SwitchTypes<typeof writable>>().toEqualTypeOf<SwitchTypes<typeof database>>()
  expectTypeOf<SwitchTypes<typeof either>>().toEqualTypeOf<{
    switchKey: 'mailer'
    switchesWritable: boolean
  }>()

  // @ts-expect-error -- no such switch
  switches.env({ crm: '1' })
  // @ts-expect-error -- no such switch
  switches.static({ crm: true })
  // @ts-expect-error -- no such switch
  switches.memory({ crm: true })
  // @ts-expect-error -- cannot write
  switches.custom(() => ({ read: async () => new Map() }), { writable: true })
  // @ts-expect-error -- not a store
  switches.custom(() => ({ enabledKeys: async () => new Set() }))

  // Only compiled: each mistake must be refused.
  const operate = async (given: {
    database: SwitchesOf<typeof database>
    env: SwitchesOf<typeof env>
    fixed: SwitchesOf<typeof fixed>
    readOnly: SwitchesOf<typeof readOnly>
    either: SwitchesOf<typeof either>
  }) => {
    await given.database.disable('mailer', input)
    await given.env.isEnabled('mailer')
    // @ts-expect-error -- no such switch
    await given.database.disable('crm', input)
    // @ts-expect-error -- needs a reason
    await given.database.disable('mailer', {})
    // @ts-expect-error -- read-only
    await given.env.disable('mailer', input)
    // @ts-expect-error -- read-only
    await given.fixed.enable('mailer', input)
    // @ts-expect-error -- read-only, as it was not said to be writable
    await given.readOnly.reset('mailer', input)
    // @ts-expect-error -- not known before `writable` is checked
    await given.either.disable('mailer', input)

    if (given.either.writable) {
      await given.either.disable('mailer', input)
    }
  }

  expect(operate).toBeTypeOf('function')
  expect(either.switches?.definitions).toBe(switches.definitions)
})

test('the Drizzle driver gives the transaction of the database and the columns of the schema', () => {
  const schema = createOutboxSchema({ extraTaskColumns: { accountId: text().notNull() } })

  const config = defineConfig({
    driver: drivers.drizzle({ db: async () => db, schema }),
    tasks,
    switches: switches.memory(),
  })

  const direct = defineConfig({
    driver: drivers.drizzle({ db, schema }),
    tasks,
    switches: switches.memory(),
  })

  type Types = InferOutboxConfig<typeof config>

  expectTypeOf<Types['tx']>().toEqualTypeOf<InferDrizzleTransaction<NodePgDatabase>>()
  expectTypeOf<Types['tx']>().not.toBeAny()
  expectTypeOf<Types['task']['accountId']>().toEqualTypeOf<string>()
  expectTypeOf<Types['extraInput']>().toExtend<{ accountId: string }>()
  expectTypeOf<InferOutboxConfig<typeof direct>>().toEqualTypeOf<Types>()

  // @ts-expect-error -- no such column
  drivers.drizzle({ db, schema, conflictMergeColumns: ['nope'] })

  expect(config.driver.type).toBe('provider')
})

test('the Lucid driver reads the columns given to the migration', () => {
  const extraTaskColumns = [
    { name: 'account_id', sqlType: 'uuid' },
    { name: 'priority', sqlType: 'integer', nullable: false, defaultSql: '5' },
  ] as const

  const config = defineConfig({
    driver: drivers.lucid({
      schema: { extraTaskColumns },
      conflictMergeColumns: ['priority'],
      filterColumns: { accountIds: 'accountId' },
    }),
    tasks,
    switches: switches.memory(),
  })

  type Types = InferOutboxConfig<typeof config>

  // `@adonisjs/lucid` is not installed here, so its own transaction type is unknown.
  expectTypeOf<Types['tx']>().toEqualTypeOf<LucidTransactionLike>()
  expectTypeOf<Types['task']['accountId']>().toEqualTypeOf<string | null>()
  expectTypeOf<Types['task']['priority']>().toEqualTypeOf<number>()
  expectTypeOf<Types['extraInput']>().toExtend<{ accountId?: string | null; priority?: number }>()
  expectTypeOf<Types['extraFilters']['accountIds']>().toEqualTypeOf<
    string | readonly string[] | null | undefined
  >()

  // @ts-expect-error -- no such column
  drivers.lucid({ schema: { extraTaskColumns }, conflictMergeColumns: ['nope'] })
  // @ts-expect-error -- no such column
  drivers.lucid({ schema: { extraTaskColumns }, filterColumns: { accountIds: 'nope' } })

  expect(config.driver.type).toBe('provider')
})

test('a custom driver keeps the types of its adapter', () => {
  interface Tx {
    commit: () => void
  }

  const adapter: OutboxAdapter<
    OutboxTask & { site: string },
    Tx,
    { site: string },
    { sites?: string[] }
  > = createMemoryAdapter() as any

  const config = defineConfig({
    driver: drivers.custom(() => ({ adapter })),
    tasks,
    switches: switches.memory(),
  })

  type Types = InferOutboxConfig<typeof config>

  expectTypeOf<Types['tx']>().toEqualTypeOf<Tx>()
  expectTypeOf<Types['task']['site']>().toEqualTypeOf<string>()
  expectTypeOf<Types['extraInput']>().toEqualTypeOf<{ site: string }>()
  expectTypeOf<Types['extraFilters']>().toEqualTypeOf<{ sites?: string[] }>()

  expect(config.driver.type).toBe('provider')
})

test('hooks and lanes only know the kinds of the tasks', () => {
  const config = defineConfig({
    driver: drivers.memory<{ accountId: string | null }>(),
    tasks,
    switches: switches.memory(),
    hooks: {
      onSettledInTx: async (tx, { task }) => {
        expectTypeOf(tx).toEqualTypeOf<MemoryTransaction>()
        expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

        return task.kind === 'mail.send' ? task.payload.to : null
      },
      onSettled: ({ txResult, task }) => {
        expectTypeOf(txResult).toEqualTypeOf<string | null>()
        expectTypeOf(task.kind).toEqualTypeOf<'mail.send' | 'report.build'>()
      },
    },
    lanes: {
      mails: {
        kinds: ['mail.send'],
        concurrency: 2,
        deferWhenOnline: [{ lane: 'reports', kinds: ['report.build'] }],
      },
    },
  })

  defineConfig({
    driver: drivers.memory(),
    tasks,
    switches: switches.memory(),
    // @ts-expect-error -- no such kind
    lanes: { mails: { kinds: ['mail.nope'] } },
  })

  expect(Object.keys(config.lanes ?? {})).toStrictEqual(['mails'])
})

test('telemetry reads the columns of the driver without a cast', () => {
  const config = defineConfig({
    driver: drivers.memory<{ accountId: string | null }>(),
    tasks,
    switches: switches.memory(),
    telemetry: {
      runInSpan: async ({ task }, run) => {
        expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

        return await run()
      },
    },
  })

  const built = defineConfig({
    driver: drivers.memory<{ accountId: string | null }>(),
    tasks,
    switches: switches.memory(),
    telemetry: async () => ({
      runInSpan: async ({ task }, run) => {
        expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

        return await run()
      },
    }),
  })

  expect(config.telemetry).toBeTypeOf('object')
  expect(built.telemetry).toBeTypeOf('function')
})

/** The outbox a configuration gives. */
type OutboxOf<TConfig extends { readonly '~types'?: object }> =
  InferOutboxConfig<TConfig> extends {
    tx: infer TTx
    delivery: infer TDelivery
  }
    ? OutboxService<
        typeof tasks,
        OutboxTask,
        TTx,
        Record<never, never>,
        Record<never, never>,
        TDelivery
      >
    : never

test('a delivery runner takes the definition of the driver, and its transaction', () => {
  const letters = pgTable('letter', {
    id: text().primaryKey(),
    status: text({ enum: ['waiting', 'sending', 'gone', 'failed'] }).notNull(),
    attemptCount: integer().notNull(),
    claimToken: text(),
    claimedAt: timestamp(),
    claimExpiresAt: timestamp(),
    lastError: text(),
    sentAt: timestamp(),
    updatedAt: timestamp().notNull(),
  })

  const statuses = {
    PLANNED: 'waiting',
    PROCESSING: 'sending',
    SENT: 'gone',
    FAILED: 'failed',
  } as const

  const drizzleConfig = defineConfig({
    driver: drivers.drizzle({ db, schema: createOutboxSchema() }),
    tasks,
    switches: switches.memory(),
    delivery: {
      mayHaveLeft: (cause) => cause instanceof TypeError,
      onMessageSent: ({ definition, name }) => {
        expectTypeOf(definition).toEqualTypeOf<DrizzleDeliveryDefinitionLike | undefined>()
        expectTypeOf(name).toEqualTypeOf<string>()
      },
    },
  })

  const lucidConfig = defineConfig({ driver: drivers.lucid(), tasks, switches: switches.memory() })

  const memoryConfig = defineConfig({
    driver: drivers.memory(),
    tasks,
    switches: switches.memory(),
  })

  const adapter = createMemoryAdapter()

  const customConfig = defineConfig({
    driver: drivers.custom(() => ({
      adapter,
      createDeliveryStore: (_: { site: string }): DeliveryStore<MemoryTransaction> => ({}) as any,
    })),
    tasks,
    switches: switches.memory(),
  })

  const bareConfig = defineConfig({
    driver: drivers.custom(() => ({ adapter })),
    tasks,
    switches: switches.memory(),
  })

  expectTypeOf<
    InferOutboxConfig<typeof drizzleConfig>['delivery']
  >().toEqualTypeOf<DrizzleDeliveryDefinitionLike>()
  expectTypeOf<
    InferOutboxConfig<typeof lucidConfig>['delivery']
  >().toEqualTypeOf<LucidDeliveryDefinition>()
  expectTypeOf<InferOutboxConfig<typeof customConfig>['delivery']>().toEqualTypeOf<{
    site: string
  }>()
  // Neither has a place to keep a delivery.
  expectTypeOf<
    InferOutboxConfig<typeof memoryConfig>['delivery']
  >().toEqualTypeOf<NoDeliveryDefinition>()
  expectTypeOf<
    InferOutboxConfig<typeof bareConfig>['delivery']
  >().toEqualTypeOf<NoDeliveryDefinition>()

  // Only compiled: each mistake must be refused.
  const made = (
    drizzleOutbox: OutboxOf<typeof drizzleConfig>,
    lucidOutbox: OutboxOf<typeof lucidConfig>,
    memoryOutbox: OutboxOf<typeof memoryConfig>,
  ) => {
    const definition = {
      taskKind: 'mail.send',
      table: letters,
      statuses,
    } satisfies DrizzleDeliveryDefinition<typeof letters>

    const runner = drizzleOutbox.createDeliveryRunner({
      definition,
      name: 'letter',
      sequentialMessages: true,
    })

    expectTypeOf(runner).toEqualTypeOf<
      DeliveryRunner<InferDrizzleTransaction<NodePgDatabase>, unknown>
    >()

    drizzleOutbox.createDeliveryRunner<{ id: string }>({
      definition,
      onMessageSent: async ({ receipt }) => {
        expectTypeOf(receipt).toEqualTypeOf<{ id: string }>()
      },
    })
    // A definition that says its type is taken too.
    drizzleOutbox.createDeliveryRunner({
      // SAFETY: only compiled.
      definition: definition as DrizzleDeliveryDefinition,
    })
    // @ts-expect-error -- a delivery table has more columns
    drizzleOutbox.createDeliveryRunner({ definition: { ...definition, table: { id: letters.id } } })
    // @ts-expect-error -- no name for a delivery that was sent
    drizzleOutbox.createDeliveryRunner({ definition: { ...definition, statuses: { FAILED: 'a' } } })

    lucidOutbox.createDeliveryRunner({
      definition: { deliveries: { table: 'letter' }, recipients: { table: 'reader' } },
    })
    // @ts-expect-error -- the definition of another driver
    lucidOutbox.createDeliveryRunner({ definition })
    // @ts-expect-error -- this driver keeps no delivery
    memoryOutbox.createDeliveryRunner({ definition })
  }

  expect(made).toBeTypeOf('function')
})

// Only compiled: each mistake must be refused.
const received = async (inbox: ContainerBindings['outbox.inbox'], tx: MemoryTransaction) => {
  const message = { consumer: 'stripe', messageId: 'evt_1' }
  const result = await inbox.processInTransaction(tx, { ...message, run: async () => 1 })

  expectTypeOf(result).toEqualTypeOf<{ duplicate: false; value: number } | { duplicate: true }>()

  // @ts-expect-error -- not a transaction of this driver
  await inbox.processInTransaction('tx', { ...message, run: () => 1 })
  // @ts-expect-error -- a message needs its id
  await inbox.process({ consumer: 'stripe', run: () => 1 })
}

test('the registered configuration types the services, the handlers and the events', () => {
  type Service = ContainerBindings['outbox']

  expectTypeOf<Service>().toEqualTypeOf<RegisteredOutboxService>()
  expectTypeOf<ContainerBindings['outbox.fence']>().toEqualTypeOf<OutboxFence>()
  expectTypeOf<ContainerBindings['outbox.inbox']>().toEqualTypeOf<RegisteredOutboxInbox>()
  expectTypeOf<RegisteredOutboxInbox>().toEqualTypeOf<OutboxInbox<MemoryTransaction>>()
  expectTypeOf<ContainerBindings['outbox.switches']>().toEqualTypeOf<RegisteredOutboxSwitches>()
  expectTypeOf<typeof outboxSwitches>().toEqualTypeOf<
    OutboxSwitchesHandle<'crm' | 'mailer', true>
  >()
  expectTypeOf<RegisteredSwitchKey>().toEqualTypeOf<'crm' | 'mailer'>()
  expectTypeOf<RegisteredSwitchesWritable>().toEqualTypeOf<true>()
  expectTypeOf<EventsList['outbox:switch:changed']['key']>().toEqualTypeOf<'crm' | 'mailer'>()
  expectTypeOf<RegisteredTx>().toEqualTypeOf<MemoryTransaction>()
  expectTypeOf<RegisteredExtraInput>().toEqualTypeOf<Partial<{ accountId: string | null }>>()

  // VineJS: what the handler gets is what the validator outputs.
  expectTypeOf<OutboxTaskOf<'mail.send'>['payload']['to']>().toEqualTypeOf<string>()
  expectTypeOf<OutboxTaskOf<'mail.send'>['payload']['copies']>().toEqualTypeOf<number | undefined>()
  expectTypeOf<OutboxTaskOf<'mail.send'>['accountId']>().toEqualTypeOf<string | null>()
  // Zod
  expectTypeOf<OutboxTaskOf<'report.build'>['payload']>().toEqualTypeOf<{ day: Date }>()

  expectTypeOf<Parameters<TaskHandlerOf<'report.build'>['run']>[0]>().toEqualTypeOf<
    OutboxTaskOf<'report.build'>
  >()
  expectTypeOf<EventsList['outbox:settled']['task']['kind']>().toEqualTypeOf<
    keyof typeof fixtureTasks & string
  >()
  expectTypeOf<EventsList['outbox:recorded']['transactional']>().toEqualTypeOf<boolean>()

  // What a function of the application takes to record one kind, or any of them.
  expectTypeOf<OutboxRecordInput<'mail.send'>['payload']>().toEqualTypeOf<{
    to: string
    copies?: string | number | null | undefined
  }>()
  expectTypeOf<OutboxRecordInput<'mail.send'>['accountId']>().toEqualTypeOf<
    string | null | undefined
  >()
  expectTypeOf<OutboxRecordInput['kind']>().toEqualTypeOf<'mail.send' | 'report.build'>()
  expectTypeOf<OutboxRecordInput<'mail.send'>>().toExtend<Parameters<Service['record']>[0]>()

  // Only compiled: each mistake must be refused.
  const mistakes = async (outbox: Service, tx: MemoryTransaction) => {
    const base = { key: 'a', createdBy: 'test' }

    await outbox.record(
      { ...base, kind: 'mail.send', payload: { to: 'a' }, accountId: 'b' },
      { tx },
    )
    // @ts-expect-error -- no such kind
    await outbox.record({ ...base, kind: 'mail.nope' })
    // @ts-expect-error -- wrong payload
    await outbox.record({ ...base, kind: 'mail.send', payload: { to: 1 } })
    // @ts-expect-error -- no such column
    await outbox.record({ ...base, kind: 'mail.send', payload: { to: 'a' }, site: 'b' })
    // @ts-expect-error -- not a transaction of this driver
    await outbox.record({ ...base, kind: 'mail.send', payload: { to: 'a' } }, { tx: 'tx' })
  }

  class Wrong {
    async run(_task: { payload: { to: number } }): Promise<TaskOutcome> {
      return taskDone()
    }
  }

  // @ts-expect-error -- its payload is not the one of the kind
  const handler: TaskHandlerOf<'mail.send'> = new Wrong()

  expect(handler).toBeInstanceOf(Wrong)
  expect(mistakes).toBeTypeOf('function')
  expect(received).toBeTypeOf('function')
})
