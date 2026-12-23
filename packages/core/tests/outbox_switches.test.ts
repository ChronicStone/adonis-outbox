import { afterEach, describe, expect, test } from 'vite-plus/test'
import {
  createEnvSwitchStore,
  createMemoryAdapter,
  createMemorySwitchStore,
  createStaticSwitchStore,
  defineSwitches,
  defineTasks,
  isWritableSwitchStore,
  OutboxOverview,
  OutboxService,
  OutboxSwitches,
  switchChangeChannel,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
} from '../src/index.js'
import type {
  OutboxOptions,
  OutboxSwitchesConfig,
  OutboxTelemetry,
  OutboxWorker,
  SwitchChangeContext,
  SwitchMutationInput,
  SwitchReadValue,
  SwitchStore,
  TaskHandlerFunction,
} from '../src/index.js'
import { notification, postgres, server } from './postgres_server.js'
import {
  deferred,
  HOUR_MS,
  loggingTelemetry,
  MINUTE_MS,
  outbox,
  recordingTelemetry,
  until,
} from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const inAnHour = () => new Date(Date.now() + HOUR_MS)
const base = { createdBy: 'test' }
const reason = 'The provider is down.'
const FAST = { pollIntervalMs: 5 }

const catalog = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled' },
})

type Key = 'crm' | 'mailer'

const done = async () => taskDone()

const registry = defineTasks(catalog)({
  mail: { switch: 'mailer', handler: done },
  digest: { switch: 'mailer', handler: done },
  contact: { switch: 'crm', handler: done },
  purge: { switch: false, handler: done },
})

/** Switches kept in memory, unless told otherwise. */
const setup = (config: Partial<OutboxSwitchesConfig<Key>> = {}) => {
  const store = createMemorySwitchStore<Key>()

  return { store, switches: new OutboxSwitches({ ...catalog, store, registry, ...config }) }
}

/** A store that answers what `answer` returns, or fails as it does. */
const answering = (
  answer: (keys: readonly string[], signal: AbortSignal) => unknown,
): SwitchStore & { reads: number } => {
  const store = {
    reads: 0,
    async read(keys: readonly string[], { signal }: { signal: AbortSignal }) {
      store.reads += 1

      return (await answer(keys, signal)) as ReadonlyMap<string, SwitchReadValue>
    },
  }

  return store
}

const every = (value: SwitchReadValue) => (keys: readonly string[]) =>
  new Map(keys.map((key) => [key, value]))

const down = () => {
  throw new Error('no database')
}

const never = () => new Promise(() => {})

const running: OutboxWorker<any, any, any, any, any>[] = []

/** Starts a worker that the end of the test stops. */
const started = (worker: OutboxWorker<any, any, any, any, any>) => {
  running.push(worker)
  worker.start()

  return worker
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((worker) => worker.stop()))
})

test('a catalog keeps its definitions', () => {
  expect(catalog).toStrictEqual({
    definitions: { mailer: { description: 'Every e-mail' }, crm: { default: 'disabled' } },
  })
})

describe('the memory store', () => {
  test('answers `default` for what was never written', async () => {
    const store = createMemorySwitchStore({ mailer: false })
    const { signal } = new AbortController()

    const values = await (store as SwitchStore).read(['mailer', 'crm'], { signal })

    expect(store.source).toBe('memory')
    expect(isWritableSwitchStore(store)).toBeTruthy()
    expect(values.get('mailer')).toMatchObject({ enabled: false, revision: expect.any(String) })
    expect(values.get('crm')).toBe('default')
  })

  test('gives each write another revision, and refuses one that expected another', async () => {
    const store = createMemorySwitchStore<Key>()
    const conflict = { code: 'E_SWITCH_CONFLICT', status: 409 }
    const first = await store.write('mailer', { enabled: false, reason, ifRevision: null })

    await expect(
      store.write('mailer', { enabled: true, reason, ifRevision: null }),
    ).rejects.toMatchObject(conflict)
    await expect(
      store.write('crm', { enabled: true, reason, ifRevision: 'none' }),
    ).rejects.toMatchObject(conflict)

    const second = await store.write('mailer', {
      enabled: true,
      reason,
      ifRevision: first.revision,
    })

    expect(second.revision).not.toBe(first.revision)
    await expect(
      store.write('mailer', { enabled: false, reason, ifRevision: first.revision }),
    ).rejects.toMatchObject(conflict)
    // Without a revision, the last write wins.
    await expect(store.write('mailer', { enabled: false, reason })).resolves.toMatchObject({
      enabled: false,
    })
  })

  test('shows copies of its records, and forgets them', async () => {
    const store = createMemorySwitchStore<Key>({ mailer: false })
    const copy = store.snapshot()

    Object.assign(copy.get('mailer') ?? {}, { enabled: true })
    copy.delete('mailer')

    expect(store.snapshot().get('mailer')?.enabled).toBeFalsy()

    store.clear()

    expect(store.snapshot().size).toBe(0)
  })
})

describe('the stores that cannot be written', () => {
  test('a static one answers what it was given', async () => {
    const store = createStaticSwitchStore<Key>({ mailer: false, crm: undefined })
    const values = await store.read(['mailer', 'crm'], new AbortController())

    expect(store.source).toBe('static')
    expect(isWritableSwitchStore(store)).toBeFalsy()
    expect([...values]).toStrictEqual([
      ['mailer', false],
      ['crm', 'default'],
    ])
  })

  test.each([
    [true, true],
    [false, false],
    ['true', true],
    ['1', true],
    [' TRUE ', true],
    ['false', false],
    ['0', false],
    ['False\n', false],
    [undefined, 'default'],
  ])('an environment one reads %j as %j', async (value, expected) => {
    const store = createEnvSwitchStore({ mailer: value })
    const values = await store.read(['mailer'], new AbortController())

    expect(store.source).toBe('env')
    expect(isWritableSwitchStore(store)).toBeFalsy()
    expect(values.get('mailer')).toBe(expected)
  })

  test.each(['yes', 'maybe', '', ' ', 'on', '2'])(
    'an environment one refuses %j as soon as it is made',
    (value) => {
      expect(() => createEnvSwitchStore({ mailer: value })).toThrow(
        expect.objectContaining({
          code: 'E_OUTBOX_OPTIONS',
          message: expect.stringContaining('mailer'),
        }),
      )
    },
  )

  test('an environment one refuses a missing value when all are required', () => {
    expect(() =>
      createEnvSwitchStore({ mailer: '1', crm: undefined }, { requireAll: true }),
    ).toThrow(expect.objectContaining({ code: 'E_OUTBOX_OPTIONS' }))
    expect(() =>
      createEnvSwitchStore({ mailer: '1', crm: '0' }, { requireAll: true }),
    ).not.toThrow()
  })
})

describe('reading the switches', () => {
  test('lists each one with its default, its kinds and its store', async () => {
    const { switches } = setup()

    const untouched = {
      overridden: false,
      override: null,
      until: null,
      reason: null,
      actorId: null,
      updatedAt: null,
      revision: null,
      source: 'memory',
      writable: true,
    }

    await expect(switches.list()).resolves.toStrictEqual([
      {
        ...untouched,
        key: 'mailer',
        enabled: true,
        state: 'enabled',
        default: 'enabled',
        description: 'Every e-mail',
        kinds: ['mail', 'digest'],
      },
      {
        ...untouched,
        key: 'crm',
        enabled: false,
        state: 'disabled',
        default: 'disabled',
        description: null,
        kinds: ['contact'],
      },
    ])
    await expect(switches.isEnabled('mailer')).resolves.toBeTruthy()
    await expect(switches.isEnabled('crm')).resolves.toBeFalsy()
  })

  test('takes a plain boolean for an override', async () => {
    const { switches } = setup({ store: answering(every(true)) })

    await expect(switches.get('crm')).resolves.toMatchObject({
      enabled: true,
      state: 'enabled',
      overridden: true,
      override: true,
      revision: null,
      source: 'custom',
      writable: false,
    })
  })

  test.each([
    { key: 'mailer', enabled: false, after: 'enabled' },
    { key: 'crm', enabled: true, after: 'disabled' },
  ] as const)('ends the override of $key by itself', async ({ key, enabled, after }) => {
    const record = {
      enabled,
      until: at(MINUTE_MS),
      reason,
      actorId: 'user:1',
      updatedAt: NOW,
      revision: '7',
    }

    const { switches } = setup({ store: answering(every(record)) })

    await expect(switches.get(key, { now: at(MINUTE_MS - 1) })).resolves.toMatchObject({
      enabled,
      overridden: true,
      override: enabled,
      until: at(MINUTE_MS),
    })
    // What the operator did stays readable.
    await expect(switches.get(key, { now: at(MINUTE_MS) })).resolves.toMatchObject({
      enabled: !enabled,
      state: after,
      overridden: false,
      override: null,
      until: null,
      reason,
      actorId: 'user:1',
      updatedAt: NOW,
      revision: '7',
    })
  })

  test('never takes a key its store leaves out for its default', async () => {
    const { switches } = setup({ store: answering(() => new Map([['crm', true]])) })

    await expect(switches.list()).resolves.toMatchObject([
      { key: 'mailer', enabled: null, state: 'unavailable', overridden: false },
      { key: 'crm', enabled: true },
    ])
    await expect(switches.isEnabled('mailer')).rejects.toMatchObject({
      code: 'E_SWITCH_UNAVAILABLE',
      status: 503,
    })
  })

  test.each([
    ['fails', down, 'no database'],
    ['hangs', never, 'did not answer within 20 ms'],
    ['answers nothing', () => null, 'null'],
  ])('throws when its store %s', async (_name, answer, cause) => {
    const { switches } = setup({
      store: answering(answer),
      options: { switchReadTimeoutMs: 20 },
    })

    await expect(switches.list()).rejects.toMatchObject({
      code: 'E_SWITCH_UNAVAILABLE',
      status: 503,
      cause: { message: expect.stringContaining(cause) },
    })
    await expect(switches.isEnabled('mailer')).rejects.toMatchObject({
      code: 'E_SWITCH_UNAVAILABLE',
    })
  })

  test('tells a store that nobody waits for it anymore', async () => {
    const signals: AbortSignal[] = []

    const { switches } = setup({
      store: answering((_keys, signal) => {
        signals.push(signal)

        return never()
      }),
      options: { switchReadTimeoutMs: 5 },
    })

    await expect(switches.list()).rejects.toThrow('could not be read')
    expect(signals[0]?.aborted).toBeTruthy()
  })

  test('refuses a time to wait that is none', () => {
    expect(() => setup({ options: { switchReadTimeoutMs: 0 } })).toThrow('switchReadTimeoutMs')
  })

  test('refuses a switch nobody defined', async () => {
    const { switches } = setup()
    const unknown = { code: 'E_SWITCH_UNKNOWN', status: 404 }

    await expect(switches.get('mialer' as Key)).rejects.toMatchObject(unknown)
    await expect(switches.isEnabled('toString' as Key)).rejects.toMatchObject(unknown)
    await expect(switches.enable('mialer' as Key, { reason })).rejects.toMatchObject(unknown)
  })
})

describe('changing a switch', () => {
  test('disables, enables and resets it', async () => {
    const { store, switches } = setup()
    const end = inAnHour()

    const disabled = await switches.disable('mailer', { reason, actorId: 'user:1', until: end })

    expect(disabled).toMatchObject({
      key: 'mailer',
      enabled: false,
      overridden: true,
      until: end,
      reason,
      actorId: 'user:1',
      updatedAt: expect.any(Date),
      revision: expect.any(String),
    })
    await expect(switches.get('mailer')).resolves.toStrictEqual(disabled)
    await expect(switches.enable('crm', { reason })).resolves.toMatchObject({
      enabled: true,
      until: null,
      actorId: null,
    })

    const reset = await switches.reset('mailer', { reason: 'Back.', actorId: 'user:2' })

    expect(reset).toMatchObject({
      enabled: true,
      overridden: false,
      override: null,
      until: null,
      reason: 'Back.',
      actorId: 'user:2',
    })
    expect(store.snapshot().get('mailer')).toMatchObject({ enabled: null })
  })

  test('refuses to overwrite a change the operator has not seen', async () => {
    const { switches } = setup()
    const { revision } = await switches.disable('mailer', { reason, ifRevision: null })

    await switches.enable('mailer', { reason, ifRevision: revision })

    for (const ifRevision of [revision, null]) {
      await expect(switches.reset('mailer', { reason, ifRevision })).rejects.toMatchObject({
        code: 'E_SWITCH_CONFLICT',
        status: 409,
      })
    }

    await expect(switches.isEnabled('mailer')).resolves.toBeTruthy()
  })

  test.each([
    ['no reason', { reason: ' ' }],
    ['a reason that is missing', {} as SwitchMutationInput],
    ['an end in the past', { reason, until: new Date(0) }],
    ['an end that is no date', { reason, until: new Date('never') }],
    ['an end that is a text', { reason, until: '2999-01-01' as never }],
  ])('refuses %s', async (_name, input) => {
    const { store, switches } = setup()

    await expect(switches.disable('mailer', input)).rejects.toMatchObject({
      code: 'E_SWITCH_INVALID_INPUT',
      status: 422,
    })
    expect(store.snapshot().size).toBe(0)
  })

  test('refuses a store that cannot be written', async () => {
    const { switches } = setup({ store: createStaticSwitchStore() })

    expect(switches.writable).toBeFalsy()

    for (const action of ['enable', 'disable', 'reset'] as const) {
      await expect(switches[action]('mailer', { reason })).rejects.toMatchObject({
        code: 'E_SWITCH_READ_ONLY',
        status: 405,
      })
    }
  })

  test('tells the workers, then the hook, and stands when both fail', async () => {
    const { telemetry, logs } = loggingTelemetry()
    const calls: string[] = []
    const changes: SwitchChangeContext[] = []

    const { switches } = setup({
      telemetry,
      notify: async () => {
        calls.push('notify')
        throw new Error('no connection')
      },
      onChanged: (context) => {
        calls.push('hook')
        changes.push(context)
        throw new Error('no chat')
      },
    })

    const status = await switches.disable('mailer', { reason })

    expect(status.enabled).toBeFalsy()
    expect(calls).toStrictEqual(['notify', 'hook'])
    expect(changes).toStrictEqual([
      { key: 'mailer', action: 'disable', status, now: expect.any(Date) },
    ])
    expect(logs).toMatchObject([
      { level: 'warn', error: { message: 'no connection' }, fields: { switch: 'mailer' } },
      { level: 'error', message: 'The onSwitchChanged hook failed.' },
    ])
    await expect(switches.isEnabled('mailer')).resolves.toBeFalsy()
  })

  test('tells nobody of a change its store refused', async () => {
    const calls: string[] = []

    const { switches } = setup({
      notify: async () => {
        calls.push('notify')
      },
      onChanged: () => {
        calls.push('hook')
      },
    })

    await expect(switches.disable('mailer', { reason, ifRevision: 'old' })).rejects.toThrow(
      'mailer',
    )
    expect(calls).toStrictEqual([])
  })

  test('is traced', async () => {
    const seen: unknown[] = []
    const { switches } = setup()

    const subscriber = {
      asyncEnd: ({ key, action, actorId, status }: Record<string, any>) => {
        seen.push([key, action, actorId, status.enabled])
      },
    }

    switchChangeChannel.subscribe(subscriber as never)

    try {
      await switches.disable('mailer', { reason, actorId: 'user:1' })
      await switches.reset('mailer', { reason })
    } finally {
      switchChangeChannel.unsubscribe(subscriber as never)
    }

    expect(seen).toStrictEqual([
      ['mailer', 'disable', 'user:1', false],
      ['mailer', 'reset', null, true],
    ])
  })

  test('can be told to the workers by hand', async () => {
    const adapter = createMemoryAdapter()

    const { switches } = setup({
      notify: () => adapter.notify('jobs', undefined, SWITCHES_NOTIFY_PAYLOAD),
    })

    await switches.refresh()
    await adapter.notify('jobs')

    expect(adapter.notifications).toStrictEqual(['jobs', 'jobs'])
    expect(adapter.notificationPayloads).toStrictEqual([SWITCHES_NOTIFY_PAYLOAD, ''])
    // Without `notify`, there is nobody to tell.
    await expect(setup().switches.refresh()).resolves.toBeUndefined()
  })
})

test('a fake replaces the store until it is restored', async () => {
  const { switches } = setup({ store: createStaticSwitchStore({ mailer: false }) })
  const memory = switches.fake({ crm: true })

  expect(switches.writable).toBeTruthy()

  await switches.disable('mailer', { reason: 'For the test.' })

  expect(memory.snapshot().get('mailer')?.reason).toBe('For the test.')
  await expect(switches.isEnabled('crm')).resolves.toBeTruthy()

  // Starts from nothing again.
  switches.fake()

  await expect(switches.isEnabled('mailer')).resolves.toBeTruthy()

  switches.restore()

  expect(switches.writable).toBeFalsy()
  await expect(switches.list()).resolves.toMatchObject([
    { enabled: false, source: 'static' },
    { enabled: false },
  ])
})

describe('an outbox whose kinds name switches', () => {
  const adapter = createMemoryAdapter()

  test('needs them', () => {
    expect(() => new OutboxService({ registry, adapter })).toThrow(
      expect.objectContaining({ code: 'E_SWITCHES_NOT_CONFIGURED' }),
    )
  })

  test('needs each of them to be defined', () => {
    const switches = new OutboxSwitches({
      definitions: { mailer: {} },
      store: createMemorySwitchStore(),
    })

    expect(() => new OutboxOverview({ registry, adapter, switches })).toThrow(
      expect.objectContaining({
        code: 'E_SWITCH_UNKNOWN',
        message: expect.stringContaining('crm'),
      }),
    )
  })

  test('is the only one that does', () => {
    const plain = defineTasks()({ purge: { handler: done } })

    expect(new OutboxService({ registry: plain, adapter })).toBeInstanceOf(OutboxService)
    expect(
      new OutboxService({ registry: { purge: { switch: false, handler: done } }, adapter }),
    ).toBeInstanceOf(OutboxService)
  })
})

/** An outbox with a kind behind `mailer` and one without a switch. */
const work = (input: {
  store: SwitchStore<any>
  handler?: TaskHandlerFunction
  options?: Partial<OutboxOptions>
  telemetry?: Partial<OutboxTelemetry>
  listenUrl?: string
}) => {
  const { store, handler = done, options, telemetry, listenUrl } = input
  const switches = new OutboxSwitches({ ...catalog, store, options })

  const made = outbox(
    defineTasks(catalog)({
      mail: { switch: 'mailer', handler },
      purge: { switch: false, handler: done },
    }),
    { switches, options: { ...FAST, ...options }, telemetry, listenUrl },
  )

  const record = (kind: 'mail' | 'purge', key = '1') =>
    made.service.record({ ...base, kind, key }, { now: new Date(Date.now() - 1) })

  const states = () =>
    Object.fromEntries(
      made.adapter.tasks().map((task) => [`${task.kind}:${task.key}`, task.state] as const),
    )

  return { ...made, switches, record, states }
}

describe('a worker', () => {
  test('never reads the switches for kinds that have none', async () => {
    const store = answering(down)
    const { worker, record } = work({ store })

    await record('purge')

    await expect(worker.processDue({ kinds: ['purge'] })).resolves.toBe(1)
    expect(store.reads).toBe(0)
  })

  test.each([
    ['throws', down],
    ['hangs', never],
    ['leaves the key out', () => new Map()],
  ])('goes on with the kinds that have no switch while the store %s', async (_name, answer) => {
    const { telemetry, events, backlogs } = recordingTelemetry()

    const { worker, record, states } = work({
      store: answering(answer),
      telemetry,
      options: { switchReadTimeoutMs: 20, backlogSampleMs: 1 },
    })

    await record('mail')
    started(worker)

    for (const key of ['1', '2', '3']) {
      await record('purge', key)
      await until(() => states()[`purge:${key}`] === 'DONE')
    }

    expect(states()['mail:1']).toBe('QUEUED')
    expect(events.filter((event) => event.operation === 'tasks.switches')).toStrictEqual([
      {
        operation: 'tasks.switches',
        workerId: worker.workerId,
        outcome: 'failed',
        error: expect.any(String),
      },
    ])
    // Only the switches are down, not a step of the worker.
    expect(events.filter((event) => event.operation === 'tasks.poll')).toStrictEqual([])
    expect(backlogs.at(-1)).toContainEqual(expect.objectContaining({ kind: 'mail', held: 1 }))
  })

  test('waits only once for a store that hangs, whatever it claims meanwhile', async () => {
    const store = answering(never)

    const { worker, record, states } = work({
      store,
      options: { switchReadTimeoutMs: 200, switchCacheMs: 0 },
    })

    for (let key = 0; key < 20; key += 1) {
      await record('purge', `${key}`)
    }

    const startedAt = Date.now()

    started(worker)
    await until(() => Object.values(states()).every((state) => state === 'DONE'))

    expect(store.reads).toBe(1)
    expect(Date.now() - startedAt).toBeLessThan(1000)
  })

  test('takes the held tasks up again once the store answers, and says so', async () => {
    const { telemetry, events } = recordingTelemetry()
    let answer: () => unknown = down
    const store = answering((keys) => (answer === down ? down() : every('default')(keys)))

    const { worker, record, states } = work({
      store,
      telemetry,
      options: { switchReadTimeoutMs: 10, switchCacheMs: 10 },
    })

    await record('mail')
    started(worker)
    await until(() => store.reads > 2)

    expect(states()['mail:1']).toBe('QUEUED')

    answer = () => null
    await until(() => states()['mail:1'] === 'DONE')
    await until(() => events.filter((event) => event.operation === 'tasks.switches').length > 1)

    expect(
      events.filter((event) => event.operation === 'tasks.switches').map((event) => event.outcome),
    ).toStrictEqual(['failed', 'recovered'])
  })

  test('is not held by a store that hangs when it stops', async () => {
    const store = answering(never)
    const { telemetry, events } = recordingTelemetry()
    const { worker, record } = work({ store, telemetry, options: { switchReadTimeoutMs: 60_000 } })

    await record('mail')
    worker.start()
    await until(() => store.reads === 1)

    const stopping = Date.now()

    await worker.stop()

    expect(Date.now() - stopping).toBeLessThan(1000)
    expect(events).toStrictEqual([])
  })

  test('throws from a direct call, but only for a kind that needs the switches', async () => {
    const { worker, record } = work({ store: answering(down) })

    await record('mail')
    await record('purge')

    await expect(worker.processDue()).rejects.toMatchObject({ code: 'E_SWITCH_UNAVAILABLE' })
    await expect(worker.processDue({ kinds: ['purge'] })).resolves.toBe(1)
  })

  test.each([
    { switchOnError: 'hold', enabled: true, state: 'QUEUED' },
    { switchOnError: 'lastKnown', enabled: true, state: 'DONE' },
    { switchOnError: 'lastKnown', enabled: false, state: 'QUEUED' },
  ] as const)(
    'with $switchOnError, leaves a kind last seen as $enabled $state',
    async ({ switchOnError, enabled, state }) => {
      let isDown = false
      const store = answering((keys) => (isDown ? down() : every(enabled)(keys)))

      const { worker, record, states } = work({
        store,
        options: { switchOnError, switchCacheMs: 0 },
      })

      await worker.processDue({ background: true })
      isDown = true
      await record('mail')
      await record('purge')
      await worker.processDue({ background: true })
      await until(() => states()['purge:1'] === 'DONE')
      await until(() => states()['mail:1'] === state)

      expect(states()).toStrictEqual({ 'mail:1': state, 'purge:1': 'DONE' })
    },
  )

  test('with `lastKnown`, holds what it never read', async () => {
    const { worker, record, states } = work({
      store: answering(down),
      options: { switchOnError: 'lastKnown' },
    })

    await record('mail')

    await expect(worker.processDue({ background: true })).resolves.toBe(0)
    expect(states()).toStrictEqual({ 'mail:1': 'QUEUED' })
  })

  test('with `lastKnown`, still ends an override when it was meant to', async () => {
    let isDown = false
    const end = Date.now() + 30
    const override = { enabled: false, until: new Date(end) }
    const store = answering((keys) => (isDown ? down() : every(override)(keys)))

    const { worker, record, states } = work({
      store,
      options: { switchOnError: 'lastKnown', switchCacheMs: 0 },
    })

    await worker.processDue({ background: true })
    isDown = true
    await record('mail')

    await expect(worker.processDue({ background: true })).resolves.toBe(0)

    await until(() => Date.now() > end)
    await worker.processDue({ background: true })
    await until(() => states()['mail:1'] === 'DONE')

    expect(states()).toStrictEqual({ 'mail:1': 'DONE' })
  })

  test.each([
    { switchCacheMs: 0, processed: 2 },
    { switchCacheMs: 60_000, processed: 5 },
  ])(
    'claims $processed of 5 tasks when the second turns the switch off, with a cache of $switchCacheMs ms',
    async ({ switchCacheMs, processed }) => {
      let runs = 0
      const store = createMemorySwitchStore<Key>()

      const { worker, record } = work({
        store,
        options: { switchCacheMs },
        handler: async () => {
          runs += 1

          if (runs === 2) {
            await store.write('mailer', { enabled: false, reason })
          }

          return taskDone()
        },
      })

      for (const key of ['1', '2', '3', '4', '5']) {
        await record('mail', key)
      }

      await expect(worker.processDue()).resolves.toBe(processed)
    },
  )

  test('goes on by itself once a timed override ends', async () => {
    const store = createMemorySwitchStore<Key>()
    const { switches, worker, record, states } = work({ store, options: { switchCacheMs: 60_000 } })
    const end = Date.now() + 60

    await switches.disable('mailer', { reason, until: new Date(end) })
    await record('mail')
    started(worker)
    await until(() => states()['mail:1'] === 'DONE')

    expect(Date.now()).toBeGreaterThanOrEqual(end)
  })

  test('reads the switches again when it is told that they changed, and not for a task', async () => {
    const statements: string[] = []
    const database = await server(postgres(statements))
    const store = createMemorySwitchStore<Key>({ mailer: false })
    const { read } = store
    let reads = 0

    store.read = async (keys, options) => {
      reads += 1

      return read(keys, options)
    }

    const { worker, record, states } = work({
      store,
      listenUrl: database.url,
      options: { switchCacheMs: 60_000, pollIntervalMs: 60_000 },
    })

    const tell = (payload?: string) =>
      database.sockets[0]?.write(notification('adonis_outbox_tasks', payload))

    try {
      started(worker)
      // The first poll, then the LISTEN that may have missed a change.
      await until(() => statements.length === 1 && reads === 2)

      await record('mail')
      await store.write('mailer', { enabled: true, reason })
      await record('purge')
      tell()
      await until(() => states()['purge:1'] === 'DONE')

      expect(reads).toBe(2)
      expect(states()['mail:1']).toBe('QUEUED')

      tell(SWITCHES_NOTIFY_PAYLOAD)
      await until(() => states()['mail:1'] === 'DONE')

      expect(reads).toBe(3)
    } finally {
      await worker.stop()
      await database.close()
    }
  })

  test('does not keep what a read found when the switches changed since it started', async () => {
    const statements: string[] = []
    const database = await server(postgres(statements))
    const slow = deferred()
    let enabled = true
    let reads = 0

    const store = answering(async (keys) => {
      const seen = every(enabled)(keys)

      reads += 1

      // The one under way when the change is told.
      if (reads === 3) {
        await slow.promise
      }

      return seen
    })

    const { worker, record, states } = work({
      store,
      listenUrl: database.url,
      options: { switchCacheMs: 60_000, pollIntervalMs: 60_000, switchReadTimeoutMs: 5000 },
    })

    const tell = () =>
      database.sockets[0]?.write(notification('adonis_outbox_tasks', SWITCHES_NOTIFY_PAYLOAD))

    try {
      started(worker)
      await until(() => statements.length === 1 && reads === 2)

      tell()
      await until(() => reads === 3)
      enabled = false
      tell()
      // Until the worker has surely received it.
      await new Promise((resolve) => {
        setTimeout(resolve, 30)
      })
      slow.resolve()
      await until(() => reads === 4)

      await record('mail')
      await record('purge')
      database.sockets[0]?.write(notification('adonis_outbox_tasks'))
      await until(() => states()['purge:1'] === 'DONE')

      expect(states()['mail:1']).toBe('QUEUED')
      expect(reads).toBe(4)
    } finally {
      await worker.stop()
      await database.close()
    }
  })

  test('shares one read between the claims that accept a cached one', async () => {
    const gate = deferred()

    const store = answering(async (keys) => {
      await gate.promise

      return every(true)(keys)
    })

    const { worker, record } = work({ store, options: { switchReadTimeoutMs: 1000 } })

    await record('mail')

    const passes = [
      worker.processDue({ background: true }),
      worker.processDue({ background: true }),
    ]

    await until(() => store.reads > 0)
    gate.resolve()
    await Promise.all(passes)

    expect(store.reads).toBe(1)
  })
})

/** The overview of two tasks behind `mailer`, one that runs, and one without a switch. */
const report = async (store: SwitchStore<any>, telemetry?: Partial<OutboxTelemetry>) => {
  const { adapter, overview, record } = work({
    store,
    telemetry,
    options: { switchReadTimeoutMs: 20 },
  })

  await record('mail', '1')
  await record('mail', '2')
  await record('purge')

  const { id } = await record('mail', 'running')

  await adapter.transaction((tx) =>
    adapter.updateTask(tx, { taskId: id, patch: { state: 'RUNNING' } }),
  )

  return await overview.overview()
}

describe('the overview', () => {
  test('sums up what each switch holds', async () => {
    const { kinds, switches, totals } = await report(createStaticSwitchStore({ mailer: false }))

    expect(totals).toMatchObject({ held: 2, queued: 1, running: 1 })
    expect(kinds).toMatchObject([
      { kind: 'mail', switch: 'mailer', switchEnabled: false, switchState: 'disabled' },
      { kind: 'purge', switch: null, switchEnabled: null, switchState: null },
    ])
    expect(switches).toMatchObject([
      { key: 'mailer', state: 'disabled', source: 'static', kinds: ['mail'], held: 2, running: 1 },
      { key: 'crm', state: 'disabled', kinds: [], held: 0, running: 0 },
    ])
  })

  test.each([
    ['fails', down],
    ['hangs', never],
  ])('still reports the rest when the store %s', async (_name, answer) => {
    const { telemetry, logs } = loggingTelemetry()
    const { kinds, switches, totals } = await report(answering(answer), telemetry)

    expect(totals).toMatchObject({ held: 2, queued: 1, running: 1 })
    expect(kinds).toMatchObject([
      { kind: 'mail', switchEnabled: false, switchState: 'unavailable', held: 2 },
      { kind: 'purge', switchEnabled: null, switchState: null, queued: 1 },
    ])
    expect(switches).toMatchObject([
      { key: 'mailer', enabled: null, state: 'unavailable', held: 2, running: 1 },
      { key: 'crm', enabled: null, state: 'unavailable', held: 0 },
    ])
    expect(logs).toMatchObject([{ level: 'warn', error: { code: 'E_SWITCH_UNAVAILABLE' } }])
  })

  test('says what holds a clock, and lists nothing without switches', async () => {
    const clocked = { clock: { every: HOUR_MS }, handler: done }

    const held = outbox(defineTasks(catalog)({ sync: { ...clocked, switch: 'crm' } }), {
      switches: setup().switches,
    })

    await expect(held.overview.overview()).resolves.toMatchObject({
      clocks: [{ kind: 'sync', switch: 'crm', switchEnabled: false, switchState: 'disabled' }],
    })
    await expect(
      outbox(defineTasks()({ sync: clocked })).overview.overview(),
    ).resolves.toMatchObject({
      clocks: [{ kind: 'sync', switch: null, switchEnabled: null, switchState: null }],
      switches: [],
    })
  })
})
