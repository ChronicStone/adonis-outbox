import { randomUUID } from 'node:crypto'
import {
  defineSwitches,
  defineTasks,
  OutboxError,
  OutboxSwitches,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
} from '@adonis-outbox/core'
import type { SwitchKey, WritableSwitchStore } from '@adonis-outbox/core'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vite-plus/test'
import {
  createLucidSwitchStore,
  createOutboxSwitchTable,
  createOutboxTables,
  dropOutboxSwitchTable,
  generateOutboxSql,
  generateOutboxSwitchSql,
} from '../src/index.js'
import type { LucidClient } from '../src/index.js'
import {
  DATABASE_URL,
  FakeLucidDatabase,
  FakeQueryClient,
  HOUR_MS,
  MINUTE_MS,
  testDatabase,
  testOutbox,
  until,
  VARIANTS,
} from './support.js'

const { signal } = new AbortController()
const conflict = { name: 'OutboxError', code: 'E_SWITCH_CONFLICT', status: 409 }
const reason = 'incident'

const catalog = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled' },
})

const { definitions } = catalog

type Key = SwitchKey<typeof catalog>

describe('the migration of the switch table', () => {
  const { close, db, open, schemaName } = testDatabase()

  const tables = async (): Promise<string[]> => {
    const { rows } = await db.raw(
      'select tablename from pg_tables where schemaname = ? order by 1',
      [schemaName],
    )

    return rows.map((row: { tablename: string }) => row.tablename)
  }

  const columns = async (table: string) => {
    const { rows } = await db.raw(
      `select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = ? and table_name = ? order by ordinal_position`,
      [schemaName, table],
    )

    return rows.map((row: object) => Object.values(row))
  }

  beforeAll(open)

  beforeEach(async () => {
    await db.raw('drop schema ?? cascade', [schemaName])
    await db.raw('create schema ??', [schemaName])
  })

  afterAll(close)

  it('creates only the switch table, and changes nothing the second time', async () => {
    await createOutboxSwitchTable(db, { schemaName })

    expect(await tables()).toStrictEqual(['outbox_switch'])
    expect(await columns('outbox_switch')).toStrictEqual([
      ['key', 'text', 'NO', null],
      ['enabled', 'boolean', 'YES', null],
      ['until', 'timestamp with time zone', 'YES', null],
      ['reason', 'text', 'NO', null],
      ['actor_id', 'text', 'YES', null],
      ['updated_at', 'timestamp with time zone', 'NO', 'now()'],
      ['revision', 'uuid', 'NO', 'gen_random_uuid()'],
    ])

    const store = createLucidSwitchStore({ db, schemaName })
    const written = await store.write('mailer', { enabled: false, reason })

    await createOutboxSwitchTable(db, { schemaName })

    expect(await store.read(['mailer'], { signal })).toStrictEqual(new Map([['mailer', written]]))
    await expect(
      db.raw(`insert into ??.outbox_switch (key, reason) values ('mailer', 'twice')`, [schemaName]),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('rolls back without touching the tasks', async () => {
    await createOutboxTables(db, { schemaName })
    await createOutboxSwitchTable(db, { schemaName })
    await db.raw(
      `insert into ??.outbox_task (kind, key, created_by) values ('kept', '1', 'test')`,
      [schemaName],
    )

    await dropOutboxSwitchTable(db, { schemaName })
    await dropOutboxSwitchTable(db, { schemaName })

    const { rows } = await db.raw('select kind from ??.outbox_task', [schemaName])

    expect(rows).toStrictEqual([{ kind: 'kept' }])
    expect(await tables()).toStrictEqual([
      'outbox_inbox',
      'outbox_task',
      'outbox_task_attempt',
      'outbox_worker',
    ])
  })

  it('takes the names the application gives, in the table and in the store', async () => {
    const options = {
      schemaName,
      columnNaming: 'camelCase',
      tableNames: { switches: 'kill "switch"?' },
    } as const

    await createOutboxSwitchTable(db, options)

    expect(await tables()).toStrictEqual(['kill "switch"?'])

    const names = await columns('kill "switch"?')

    expect(names.map(([name]: string[]) => name)).toStrictEqual([
      'key',
      'enabled',
      'until',
      'reason',
      'actorId',
      'updatedAt',
      'revision',
    ])

    const store = createLucidSwitchStore({ ...options, db })
    const first = await store.write('mailer', { enabled: false, reason, actorId: 'ada' })

    const second = await store.write('mailer', {
      enabled: true,
      reason: 'fixed',
      ifRevision: first.revision,
    })

    expect(await store.read(['mailer'], { signal })).toStrictEqual(new Map([['mailer', second]]))

    await dropOutboxSwitchTable(db, options)

    expect(await tables()).toStrictEqual([])
  })

  it('runs in a Lucid migration, with `this.db` or `this.schema`', async () => {
    const lucid = new FakeLucidDatabase(db)

    await lucid.transaction((tx) => createOutboxSwitchTable(tx, { schemaName }))

    expect(await tables()).toStrictEqual(['outbox_switch'])

    const down = db.schema

    await dropOutboxSwitchTable(down, { schemaName })

    expect(await tables()).toStrictEqual(['outbox_switch'])

    await down

    expect(await tables()).toStrictEqual([])
  })

  it('has the statements `generateOutboxSql` has', () => {
    const { down, up } = generateOutboxSwitchSql({ schemaName })
    const all = generateOutboxSql({ schemaName })

    expect(down).toStrictEqual([`DROP TABLE IF EXISTS "${schemaName}"."outbox_switch"`])
    expect(up).toHaveLength(1)
    expect(all.up).toStrictEqual(expect.arrayContaining(up))
    expect(all.down).toStrictEqual(expect.arrayContaining(down))
  })
})

describe('the switch store', () => {
  const { close, db, open, schemaName } = testDatabase()

  const clear = async () => {
    await db.raw('truncate ??.outbox_switch', [schemaName])
  }

  const storeOn = (client: LucidClient) => createLucidSwitchStore<Key>({ db: client, schemaName })

  const store = storeOn(db)

  beforeAll(async () => {
    await open()
    await createOutboxSwitchTable(db, { schemaName })
  })

  beforeEach(clear)

  afterAll(close)

  // The fakes throw when they are asked for their read replica.
  it.each<[string, LucidClient]>([
    ['a Knex instance', db],
    ['the Lucid database', new FakeLucidDatabase(db)],
    ['a Lucid connection', new FakeQueryClient(db)],
  ])('reads and writes on the primary with %s', async (_name, client) => {
    const own = storeOn(client)
    const ends = new Date(Date.now() + HOUR_MS)

    expect(own.source).toBe('database')

    const written = await own.write('mailer', {
      enabled: false,
      reason,
      actorId: 'ada',
      until: ends,
    })

    expect(written).toStrictEqual({
      enabled: false,
      until: ends,
      reason,
      actorId: 'ada',
      updatedAt: expect.any(Date),
      revision: expect.any(String),
    })
    expect(await own.read(['crm', 'mailer'], { signal })).toStrictEqual(
      new Map<Key, unknown>([
        ['crm', 'default'],
        ['mailer', written],
      ]),
    )
    await expect(
      own.write('mailer', { enabled: true, reason, ifRevision: null }),
    ).rejects.toMatchObject(conflict)
    await expect(
      own.write('mailer', { enabled: true, reason, ifRevision: written.revision }),
    ).resolves.toMatchObject({ enabled: true })
  })

  it('connects only when a statement runs, and not for no key or an aborted read', async () => {
    const lazy = new FakeLucidDatabase(db)
    const own = storeOn(lazy)
    const aborted = AbortSignal.abort(new Error('too late'))

    expect(await own.read([], { signal: aborted })).toStrictEqual(new Map())
    await expect(own.read(['mailer'], { signal: aborted })).rejects.toThrow('too late')
    expect(lazy.connected).toStrictEqual([])
  })

  it('lets the last write win without a revision, and replaces the whole record', async () => {
    const first = await store.write('mailer', {
      enabled: false,
      reason,
      actorId: 'ada',
      until: new Date(Date.now() + HOUR_MS),
    })

    const second = await store.write('mailer', { enabled: null, reason: 'over' })

    expect(second).toMatchObject({ enabled: null, until: null, reason: 'over', actorId: null })
    expect(second.revision).not.toBe(first.revision)
    expect(second.updatedAt?.getTime()).toBeGreaterThanOrEqual(
      first.updatedAt?.getTime() ?? Number.NaN,
    )
    expect(await store.read(['mailer'], { signal })).toStrictEqual(new Map([['mailer', second]]))
  })

  it('refuses a revision that is not the one stored, and changes nothing', async () => {
    const first = await store.write('mailer', { enabled: false, reason, ifRevision: null })

    const second = await store.write('mailer', {
      enabled: true,
      reason,
      ifRevision: first.revision,
    })

    for (const ifRevision of [null, first.revision, randomUUID(), 'not a uuid', '']) {
      const refused = store.write('mailer', { enabled: false, reason: 'late', ifRevision })

      await expect(refused).rejects.toBeInstanceOf(OutboxError)
      await expect(refused).rejects.toMatchObject(conflict)
    }

    expect(await store.read(['mailer'], { signal })).toStrictEqual(new Map([['mailer', second]]))

    // A switch nobody touched has no revision to match.
    for (const ifRevision of [first.revision, 'not a uuid']) {
      await expect(store.write('crm', { enabled: true, reason, ifRevision })).rejects.toMatchObject(
        conflict,
      )
    }

    expect(await store.read(['crm'], { signal })).toStrictEqual(new Map([['crm', 'default']]))
  })

  it('lets one operator through when several write from the same revision', async () => {
    const race = async (ifRevision: string | null | undefined) => {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, index) =>
          store.write('mailer', { enabled: false, reason: String(index), ifRevision }),
        ),
      )

      const refused = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      )

      expect(refused).toHaveLength(4)

      for (const error of refused) {
        expect(error).toMatchObject(conflict)
      }

      return results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
    }

    const [created] = await race(null)
    const [changed] = await race(created?.revision)

    expect(await store.read(['mailer'], { signal })).toStrictEqual(new Map([['mailer', changed]]))
  })

  it('has the keys of its switches', () => {
    expectTypeOf(store).toEqualTypeOf<WritableSwitchStore<Key>>()
    expectTypeOf(createLucidSwitchStore({ db })).toEqualTypeOf<WritableSwitchStore>()
  })
})

describe.each(VARIANTS)('the switches over $name', (variant) => {
  const outbox = testOutbox(variant)
  const { adapter, db, options, schemaName } = outbox

  const registry = defineTasks(catalog)({
    mail: { switch: 'mailer', handler: async () => taskDone() },
    sync: { switch: 'crm', handler: async () => taskDone() },
    job: { switch: false, handler: async () => taskDone() },
  })

  const switches = new OutboxSwitches<Key, true>({
    definitions,
    registry,
    store: createLucidSwitchStore({ ...options, db: variant.client(db) }),
    notify: () => adapter.notify(schemaName, undefined, SWITCHES_NOTIFY_PAYLOAD),
  })

  const { newWorker, overview, service, worker } = outbox.services(registry, { switches })

  const recordAll = () =>
    service.recordMany(
      (['mail', 'sync', 'job'] as const).map((kind) => ({ kind, key: '1', createdBy: 'test' })),
    )

  /** The kinds of the tasks that ran. */
  const ran = async (): Promise<string[]> => {
    const rows = await outbox.taskRows()

    return rows.flatMap((row) => (row.state === 'DONE' ? [row.kind] : [])).toSorted()
  }

  const hasRun = async (kind: string) => {
    const kinds = await ran()

    return kinds.includes(kind)
  }

  beforeAll(outbox.open)

  beforeEach(async () => {
    await outbox.clear()
    await db.raw('truncate ??.outbox_switch', [schemaName])
  })

  afterAll(outbox.close)

  it('follow their defaults until an operator changes them, and again once reset', async () => {
    expect(await switches.list()).toMatchObject([
      { key: 'mailer', enabled: true, overridden: false, revision: null, source: 'database' },
      { key: 'crm', enabled: false, overridden: false, revision: null, writable: true },
    ])

    const disabled = await switches.disable('mailer', { reason, actorId: 'ada', ifRevision: null })

    expect(disabled).toMatchObject({ enabled: false, override: false, reason, actorId: 'ada' })
    expect(await switches.get('mailer')).toStrictEqual(disabled)

    await switches.enable('crm', { reason: 'launch' })

    expect(await switches.isEnabled('crm')).toBeTruthy()

    await expect(
      switches.reset('mailer', { reason: 'over', ifRevision: randomUUID() }),
    ).rejects.toMatchObject(conflict)

    const reset = await switches.reset('mailer', {
      reason: 'over',
      ifRevision: disabled.revision,
    })

    expect(reset).toMatchObject({ enabled: true, overridden: false, override: null })
    expect(await switches.get('mailer')).toStrictEqual(reset)
    // The row of a reset switch stays, so whoever saw none is late.
    await expect(switches.disable('mailer', { reason, ifRevision: null })).rejects.toMatchObject(
      conflict,
    )
  })

  it('go back to their default when `until` is over', async () => {
    const ends = new Date(Date.now() + HOUR_MS)

    await switches.disable('mailer', { reason, until: ends })

    expect(await switches.get('mailer')).toMatchObject({ enabled: false, until: ends })
    expect(await switches.get('mailer', { now: ends })).toMatchObject({
      enabled: true,
      overridden: false,
      until: null,
      reason,
    })
  })

  it('hold the tasks of their kinds, as the overview tells', async () => {
    await switches.disable('mailer', { reason })
    await recordAll()

    expect(await worker.processDue()).toBe(1)
    expect(await ran()).toStrictEqual(['job'])

    const report = await overview.overview()

    expect(report.totals).toMatchObject({ held: 2 })
    expect(report.switches).toMatchObject([
      { key: 'mailer', state: 'disabled', reason, kinds: ['mail'], held: 1 },
      { key: 'crm', state: 'disabled', reason: null, kinds: ['sync'], held: 1 },
    ])

    await switches.enable('mailer', { reason: 'fixed' })
    await switches.enable('crm', { reason: 'launch' })

    expect(await worker.processDue()).toBe(2)
    expect(await ran()).toStrictEqual(['job', 'mail', 'sync'])
  })

  it('are unavailable while their table cannot be read, and nothing is guessed', async () => {
    const broken = new OutboxSwitches({
      definitions,
      store: createLucidSwitchStore({ ...options, db, tableNames: { switches: 'no_such_table' } }),
    })

    const unavailable = { code: 'E_SWITCH_UNAVAILABLE', status: 503 }
    const without = outbox.services(registry, { switches: broken })

    await recordAll()

    await expect(broken.isEnabled('mailer')).rejects.toMatchObject(unavailable)
    await expect(without.worker.processDue()).rejects.toMatchObject(unavailable)
    expect(await without.worker.processDue({ kinds: ['job'] })).toBe(1)
    expect(await ran()).toStrictEqual(['job'])

    const report = await without.overview.overview()

    expect(report.switches).toMatchObject([
      { key: 'mailer', enabled: null, state: 'unavailable' },
      { key: 'crm', enabled: null, state: 'unavailable' },
    ])
  })

  it('wake a polling worker with NOTIFY as soon as one changes', async () => {
    await switches.disable('mailer', { reason })

    // Without the notification, the worker would trust what it read for an hour.
    const polling = newWorker({
      options: { notifyChannel: schemaName, pollIntervalMs: MINUTE_MS, switchCacheMs: HOUR_MS },
      listenUrl: DATABASE_URL,
    })

    const notify = vi.spyOn(adapter, 'notify')

    polling.start()

    try {
      await until(async () => {
        const { rows } = await db.raw(
          `select 1 from pg_stat_activity where query = ? and state = 'idle'`,
          [`listen "${schemaName}"`],
        )

        return rows.length > 0
      }, 'the LISTEN connection')

      await recordAll()
      await until(() => hasRun('job'), 'the kind without a switch')

      expect(await ran()).toStrictEqual(['job'])

      await switches.enable('mailer', { reason: 'fixed' })
      await until(() => hasRun('mail'), 'the held task')

      expect(notify).toHaveBeenLastCalledWith(schemaName, undefined, SWITCHES_NOTIFY_PAYLOAD)
      expect(await ran()).toStrictEqual(['job', 'mail'])
    } finally {
      notify.mockRestore()
      await polling.stop()
    }
  })
})
