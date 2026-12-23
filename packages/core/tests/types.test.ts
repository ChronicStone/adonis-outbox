import vine from '@vinejs/vine'
import { describe, expect, expectTypeOf, test } from 'vite-plus/test'
import { z } from 'zod'
import {
  createMemoryAdapter,
  createMemorySwitchStore,
  createStaticSwitchStore,
  defineHooks,
  defineSwitches,
  defineTask,
  defineTasks,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  taskAgain,
  taskDone,
  taskFail,
  taskRetry,
  taskSkip,
  taskWait,
  unchecked,
} from '../src/index.js'
import type {
  AnyOutboxTaskFor,
  AnyTaskRegistry,
  InferPayloadInput,
  InferPayloadOutput,
  InferResultInput,
  InferResultOutput,
  JsonRecord,
  MemoryTransaction,
  OutboxAdapter,
  OutboxSwitchesHandle,
  OutboxTask,
  OutboxTaskFor,
  OutboxTelemetry,
  RecordedTask,
  SwitchKey,
  TaskHandler,
  TaskHandlerFor,
  TaskRecordInputFor,
  TaskRunContext,
  TaskSwitch,
} from '../src/index.js'

interface Extra {
  accountId: string | null
}

class SendMail {
  async run(task: OutboxTask<{ to: string; copies: number }>) {
    return taskDone({ messageId: `${task.payload.to}:${task.payload.copies}` })
  }
}

const registry = defineTasks<'mailer' | 'billing', MemoryTransaction, Extra>()({
  'mail.send': {
    switch: 'mailer',
    payload: z.object({ to: z.string(), copies: z.coerce.number<string | number>().default(1) }),
    result: z.object({ messageId: z.string().transform((id) => ({ id })) }),
    handler: async () => ({ default: SendMail }),
  },
  'invoice.sync': {
    switch: 'billing',
    payload: vine.create({ since: vine.string(), force: vine.boolean().optional() }),
    clock: { dailyAt: '04:00', timeZone: 'Europe/Paris' },
    handler: async (task, context) => {
      expectTypeOf(task.payload.since).toBeString()
      expectTypeOf(task.payload.force).toEqualTypeOf<boolean | undefined>()
      expectTypeOf(task.accountId).toEqualTypeOf<string | null>()
      expectTypeOf(context).toEqualTypeOf<TaskRunContext>()

      return taskDone({ anything: task.payload.since })
    },
  },
  'cache.warm': {
    switch: false,
    payload: unchecked<{ depth: number } | undefined>(),
    handler: {
      async run(task) {
        expectTypeOf(task.payload).toEqualTypeOf<{ depth: number } | undefined>()

        return taskSkip('COLD')
      },
      async requeue(task, tx) {
        expectTypeOf(task.payload).toEqualTypeOf<{ depth: number } | undefined>()
        expectTypeOf(tx).toEqualTypeOf<MemoryTransaction>()
      },
    },
  },
  'tasks.purge': { switch: false, handler: async () => taskDone() },
})

type Registry = typeof registry

const switches = new OutboxSwitches({
  definitions: { mailer: {}, billing: {} },
  store: createStaticSwitchStore(),
})

type Record = TaskRecordInputFor<Registry, { accountId?: string }>

const base = { key: '1', createdBy: 'test' }

test('the registry is an ordinary registry', () => {
  expectTypeOf(registry).toExtend<AnyTaskRegistry>()

  expect(Object.keys(registry)).toStrictEqual([
    'mail.send',
    'invoice.sync',
    'cache.warm',
    'tasks.purge',
  ])
})

const narrow = (task: AnyOutboxTaskFor<Registry, Extra>) => {
  if (task.kind === 'mail.send') {
    expectTypeOf(task.payload.copies).toBeNumber()
  }

  return task.kind
}

describe('inference', () => {
  test('tells what goes into a schema from what comes out', () => {
    type Mail = Registry['mail.send']

    expectTypeOf<InferPayloadInput<Mail>>().toEqualTypeOf<{
      to: string
      copies?: string | number | undefined
    }>()
    expectTypeOf<InferPayloadOutput<Mail>>().toEqualTypeOf<{ to: string; copies: number }>()
    expectTypeOf<InferResultInput<Mail>>().toEqualTypeOf<{ messageId: string }>()
    expectTypeOf<InferResultOutput<Mail>>().toEqualTypeOf<{ messageId: { id: string } }>()

    expect(registry['mail.send'].payload).toBeDefined()
  })

  test('falls back to a record of unknown values without a schema', () => {
    type Purge = Registry['tasks.purge']

    expectTypeOf<InferPayloadInput<Purge>>().toEqualTypeOf<{ [key: string]: unknown }>()
    expectTypeOf<InferPayloadOutput<Purge>>().toEqualTypeOf<{ [key: string]: unknown }>()
    expectTypeOf<InferResultInput<Purge>>().toEqualTypeOf<{ [key: string]: unknown }>()

    expect(registry['tasks.purge'].payload).toBeUndefined()
  })

  test('types a task of one kind, and narrows any task by its kind', () => {
    type Mail = OutboxTaskFor<Registry, 'mail.send', Extra>

    expectTypeOf<Mail['kind']>().toEqualTypeOf<'mail.send'>()
    expectTypeOf<Mail['payload']>().toEqualTypeOf<{ to: string; copies: number }>()
    expectTypeOf<Mail['result']>().toEqualTypeOf<{ messageId: { id: string } } | null>()
    expectTypeOf<Mail['accountId']>().toEqualTypeOf<string | null>()

    expect(narrow).toBeTypeOf('function')
  })
})

const finish = async () => taskDone()

describe('definitions', () => {
  test('need a known switch, or to say that they have none', () => {
    const define = defineTasks<'mailer'>()

    expect([
      define({ a: { switch: 'mailer', handler: finish } }),
      define({ a: { switch: false, handler: finish } }),
      // @ts-expect-error neither a switch nor `false`
      define({ a: { handler: finish } }),
      // @ts-expect-error not a switch of the application
      define({ a: { switch: 'mialer', handler: finish } }),
      // @ts-expect-error declared on its own without a switch
      define({ a: defineTask({ handler: finish }) }),
      // @ts-expect-error declared on its own with another switch
      define({ a: defineTask({ switch: 'mialer', handler: finish }) }),
    ]).toHaveLength(6)
  })

  test('accept every form of handler and check it against the schemas', () => {
    const payload = z.object({ to: z.string(), copies: z.number() })
    const result = z.object({ messageId: z.string() })
    const contract = { payload, result } as const

    class Wrong {
      async run(task: OutboxTask<{ to: number }>) {
        return taskDone({ messageId: String(task.payload.to) })
      }
    }

    expect([
      defineTask({ ...contract, handler: SendMail }),
      defineTask({ ...contract, handler: new SendMail() }),
      defineTask({ ...contract, handler: async () => ({ default: SendMail }) }),
      defineTask({
        ...contract,
        handler: async (task) => taskDone({ messageId: task.payload.to }),
      }),
      // @ts-expect-error the handler reads another payload
      defineTask({ ...contract, handler: Wrong }),
      // @ts-expect-error the result does not match its schema
      defineTask({ ...contract, handler: async () => taskDone({ messageId: 1 }) }),
      // @ts-expect-error nor does the one of a retry
      defineTask({ ...contract, handler: async () => taskRetry({ code: 'X', result: { m: 1 } }) }),
    ]).toHaveLength(7)
  })

  test('let a handler return any outcome, with literal results', () => {
    const at = new Date()

    const definition = defineTask({
      payload: unchecked<{ step: number }>(),
      result: z.object({ status: z.enum(['ok', 'late']) }),
      handler: async (task) => {
        switch (task.payload.step) {
          case 0: {
            return taskDone({ status: 'ok' })
          }

          case 1: {
            return taskAgain({ at, result: { status: 'late' } })
          }

          case 2: {
            return taskRetry({ code: 'DOWN', result: { status: 'late' } })
          }

          case 3: {
            return taskWait({ reason: 'QUOTA', until: at })
          }

          case 4: {
            return taskSkip('GONE')
          }

          case 5: {
            return taskFail({ code: 'REFUSED' })
          }

          default: {
            return taskDone()
          }
        }
      },
    })

    expect(definition.switch).toBeUndefined()
  })

  test('mix with kinds declared on their own', () => {
    const mixed = defineTasks<'mailer'>()({
      alone: defineTask({
        switch: 'mailer',
        payload: z.object({ n: z.number() }),
        handler: async (task) => taskDone({ n: task.payload.n }),
      }),
      inner: defineTask({ switch: false, handler: async () => taskDone() }),
    })

    expectTypeOf<InferPayloadInput<(typeof mixed)['alone']>>().toEqualTypeOf<{ n: number }>()

    expectTypeOf(mixed.alone.switch).toEqualTypeOf<'mailer'>()
    expectTypeOf(mixed.inner.switch).toEqualTypeOf<false>()

    expect(Object.keys(mixed)).toStrictEqual(['alone', 'inner'])
  })

  test('say nothing of switches in an application without any', () => {
    const define = defineTasks()

    const tasks = define({
      // Nothing but a handler whose types come from here.
      plain: {
        handler: async (task) => {
          expectTypeOf(task.payload).toEqualTypeOf<JsonRecord>()

          return taskDone()
        },
      },
      typed: {
        payload: z.object({ n: z.number() }),
        handler: {
          run: async (task) => {
            expectTypeOf(task.payload.n).toBeNumber()

            return taskDone()
          },
        },
      },
    })

    const alone = define({
      plain: {
        handler: {
          run: async (task) => {
            expectTypeOf(task.payload).toEqualTypeOf<JsonRecord>()

            return taskDone()
          },
        },
      },
    })

    expectTypeOf<TaskSwitch<typeof tasks>>().toEqualTypeOf<never>()
    expectTypeOf(alone).toExtend<AnyTaskRegistry>()

    expect([
      tasks.plain.switch,
      // @ts-expect-error no switch exists
      define({ a: { switch: 'mailer', handler: finish } }).a.switch,
      // @ts-expect-error not a field of a kind
      define({ a: { handler: finish, retries: 1 } }).a.switch,
      // @ts-expect-error not a schema
      define({ a: { handler: finish, payload: 1 } }).a.switch,
    ]).toStrictEqual([undefined, 'mailer', undefined, undefined])
  })

  test('give a class the interface of its kind', () => {
    class Handler implements TaskHandlerFor<Registry, 'mail.send', MemoryTransaction, Extra> {
      async run(task: OutboxTaskFor<Registry, 'mail.send', Extra>) {
        return taskDone({ messageId: `${task.accountId}:${task.payload.copies}` })
      }

      async requeue(_task: OutboxTaskFor<Registry, 'mail.send', Extra>, tx: MemoryTransaction) {
        expectTypeOf(tx).toEqualTypeOf<MemoryTransaction>()
      }
    }

    expectTypeOf<Handler>().toExtend<TaskHandler<any, MemoryTransaction, { messageId: string }>>()

    expect(new Handler()).toHaveProperty('run')
  })
})

describe('switches', () => {
  const catalog = defineSwitches({
    mailer: { description: 'Every e-mail' },
    crm: { default: 'disabled' },
  })

  type Key = SwitchKey<typeof catalog>

  test('give their keys to the kinds, without a type argument', () => {
    const define = defineTasks(catalog)

    const tasks = define({
      mail: {
        switch: 'mailer',
        payload: z.object({ to: z.string() }),
        result: z.object({ id: z.string() }),
        handler: async (task) => {
          expectTypeOf(task.payload.to).toBeString()

          return taskDone({ id: task.payload.to })
        },
      },
      purge: {
        switch: false,
        handler: async (task) => {
          expectTypeOf(task.payload).toEqualTypeOf<JsonRecord>()

          return taskDone()
        },
      },
    })

    expectTypeOf<Key>().toEqualTypeOf<'mailer' | 'crm'>()
    // Each kind keeps its own, so the registry only has those that are used.
    expectTypeOf(tasks.mail.switch).toEqualTypeOf<'mailer'>()
    expectTypeOf(tasks.purge.switch).toEqualTypeOf<false>()
    expectTypeOf<TaskSwitch<typeof tasks>>().toEqualTypeOf<'mailer'>()
    expectTypeOf(tasks).toExtend<AnyTaskRegistry>()

    expect([
      tasks,
      // @ts-expect-error a typo
      define({ a: { switch: 'mialer', handler: finish } }),
      // @ts-expect-error neither a switch nor `false`
      define({ a: { handler: finish } }),
      // @ts-expect-error the result does not match its schema
      define({ a: { switch: false, result: z.string(), handler: async () => taskDone(1) } }),
    ]).toHaveLength(4)
  })

  test('go with a transaction and columns when the catalog is named', () => {
    const tasks = defineTasks<typeof catalog, MemoryTransaction, Extra>(catalog)({
      mail: {
        switch: 'crm',
        handler: {
          run: async (task) => {
            expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

            return taskDone()
          },
          requeue: async (_task, tx) => {
            expectTypeOf(tx).toEqualTypeOf<MemoryTransaction>()
          },
        },
      },
    })

    // Only compiled: the keys would be lost, and a typo with them.
    const mistake = () =>
      // @ts-expect-error -- the catalog is not named
      defineTasks<MemoryTransaction, Extra>(catalog)

    expectTypeOf(tasks.mail.switch).toEqualTypeOf<'crm'>()

    expect(tasks.mail.switch).toBe('crm')
    expect(mistake).toBeTypeOf('function')
  })

  test('are named by a kind declared on its own', () => {
    const inferred = defineTask({ switch: 'mailer', handler: finish })
    const given = defineTask<undefined, undefined, 'mailer'>({ switch: 'mailer', handler: finish })
    const none = defineTask({ handler: finish })

    expectTypeOf(inferred.switch).toEqualTypeOf<'mailer'>()
    expectTypeOf(given.switch).toEqualTypeOf<'mailer'>()
    expectTypeOf(none.switch).toEqualTypeOf<undefined>()

    expect([
      inferred.switch,
      given.switch,
      none.switch,
      // @ts-expect-error the switch it was said to have is missing
      defineTask<undefined, undefined, 'mailer'>({ handler: finish }).switch,
    ]).toStrictEqual(['mailer', 'mailer', undefined, undefined])
  })

  test('are changed through a handle only when their store can be written', () => {
    const service = new OutboxSwitches({ ...catalog, store: createMemorySwitchStore() })

    expectTypeOf(service).toEqualTypeOf<OutboxSwitches<Key, boolean>>()
    expectTypeOf(service).toExtend<OutboxSwitchesHandle<Key>>()

    // Only compiled.
    const use = (
      writable: OutboxSwitchesHandle<Key, true>,
      readOnly: OutboxSwitchesHandle<Key, false>,
      either: OutboxSwitchesHandle<Key>,
    ) => {
      const reason = 'test'

      if (either.writable) {
        void either.disable('mailer', { reason })
      }

      return [
        writable.enable('mailer', { reason }),
        writable.disable('crm', { reason }),
        writable.reset('crm', { reason }),
        either.get('crm'),
        readOnly.isEnabled('mailer'),
        readOnly.fake({ mailer: false }),
        // @ts-expect-error -- a typo
        writable.enable('mialer', { reason }),
        // @ts-expect-error -- no reason
        writable.enable('mailer', {}),
        // @ts-expect-error -- a typo
        readOnly.fake({ mialer: false }),
        // @ts-expect-error -- a read-only store
        readOnly.enable('mailer', { reason }),
        // @ts-expect-error -- a read-only store
        readOnly.disable('mailer', { reason }),
        // @ts-expect-error -- a read-only store
        readOnly.reset('mailer', { reason }),
        // @ts-expect-error -- nobody asked whether it is writable
        either.enable('mailer', { reason }),
      ]
    }

    expect(use).toBeTypeOf('function')
    expect(service.writable).toBeTruthy()
  })
})

describe('recording', () => {
  const service = new OutboxService({
    registry,
    switches,
    adapter: createMemoryAdapter<Extra>(),
  })

  test('requires a payload as soon as its schema does', () => {
    const records: Record[] = [
      { ...base, kind: 'mail.send', payload: { to: 'a', copies: '2' }, accountId: 'a1' },
      { ...base, kind: 'invoice.sync', payload: { since: '2026-01-01' } },
      { ...base, kind: 'cache.warm' },
      { ...base, kind: 'cache.warm', payload: { depth: 1 } },
      { ...base, kind: 'tasks.purge' },
      { ...base, kind: 'tasks.purge', payload: { anything: 1 } },
      // @ts-expect-error the payload is missing
      { ...base, kind: 'mail.send' },
      // @ts-expect-error a field of the payload is missing
      { ...base, kind: 'invoice.sync', payload: {} },
      // @ts-expect-error a field of the payload has another type
      { ...base, kind: 'cache.warm', payload: { depth: 'deep' } },
      // @ts-expect-error no such kind
      { ...base, kind: 'mail.sent' },
      // @ts-expect-error not a column of the application
      { ...base, kind: 'tasks.purge', acountId: 'a1' },
    ]

    expect(records).toHaveLength(11)
  })

  test('types each task of a mixed batch', async () => {
    const recorded = await service.recordMany([
      { ...base, kind: 'mail.send', payload: { to: 'a' }, accountId: 'a1' },
      { ...base, kind: 'tasks.purge' },
    ])

    expectTypeOf(recorded).toEqualTypeOf<RecordedTask<keyof Registry>[]>()

    expect(recorded).toHaveLength(2)

    await expect(
      service.recordMany([
        { ...base, kind: 'tasks.purge' },
        // @ts-expect-error the payload of another kind
        { ...base, kind: 'mail.send', payload: { since: 'x' } },
      ]),
    ).rejects.toThrow('mail.send')
  })

  test('answers with the kind that was recorded', async () => {
    const recorded = await service.record({ ...base, kind: 'tasks.purge' })

    expectTypeOf(recorded).toEqualTypeOf<RecordedTask<'tasks.purge'>>()

    expect(recorded.kind).toBe('tasks.purge')
  })

  test('returns rows with the columns of the application', async () => {
    const { id } = await service.record({ ...base, kind: 'tasks.purge', accountId: 'a9' })
    const task = await service.getTask(id)

    expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

    expect(task.key).toBe('1')
  })
})

describe('hooks', () => {
  test('hand what the transaction returned to the hook that follows it', () => {
    const worker = new OutboxWorker({
      registry,
      switches,
      adapter: createMemoryAdapter<Extra>(),
      hooks: {
        async onSettledInTx(tx, { task }) {
          expectTypeOf(tx).toEqualTypeOf<MemoryTransaction>()
          expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

          return { notified: [task.id] }
        },
        onSettled({ txResult, task }) {
          expectTypeOf(txResult).toEqualTypeOf<{ notified: string[] }>()

          if (task.kind === 'mail.send') {
            expectTypeOf(task.result).toEqualTypeOf<{ messageId: { id: string } } | null>()
          }
        },
        async onReclaimedInTx(_tx, { failedTasks }) {
          return failedTasks.length
        },
        onReclaimed({ txResult }) {
          expectTypeOf(txResult).toBeNumber()
        },
      },
    })

    expect(worker.workerId).toMatch(/^worker-\d+-/u)
  })

  test('can be declared on their own', () => {
    const hooks = defineHooks<AnyOutboxTaskFor<Registry, Extra>, MemoryTransaction>()({
      async onSettledInTx() {
        return 'told' as const
      },
      onSettled({ txResult }) {
        expectTypeOf(txResult).toEqualTypeOf<'told'>()
      },
    })

    expect(
      new OutboxWorker({ registry, switches, adapter: createMemoryAdapter<Extra>(), hooks }),
    ).toBeInstanceOf(OutboxWorker)
  })
})

test('an adapter is typed by its row, its transaction, its columns and its filters', () => {
  const adapter = createMemoryAdapter<Extra, { accountIds: string[] }>({
    matchesFilters: (task, { accountIds }) =>
      task.accountId !== null && accountIds.includes(task.accountId),
  })

  expectTypeOf(adapter).toExtend<
    OutboxAdapter<
      OutboxTask & Extra,
      MemoryTransaction,
      { accountId?: string | null },
      { accountIds: string[] }
    >
  >()

  expect(adapter.tasks()).toStrictEqual([])
})

test('a span reads the columns of the application without a cast', async () => {
  const accounts: (string | null)[] = []

  const telemetry: Partial<OutboxTelemetry<OutboxTask & Extra>> = {
    runInSpan: async ({ task }, run) => {
      expectTypeOf(task.accountId).toEqualTypeOf<string | null>()

      accounts.push(task.accountId)

      return await run()
    },
  }

  const config = { registry, switches, adapter: createMemoryAdapter<Extra>(), telemetry }
  const service = new OutboxService(config)

  // Telemetry that only reads the engine's columns suits every outbox.
  expectTypeOf<OutboxTelemetry>().toExtend<OutboxTelemetry<OutboxTask & Extra>>()

  // Only compiled: this adapter has no `accountId` to give.
  const mistake = () =>
    // @ts-expect-error -- the telemetry reads a column the adapter does not have
    new OutboxWorker({ registry, switches, adapter: createMemoryAdapter(), telemetry })

  await service.record({
    kind: 'mail.send',
    key: 'a',
    createdBy: 'test',
    payload: { to: 'ann' },
    accountId: 'acme',
  })
  await new OutboxWorker(config).processDue()

  expect(accounts).toStrictEqual(['acme'])
  expect(mistake).toBeTypeOf('function')
})
