import type {
  MemoryTransaction,
  OutboxAdapter,
  OutboxFence,
  OutboxInbox,
  OutboxTask,
  TaskOutcome,
} from '@adonis-outbox/core'
import { createMemoryAdapter, defineTasks, taskDone } from '@adonis-outbox/core'
import type { ContainerBindings, EventsList } from '@adonisjs/core/types'
import vine from '@vinejs/vine'
import { text } from 'drizzle-orm/pg-core'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { expect, expectTypeOf, test } from 'vite-plus/test'
import { z } from 'zod'
import { createOutboxSchema } from '../src/drizzle.js'
import type { InferDrizzleTransaction } from '../src/drizzle.js'
import { defineConfig, drivers } from '../src/index.js'
import type { LucidTransactionLike } from '../src/lucid.js'
import type {
  InferOutboxConfig,
  OutboxRecordInput,
  OutboxTaskOf,
  RegisteredExtraInput,
  RegisteredOutboxInbox,
  RegisteredOutboxService,
  RegisteredTx,
  TaskHandlerOf,
} from '../src/types.js'
import type { tasks as fixtureTasks } from './fixtures/app/tasks.js'

const tasks = defineTasks<'mailer'>()({
  'mail.send': {
    switch: 'mailer',
    payload: vine.create({ to: vine.string().email(), copies: vine.number().optional() }),
    result: z.object({ messageId: z.string() }),
    handler: async () => taskDone({ messageId: 'a' }),
  },
  'report.build': {
    internal: true,
    payload: z.object({ day: z.coerce.date() }),
    handler: async () => taskDone(),
  },
})

const db = {} as NodePgDatabase

test('a configuration holds its tasks, its transaction and its extra columns', () => {
  const config = defineConfig({ driver: drivers.memory<{ accountId: string | null }>(), tasks })

  type Types = InferOutboxConfig<typeof config>

  expectTypeOf<Types['tasks']>().toEqualTypeOf<typeof tasks>()
  expectTypeOf<Types['tx']>().toEqualTypeOf<MemoryTransaction>()
  expectTypeOf<Types['task']['accountId']>().toEqualTypeOf<string | null>()
  expectTypeOf<Types['task']['kind']>().toEqualTypeOf<string>()
  expectTypeOf<Types['extraInput']>().toEqualTypeOf<Partial<{ accountId: string | null }>>()

  expect(config.tasks).toBe(tasks)
})

test('the Drizzle driver gives the transaction of the database and the columns of the schema', () => {
  const schema = createOutboxSchema({ extraTaskColumns: { accountId: text().notNull() } })
  const config = defineConfig({ driver: drivers.drizzle({ db: async () => db, schema }), tasks })
  const direct = defineConfig({ driver: drivers.drizzle({ db, schema }), tasks })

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

  const config = defineConfig({ driver: drivers.custom(() => ({ adapter })), tasks })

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
    // @ts-expect-error -- no such kind
    lanes: { mails: { kinds: ['mail.nope'] } },
  })

  expect(Object.keys(config.lanes ?? {})).toStrictEqual(['mails'])
})

test('telemetry reads the columns of the driver without a cast', () => {
  const config = defineConfig({
    driver: drivers.memory<{ accountId: string | null }>(),
    tasks,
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
