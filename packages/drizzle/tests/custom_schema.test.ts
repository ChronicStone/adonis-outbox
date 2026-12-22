import { randomUUID } from 'node:crypto'
import { defineTasks, taskDone, taskFail, unchecked } from '@adonis-outbox/core'
import { eq, sql } from 'drizzle-orm'
import { boolean, index, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { describe, expect, expectTypeOf, test } from 'vite-plus/test'
import { createDrizzleAdapter, createOutboxSchema, generateDrizzleOutboxSql } from '../src/index.js'
import type { InferOutboxExtraColumns } from '../src/index.js'
import { HOUR_MS, useDatabase, useOutbox } from './support.js'
import type { TestTx } from './support.js'

/*
 * The task tables an application already had, created here by its own SQL and not by ours: what the
 * package must run on without rebuilding them. The one change is `task_worker.lanes`, which such an
 * application kept in a `builder` flag. `docs/existing-schema.md` is the guide.
 */

const EXISTING_SQL = `
  create type task_state as enum ('QUEUED', 'RUNNING', 'DONE', 'SKIPPED', 'FAILED', 'CANCELLED');
  create type task_attempt_outcome as enum
    ('DONE', 'AGAIN', 'RETRY', 'WAIT', 'SKIP', 'FAIL', 'LEASE_LOST', 'REQUEUED', 'CANCELLED');
  create table organization (id uuid primary key);
  create table site (id uuid primary key);
  create table "user" (id text primary key);
  create table task (
    id uuid primary key default uuidv7(),
    kind text not null,
    key text not null,
    state task_state not null default 'QUEUED',
    standing boolean not null default false,
    "orgId" uuid references organization (id) on delete set null,
    "siteId" uuid references site (id) on delete set null,
    "subjectType" text,
    "subjectId" text,
    "serialKey" text,
    "runAt" timestamptz not null default now(),
    attempts integer not null default 0,
    runs integer not null default 0,
    "consecutiveFailures" integer not null default 0,
    "claimToken" uuid,
    "leaseUntil" timestamptz,
    "workerId" text,
    dirty boolean not null default false,
    "waitReason" text,
    code text,
    payload jsonb not null default '{}',
    result jsonb,
    "causedBy" text,
    "createdBy" text not null,
    "notifyUserId" text references "user" (id) on delete set null,
    "traceId" text,
    "lastRunAt" timestamptz,
    "lastOkAt" timestamptz,
    "createdAt" timestamptz not null default now(),
    "updatedAt" timestamptz not null default now(),
    "settledAt" timestamptz
  );
  create unique index task_live_key_unique on task (kind, key)
    where state in ('QUEUED', 'RUNNING');
  create unique index task_running_serial_unique on task ("serialKey")
    where state = 'RUNNING' and "serialKey" is not null;
  create index task_due_idx on task ("runAt", id) where state = 'QUEUED';
  create index task_lease_idx on task ("leaseUntil") where state = 'RUNNING';
  create index task_kind_state_idx on task (kind, state);
  create index task_kind_key_created_idx on task (kind, key, "createdAt");
  create index task_org_created_idx on task ("orgId", "createdAt");
  create index task_created_id_idx on task ("createdAt", id);
  create index task_updated_id_text_idx on task ("updatedAt", (id::text));
  create index task_site_created_idx on task ("siteId", "createdAt");
  create index task_subject_idx on task ("subjectType", "subjectId");
  create index task_settled_idx on task (state, "settledAt");
  create table task_attempt (
    id uuid primary key default uuidv7(),
    "taskId" uuid not null references task (id) on delete cascade,
    number integer not null,
    outcome task_attempt_outcome not null,
    code text,
    error text,
    result jsonb,
    "workerId" text,
    "actorUserId" text references "user" (id) on delete set null,
    reason text,
    "traceId" text,
    "startedAt" timestamptz not null,
    "endedAt" timestamptz not null
  );
  create index task_attempt_task_started_idx on task_attempt ("taskId", "startedAt");
  create index task_attempt_ended_task_outcome_idx on task_attempt ("endedAt", "taskId", outcome);
  create table task_worker (
    id text primary key,
    "startedAt" timestamptz not null default now(),
    "seenAt" timestamptz not null default now(),
    builder boolean not null default false
  );
  create index task_worker_seen_idx on task_worker ("seenAt");
`

const LANES_SQL = `alter table task_worker add column lanes text[] not null default '{}'`

/** For the time of a rolling deploy: old workers only know the flag, new ones only the lanes. */
const LANES_SYNC_SQL = `
  create function task_worker_sync_lanes() returns trigger language plpgsql as $$
  begin
    if 'builds' = any (new.lanes) then
      new.builder := true;
    elsif new.builder then
      new.lanes := array_append(new.lanes, 'builds');
    end if;

    return new;
  end
  $$;
  create trigger task_worker_sync_lanes before insert or update on task_worker
    for each row execute function task_worker_sync_lanes()
`

const organizations = pgTable('organization', { id: uuid().primaryKey() })
const sites = pgTable('site', { id: uuid().primaryKey() })
const users = pgTable('user', { id: text().primaryKey() })

const extraTaskColumns = {
  orgId: uuid().references(() => organizations.id, { onDelete: 'set null' }),
  siteId: uuid().references(() => sites.id, { onDelete: 'set null' }),
  notifyUserId: text().references(() => users.id, { onDelete: 'set null' }),
} as const

const actorUserId = () => text().references(() => users.id, { onDelete: 'set null' })

const names = {
  tableNames: { tasks: 'task', attempts: 'task_attempt', workers: 'task_worker' },
  enumNames: { state: 'task_state', outcome: 'task_attempt_outcome' },
  idDefault: sql`uuidv7()`,
} as const

const schema = createOutboxSchema({
  ...names,
  actorColumnName: 'actorUserId',
  extraTaskColumns,
  extraTaskIndexes: (table) => [
    index('task_org_created_idx').on(table.orgId, table.createdAt),
    index('task_site_created_idx').on(table.siteId, table.createdAt),
    index('task_updated_id_text_idx').on(table.updatedAt, sql`(${table.id}::text)`),
  ],
  extraAttemptColumns: { actorUserId: actorUserId() },
  extraWorkerColumns: { builder: boolean().notNull().default(false) },
})

const database = useDatabase({
  schema,
  create: `${EXISTING_SQL}; ${LANES_SQL}; ${LANES_SYNC_SQL}`,
  tables: ['organization', 'site', 'user'],
})

const { adapter, attempts, only, outbox, rows } = useOutbox(database, {
  schema,
  conflictMergeColumns: ['notifyUserId'],
})

const { db } = database

const registry = defineTasks<'mailer', TestTx, InferOutboxExtraColumns<typeof schema>>()({
  'invoices.send': {
    internal: true,
    payload: unchecked<{ to: string }>(),
    handler: async (task) => {
      expectTypeOf(task.payload.to).toEqualTypeOf<string>()

      return task.payload.to === '' ? taskFail({ code: 'NO_ADDRESS' }) : taskDone()
    },
  },
})

const invoice = (key: string, to = 'ann@example.test') => ({
  kind: 'invoices.send' as const,
  key,
  createdBy: 'test',
  payload: { to },
})

/** What Postgres holds in the current schema: columns, constraints and indexes, by name. */
const describeTables = async (within: string) => {
  const columns = await database.pool.query(
    `select table_name, column_name, data_type, udt_name, is_nullable, column_default
     from information_schema.columns
     where table_schema = $1 and table_name like 'task%' order by 1, 2`,
    [within],
  )

  const indexes = await database.pool.query(
    `select indexname, indexdef from pg_indexes
     where schemaname = $1 and tablename like 'task%' order by 1`,
    [within],
  )

  const foreignKeys = await database.pool.query(
    `select conrelid::regclass::text as "table", pg_get_constraintdef(oid) as definition
     from pg_constraint where contype = 'f' and connamespace = $1::regnamespace order by 1, 2`,
    [within],
  )

  const text_ = JSON.stringify([columns.rows, indexes.rows, foreignKeys.rows])

  return JSON.parse(text_.replaceAll(`${within}.`, ''))
}

describe('the existing tables of an application', () => {
  test('are the ones the schema describes, down to each index', async () => {
    const other = `${database.channel}_ours`
    const client = await database.pool.connect()

    try {
      await client.query('begin')
      await client.query(`create schema ${other}`)
      await client.query(`set local search_path = ${other}`)
      await client.query(`
        create table organization (id uuid primary key);
        create table site (id uuid primary key);
        create table "user" (id text primary key);
        ${generateDrizzleOutboxSql(schema)}`)
      await client.query('commit')

      const [ours, theirs] = [await describeTables(other), await describeTables(database.channel)]

      expect(ours).toStrictEqual(theirs)
      expect(ours[0]).toHaveLength(31 + 13 + 5)
    } finally {
      await client.query(`drop schema if exists ${other} cascade`)
      client.release()
    }
  })

  test('keep the application columns of a task from its record to its handler', async () => {
    const { service, worker } = outbox(registry)
    const orgId = randomUUID()
    const siteId = randomUUID()

    await db.insert(organizations).values({ id: orgId })
    await db.insert(sites).values({ id: siteId })
    await db.insert(users).values([{ id: 'ann' }, { id: 'bob' }])

    const { id } = await service.record({
      ...invoice('1'),
      orgId,
      siteId,
      notifyUserId: 'ann',
    })

    // The ids are UUIDs of version 7, as every other table of the application.
    expect(id[14]).toBe('7')
    await expect(only()).resolves.toMatchObject({ orgId, siteId, notifyUserId: 'ann' })

    // Nobody to notify this time: whoever asked first still hears of it.
    await service.record({ ...invoice('1', 'new@example.test'), notifyUserId: null })

    await expect(only()).resolves.toMatchObject({
      orgId,
      notifyUserId: 'ann',
      payload: { to: 'new@example.test' },
    })

    // Someone else asked: they are the one to tell. The organization is not a merged column.
    await service.record({ ...invoice('1'), notifyUserId: 'bob', orgId: null })

    await expect(only()).resolves.toMatchObject({ orgId, notifyUserId: 'bob' })

    await worker.processDue()

    const done = await service.getTask(id)

    expectTypeOf(done.orgId).toEqualTypeOf<string | null>()

    expect(done).toMatchObject({ state: 'DONE', orgId })

    await db.delete(organizations).where(eq(organizations.id, orgId))

    await expect(only()).resolves.toMatchObject({ id, orgId: null })
  })

  test('release by organization and site', async () => {
    const { service } = outbox(registry)
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()]
    const site = randomUUID()
    const now = new Date()

    await db.insert(organizations).values([first, second, third].map((id) => ({ id })))
    await db.insert(sites).values({ id: site })

    for (const [key, orgId, siteId] of [
      ['1', first, site],
      ['2', second, null],
      ['3', third, site],
    ] as const) {
      await service.record({
        ...invoice(key),
        orgId,
        siteId,
        runAt: new Date(now.getTime() + HOUR_MS),
      })
    }

    await db.update(schema.tasks).set({ waitReason: 'NO_CREDIT' })

    await expect(
      service.release({
        kind: 'invoices.send',
        extraFilters: { orgId: [first, second], siteId: site },
      }),
    ).resolves.toBe(1)
    await expect(
      service.release({ kind: 'invoices.send', extraFilters: { orgId: second } }),
    ).resolves.toBe(1)

    const stored = await rows()
    const released = stored.filter((task) => task.waitReason === null)

    expect(released.map((task) => task.key)).toStrictEqual(['1', '2'])
  })

  test('file the operator in their own column, with its foreign key', async () => {
    const { service, worker } = outbox(registry)

    await db.insert(users).values({ id: 'ann' })

    const { id } = await service.record(invoice('1', ''))

    await worker.processDue()
    await service.requeue({ taskId: id, reason: 'address added', actorId: 'ann' })

    await expect(attempts()).resolves.toMatchObject([
      { outcome: 'FAIL', code: 'NO_ADDRESS', actorId: null },
      { outcome: 'REQUEUED', actorId: 'ann', reason: 'address added' },
    ])

    const { rows: stored } = await database.pool.query(
      `select "actorUserId" from task_attempt where outcome = 'REQUEUED'`,
    )

    expect(stored).toStrictEqual([{ actorUserId: 'ann' }])
    await expect(
      service.cancel({ taskId: id, reason: 'nobody', actorId: 'unknown' }),
    ).rejects.toThrow(/Failed query/u)
    await expect(only()).resolves.toMatchObject({ state: 'QUEUED' })
  })

  test('work with the actor column named on the adapter alone', async () => {
    // The default `actorId` is then in the Drizzle table and not in Postgres: it is never read.
    const loose = createOutboxSchema({
      ...names,
      extraTaskColumns,
      extraAttemptColumns: { actorUserId: actorUserId() },
    })

    const named = createDrizzleAdapter({ db, schema: loose, actorColumn: 'actorUserId' })
    const { service, worker } = outbox(registry)
    const { id } = await service.record(invoice('1', ''))

    await worker.processDue()
    await db.insert(users).values({ id: 'ann' })

    const now = new Date()

    await named.transaction((tx) =>
      named.insertAttempts(tx, [
        {
          taskId: id,
          number: 1,
          outcome: 'CANCELLED',
          code: null,
          error: null,
          result: null,
          workerId: null,
          actorId: 'ann',
          reason: null,
          traceId: null,
          startedAt: now,
          endedAt: now,
        },
      ]),
    )
    await named.transaction((tx) => named.insertAttempts(tx, []))

    const filed = await named.findAttempts({ taskId: id, limit: 5 })

    expect(filed.map((attempt) => attempt.actorId).toSorted()).toStrictEqual(['ann', null])
  })

  test('show old and new workers to each other during a rolling deploy', async () => {
    const now = new Date()
    const online = { lane: 'builds', seenAfter: new Date(now.getTime() - HOUR_MS) }

    // What an old worker writes, again and again. It has never heard of `lanes`.
    const oldWorker = async (id: string, builder: boolean) => {
      await database.pool.query(
        `insert into task_worker (id, "seenAt", builder) values ($1, $2, $3)
         on conflict (id) do update set "seenAt" = excluded."seenAt", builder = excluded.builder`,
        [id, now, builder],
      )
    }

    await oldWorker('old jobs', false)

    await expect(adapter.hasWorker(online)).resolves.toBeFalsy()

    await oldWorker('old builder', true)
    await oldWorker('old builder', true)

    await expect(adapter.hasWorker(online)).resolves.toBeTruthy()

    await adapter.saveWorker({ id: 'new builder', lanes: ['builds'], now })
    await adapter.saveWorker({ id: 'new builder', lanes: ['builds'], now })
    await adapter.saveWorker({ id: 'new jobs', lanes: ['jobs'], now })

    const { rows: workers } = await database.pool.query(
      'select id, builder, lanes from task_worker order by id',
    )

    expect(workers).toStrictEqual([
      { id: 'new builder', builder: true, lanes: ['builds'] },
      { id: 'new jobs', builder: false, lanes: ['jobs'] },
      { id: 'old builder', builder: true, lanes: ['builds'] },
      { id: 'old jobs', builder: false, lanes: [] },
    ])
  })

  test('refuse to record a column the table does not have', async () => {
    const extra: any = { state: 'DONE' }

    await expect(
      adapter.insertTasks({
        records: [
          {
            ...invoice('1'),
            runAt: new Date(),
            subjectType: null,
            subjectId: null,
            serialKey: null,
            causedBy: null,
            traceId: null,
            extra,
          },
        ],
        stickyPayloadKeys: [],
        now: new Date(),
      }),
    ).rejects.toThrow('The outbox schema has no column state in `tasks`.')
    await expect(rows()).resolves.toStrictEqual([])
  })
})
