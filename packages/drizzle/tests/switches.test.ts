import { randomUUID } from 'node:crypto'
import {
  defineSwitches,
  defineTasks,
  isWritableSwitchStore,
  OutboxSwitches,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
} from '@adonis-outbox/core'
import type { SwitchKey } from '@adonis-outbox/core'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, test, vi } from 'vite-plus/test'
import { createDrizzleSwitchStore, createOutboxSchema } from '../src/index.js'
import { DATABASE_URL, HOUR_MS, MINUTE_MS, until, useDatabase, useOutbox } from './support.js'

const by = { createdBy: 'test' }
const reason = 'The provider is down.'
const conflict = { code: 'E_SWITCH_CONFLICT', status: 409 }

const catalog = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled' },
})

type Key = SwitchKey<typeof catalog>

const done = async () => taskDone()

const registry = defineTasks(catalog)({
  mail: { switch: 'mailer', handler: done },
  contact: { switch: 'crm', handler: done },
  purge: { switch: false, handler: done },
})

const schema = createOutboxSchema()
const database = useDatabase({ schema, tables: ['outbox_switch'] })
const { adapter, only, outbox, rows } = useOutbox(database, { schema })
const { channel, db } = database
const store = createDrizzleSwitchStore<Key>({ db, schema })

const switches = new OutboxSwitches<Key>({
  ...catalog,
  registry,
  store,
  notify: () => adapter.notify(channel, undefined, SWITCHES_NOTIFY_PAYLOAD),
})

const read = async (...keys: Key[]) => {
  const values = await store.read(keys, new AbortController())

  return [...values]
}

const stored = () => db.select().from(schema.switches).orderBy(schema.switches.key)

/** Ten operators change `mailer` at once, all from the same revision. Answers with the new one. */
const race = async (ifRevision: string | null) => {
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, index) =>
      store.write('mailer', { enabled: false, reason, actorId: `user:${index}`, ifRevision }),
    ),
  )

  const [winner, ...others] = results.filter((result) => result.status === 'fulfilled')
  const refused = results.filter((result) => result.status === 'rejected')

  expect(others).toStrictEqual([])
  expect(refused).toHaveLength(9)
  expect(refused.every((result) => result.reason.code === conflict.code)).toBeTruthy()
  await expect(read('mailer')).resolves.toStrictEqual([['mailer', winner?.value]])

  return winner?.value.revision ?? null
}

describe('the store', () => {
  test('answers `default` for a switch nobody touched', async () => {
    expect(store.source).toBe('database')
    expect(isWritableSwitchStore(store)).toBeTruthy()

    const record = await store.write('crm', { enabled: true, reason })

    await expect(read('mailer', 'crm')).resolves.toStrictEqual([
      ['mailer', 'default'],
      ['crm', record],
    ])
    await expect(read()).resolves.toStrictEqual([])
  })

  test('asks nothing of the database once nobody waits', async () => {
    const select = vi.spyOn(db, 'select')

    try {
      await expect(
        store.read(['mailer'], { signal: AbortSignal.abort(new Error('too late')) }),
      ).rejects.toThrow('too late')
      expect(select).not.toHaveBeenCalled()
    } finally {
      select.mockRestore()
    }
  })

  test('writes every field, dates it, and answers with what is stored', async () => {
    const end = new Date('2999-01-02T03:04:05.678Z')
    const before = Date.now()

    const first = await store.write('mailer', {
      enabled: false,
      reason,
      actorId: 'user:1',
      until: end,
    })

    expect(first).toStrictEqual({
      enabled: false,
      until: end,
      reason,
      actorId: 'user:1',
      updatedAt: expect.any(Date),
      revision: expect.any(String),
    })
    // The clock of Postgres, which is not quite the one here.
    expect(Math.abs((first.updatedAt?.getTime() ?? 0) - before)).toBeLessThan(MINUTE_MS)

    // The last write wins, and leaves nothing of the one before.
    const second = await store.write('mailer', { enabled: true, reason: 'Back.' })

    expect(second).toMatchObject({ enabled: true, until: null, reason: 'Back.', actorId: null })
    expect(second.revision).not.toBe(first.revision)
    expect(second.updatedAt?.getTime()).toBeGreaterThanOrEqual(first.updatedAt?.getTime() ?? 0)
    await expect(stored()).resolves.toStrictEqual([{ key: 'mailer', ...second }])
  })

  test('expects no record with a null revision', async () => {
    const first = await store.write('mailer', { enabled: false, reason, ifRevision: null })

    await expect(
      store.write('mailer', { enabled: true, reason, ifRevision: null }),
    ).rejects.toMatchObject({ ...conflict, message: expect.stringContaining('mailer') })
    await expect(read('mailer')).resolves.toStrictEqual([['mailer', first]])
  })

  test('expects the revision it is given, and gives another', async () => {
    const first = await store.write('mailer', { enabled: false, reason, actorId: 'user:1' })
    const other = await store.write('crm', { enabled: true, reason })

    const second = await store.write('mailer', {
      enabled: null,
      reason: 'Back.',
      ifRevision: first.revision,
    })

    expect(second).toMatchObject({ enabled: null, reason: 'Back.', actorId: null })
    expect(second.revision).not.toBe(first.revision)

    for (const ifRevision of [first.revision, other.revision]) {
      await expect(
        store.write('mailer', { enabled: false, reason, ifRevision }),
      ).rejects.toMatchObject(conflict)
    }

    await expect(read('mailer', 'crm')).resolves.toStrictEqual([
      ['mailer', second],
      ['crm', other],
    ])
  })

  test.each(['', 'old', '7', `${randomUUID()}0`, `${randomUUID()}\n`, "' or 1=1 --", '\0'])(
    'takes %j, which is no revision, for a stale one',
    async (ifRevision) => {
      await store.write('mailer', { enabled: false, reason })

      await expect(
        store.write('mailer', { enabled: true, reason, ifRevision }),
      ).rejects.toMatchObject(conflict)
      await expect(read('mailer')).resolves.toMatchObject([['mailer', { enabled: false }]])
    },
  )

  test('never creates a record that was expected to be there', async () => {
    await expect(
      store.write('mailer', { enabled: false, reason, ifRevision: randomUUID() }),
    ).rejects.toMatchObject(conflict)
    await expect(stored()).resolves.toStrictEqual([])
  })

  test('lets one operator through when many change the same record at once', async () => {
    const revision = await race(null)

    await expect(race(revision)).resolves.not.toBe(revision)
  })

  test('uses the table name it is given', async () => {
    const renamed = createOutboxSchema({ tableNames: { switches: 'flag' } })
    const other = createDrizzleSwitchStore({ db, schema: renamed })

    await db.execute(sql`create table flag (like outbox_switch including all)`)

    const first = await other.write('mailer', { enabled: false, reason })

    await other.write('mailer', { enabled: true, reason, ifRevision: first.revision })

    await expect(db.select().from(renamed.switches)).resolves.toMatchObject([
      { key: 'mailer', enabled: true },
    ])
    await expect(stored()).resolves.toStrictEqual([])
  })
})

describe('the switches', () => {
  test('are enabled, disabled and reset', async () => {
    await expect(switches.list()).resolves.toMatchObject([
      { key: 'mailer', enabled: true, overridden: false, source: 'database', writable: true },
      { key: 'crm', enabled: false, overridden: false, revision: null },
    ])

    const disabled = await switches.disable('mailer', { reason, actorId: 'user:1' })

    expect(disabled).toMatchObject({ enabled: false, overridden: true, reason, actorId: 'user:1' })
    await expect(switches.get('mailer')).resolves.toStrictEqual(disabled)
    await expect(switches.enable('crm', { reason })).resolves.toMatchObject({ enabled: true })

    const reset = await switches.reset('mailer', {
      reason: 'Back.',
      actorId: 'user:2',
      ifRevision: disabled.revision,
    })

    expect(reset).toMatchObject({
      enabled: true,
      overridden: false,
      override: null,
      reason: 'Back.',
      actorId: 'user:2',
      updatedAt: expect.any(Date),
    })
    expect(reset.revision).not.toBe(disabled.revision)
    await expect(switches.get('mailer')).resolves.toStrictEqual(reset)
    await expect(stored()).resolves.toMatchObject([
      { key: 'crm', enabled: true },
      { key: 'mailer', enabled: null, reason: 'Back.', actorId: 'user:2' },
    ])

    await expect(
      switches.disable('mailer', { reason, ifRevision: disabled.revision }),
    ).rejects.toMatchObject(conflict)
  })

  test('hold a kind until their override ends by itself', async () => {
    const { overview, service, worker } = outbox(registry, { switches })
    const end = new Date(Date.now() + HOUR_MS)

    await switches.disable('mailer', { reason, until: end })
    await service.record({ ...by, kind: 'mail', key: '1' })

    await expect(worker.processDue()).resolves.toBe(0)
    await expect(only()).resolves.toMatchObject({ state: 'QUEUED', runs: 0 })

    const report = await overview.overview()

    expect(report).toMatchObject({ totals: { held: 1, queued: 0 } })
    expect(report.switches).toMatchObject([
      { key: 'mailer', state: 'disabled', reason, until: end, kinds: ['mail'], source: 'database' },
      { key: 'crm', state: 'disabled', overridden: false, kinds: ['contact'] },
    ])

    await expect(switches.get('mailer', { now: end })).resolves.toMatchObject({
      enabled: true,
      overridden: false,
      until: null,
      reason,
    })
    await expect(worker.processDue({ now: end })).resolves.toBe(1)
    await expect(only()).resolves.toMatchObject({ state: 'DONE' })
  })

  test('fail as unavailable while their table cannot be read', async () => {
    const missing = createOutboxSchema({ tableNames: { switches: 'nowhere' } })

    const broken = new OutboxSwitches<Key>({
      ...catalog,
      store: createDrizzleSwitchStore({ db, schema: missing }),
    })

    const { service, worker } = outbox(registry, { switches: broken })

    await service.record({ ...by, kind: 'mail', key: '1' })
    await service.record({ ...by, kind: 'purge', key: '1' })

    await expect(broken.list()).rejects.toMatchObject({ code: 'E_SWITCH_UNAVAILABLE' })
    await expect(worker.processDue({ kinds: ['purge'] })).resolves.toBe(1)
    await expect(worker.processDue()).rejects.toMatchObject({ code: 'E_SWITCH_UNAVAILABLE' })
  })
})

const isListening = async () => {
  const { rows: found } = await database.pool.query(
    'select 1 from pg_stat_activity where query ilike $1',
    [`listen %${channel}%`],
  )

  return found.length > 0
}

const stateOf = async (kind: string, key: string) => {
  const all = await rows()

  return all.find((task) => task.kind === kind && task.key === key)?.state
}

const isDone = (kind: string, key: string) => async () => (await stateOf(kind, key)) === 'DONE'

test('a change reaches a listening worker at once, by its payload alone', async () => {
  const { service, worker } = outbox(registry, {
    switches,
    listenUrl: DATABASE_URL,
    // Neither a poll nor the end of the cache can explain what the worker does.
    options: { pollIntervalMs: 10 * MINUTE_MS, switchCacheMs: 10 * MINUTE_MS },
  })

  const record = (kind: 'mail' | 'purge', key: string) => service.record({ ...by, kind, key })

  /** Records a mail, then a task that no switch holds: once that one ran, the mail had its chance. */
  const isHeld = async (key: string) => {
    await record('mail', key)
    await record('purge', key)
    await until(isDone('purge', key), `the worker to pass over mail ${key}`)

    return (await stateOf('mail', key)) === 'QUEUED'
  }

  await switches.disable('mailer', { reason })
  worker.start()
  await until(isListening, 'the LISTEN connection')

  await expect(isHeld('1')).resolves.toBeTruthy()

  await switches.enable('mailer', { reason: 'Back.' })
  await until(isDone('mail', '1'), 'the held mail')
  await switches.disable('mailer', { reason })

  await expect(isHeld('2')).resolves.toBeTruthy()

  // Straight in the store, nobody is told: a recorded task wakes the worker without its payload.
  await store.write('mailer', { enabled: true, reason: 'Back.' })

  await expect(isHeld('3')).resolves.toBeTruthy()

  await switches.refresh()
  await until(isDone('mail', '2'), 'the second mail')
  await until(isDone('mail', '3'), 'the third mail')
})

describe('a schema without the table', () => {
  const { switches: _switches, ...earlier } = createOutboxSchema()
  const plain = useDatabase({ schema: earlier })
  const { only: onlyPlain, outbox: plainOutbox } = useOutbox(plain, { schema: earlier })

  test('runs an outbox that has no switches', async () => {
    const { overview, service, worker } = plainOutbox(defineTasks()({ mail: { handler: done } }))
    const { id } = await service.record({ ...by, kind: 'mail', key: '1' })

    await expect(worker.processDue()).resolves.toBe(1)
    await expect(onlyPlain()).resolves.toMatchObject({ id, state: 'DONE' })
    await expect(overview.overview()).resolves.toMatchObject({ switches: [], totals: { held: 0 } })

    const { rows: found } = await plain.pool.query(
      `select to_regclass('outbox_task') is not null as tasks,
         to_regclass('outbox_switch') is null as missing`,
    )

    expect(found).toStrictEqual([{ tasks: true, missing: true }])
  })
})

test('a record keeps the defaults of its table when it is written by hand', async () => {
  await db.insert(schema.switches).values({ key: 'mailer', enabled: false, reason })

  const [row] = await db.select().from(schema.switches).where(eq(schema.switches.key, 'mailer'))

  expect(row).toMatchObject({ until: null, actorId: null, updatedAt: expect.any(Date) })
  await expect(
    switches.enable('mailer', { reason, ifRevision: row?.revision }),
  ).resolves.toMatchObject({ enabled: true })
})
