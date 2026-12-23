import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createOutboxTables, dropOutboxTables, generateOutboxSql } from '../src/index.js'
import type { LucidOutboxSchemaOptions } from '../src/index.js'
import { FakeLucidDatabase, testDatabase } from './support.js'

const { close, db, open, schemaName } = testDatabase()

const names = async (query: string): Promise<string[]> => {
  const { rows } = await db.raw(query, { schemaName })

  return rows.map((row: { name: string }) => row.name)
}

const tables = () =>
  names(`select tablename as name from pg_tables where schemaname = :schemaName order by 1`)

const enums = () =>
  names(
    `select t.typname as name from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = :schemaName and t.typtype = 'e' order by 1`,
  )

const columns = (table: string) =>
  names(
    `select column_name as name from information_schema.columns
     where table_schema = :schemaName and table_name = '${table}' order by ordinal_position`,
  )

const indexes = async (table: string): Promise<Record<string, string>> => {
  const { rows } = await db.raw(
    'select indexname, indexdef from pg_indexes where schemaname = ? and tablename = ?',
    [schemaName, table],
  )

  return Object.fromEntries(
    rows.map((row: { indexname: string; indexdef: string }) => [
      row.indexname,
      row.indexdef.replaceAll(`${schemaName}.`, ''),
    ]),
  )
}

beforeAll(open)

beforeEach(async () => {
  await db.raw('drop schema ?? cascade', [schemaName])
  await db.raw('create schema ??', [schemaName])
})

afterAll(close)

describe(createOutboxTables, () => {
  it('creates the enums, the tables and every index', async () => {
    await createOutboxTables(db, { schemaName })

    expect(await enums()).toStrictEqual(['outbox_task_attempt_outcome', 'outbox_task_state'])
    expect(await tables()).toStrictEqual([
      'outbox_inbox',
      'outbox_switch',
      'outbox_task',
      'outbox_task_attempt',
      'outbox_worker',
    ])
    expect(await columns('outbox_task')).toStrictEqual([
      'id',
      'kind',
      'key',
      'state',
      'standing',
      'subject_type',
      'subject_id',
      'serial_key',
      'run_at',
      'attempts',
      'runs',
      'consecutive_failures',
      'claim_token',
      'lease_until',
      'worker_id',
      'dirty',
      'wait_reason',
      'code',
      'payload',
      'result',
      'caused_by',
      'created_by',
      'trace_id',
      'last_run_at',
      'last_ok_at',
      'created_at',
      'updated_at',
      'settled_at',
    ])
    expect(await indexes('outbox_task')).toStrictEqual({
      outbox_task_pkey: 'CREATE UNIQUE INDEX outbox_task_pkey ON outbox_task USING btree (id)',
      outbox_task_live_uidx:
        "CREATE UNIQUE INDEX outbox_task_live_uidx ON outbox_task USING btree (kind, key) WHERE (state = ANY (ARRAY['QUEUED'::outbox_task_state, 'RUNNING'::outbox_task_state]))",
      outbox_task_serial_uidx:
        "CREATE UNIQUE INDEX outbox_task_serial_uidx ON outbox_task USING btree (serial_key) WHERE ((state = 'RUNNING'::outbox_task_state) AND (serial_key IS NOT NULL))",
      outbox_task_due_idx:
        "CREATE INDEX outbox_task_due_idx ON outbox_task USING btree (run_at, id) WHERE (state = 'QUEUED'::outbox_task_state)",
      outbox_task_lease_idx:
        "CREATE INDEX outbox_task_lease_idx ON outbox_task USING btree (lease_until) WHERE (state = 'RUNNING'::outbox_task_state)",
      outbox_task_kind_state_idx:
        'CREATE INDEX outbox_task_kind_state_idx ON outbox_task USING btree (kind, state)',
      outbox_task_work_idx:
        'CREATE INDEX outbox_task_work_idx ON outbox_task USING btree (kind, key, created_at)',
      outbox_task_created_idx:
        'CREATE INDEX outbox_task_created_idx ON outbox_task USING btree (created_at, id)',
      outbox_task_subject_idx:
        'CREATE INDEX outbox_task_subject_idx ON outbox_task USING btree (subject_type, subject_id)',
      outbox_task_settled_idx:
        'CREATE INDEX outbox_task_settled_idx ON outbox_task USING btree (state, settled_at)',
    })
    expect(Object.keys(await indexes('outbox_task_attempt')).toSorted()).toStrictEqual([
      'outbox_task_attempt_ended_idx',
      'outbox_task_attempt_pkey',
      'outbox_task_attempt_task_idx',
    ])
    expect(Object.keys(await indexes('outbox_worker')).toSorted()).toStrictEqual([
      'outbox_worker_pkey',
      'outbox_worker_seen_idx',
    ])
    expect(await columns('outbox_inbox')).toStrictEqual(['consumer', 'message_id', 'processed_at'])
    expect(await indexes('outbox_inbox')).toStrictEqual({
      outbox_inbox_pkey:
        'CREATE UNIQUE INDEX outbox_inbox_pkey ON outbox_inbox USING btree (consumer, message_id)',
      outbox_inbox_processed_idx:
        'CREATE INDEX outbox_inbox_processed_idx ON outbox_inbox USING btree (processed_at)',
    })
    expect(await columns('outbox_switch')).toStrictEqual([
      'key',
      'enabled',
      'until',
      'reason',
      'actor_id',
      'updated_at',
      'revision',
    ])
  })

  it('adds the inbox and the switches to the tables an earlier version created', async () => {
    await createOutboxTables(db, { schemaName })
    await db.raw('drop table ??.outbox_inbox, ??.outbox_switch', [schemaName, schemaName])
    await db.raw(
      `insert into ??.outbox_task (kind, key, created_by) values ('kept', '1', 'test')`,
      [schemaName],
    )

    await createOutboxTables(db, { schemaName })

    const { rows } = await db.raw('select kind from ??.outbox_task', [schemaName])

    expect(rows).toStrictEqual([{ kind: 'kept' }])
    expect(await tables()).toStrictEqual(expect.arrayContaining(['outbox_inbox', 'outbox_switch']))
  })

  it('writes camelCase columns, other names and the extra columns when asked', async () => {
    const options: LucidOutboxSchemaOptions = {
      schemaName,
      columnNaming: 'camelCase',
      idDefaultSql: 'uuidv7()',
      tableNames: {
        tasks: 'task',
        attempts: 'task_attempt',
        workers: 'task_worker',
        inbox: 'message_inbox',
        switches: 'task_switch',
      },
      enumNames: { state: 'task_state', outcome: 'task_outcome' },
      extraTaskColumns: [
        { name: 'accountId', sqlType: 'uuid' },
        { name: 'priority', sqlType: 'integer', nullable: false, defaultSql: '1 + 1' },
      ],
    }

    await createOutboxTables(db, options)

    expect(await tables()).toStrictEqual([
      'message_inbox',
      'task',
      'task_attempt',
      'task_switch',
      'task_worker',
    ])
    expect(await enums()).toStrictEqual(['task_outcome', 'task_state'])
    expect(await columns('message_inbox')).toStrictEqual(['consumer', 'messageId', 'processedAt'])
    expect(await columns('task')).toStrictEqual(
      expect.arrayContaining(['subjectType', 'consecutiveFailures', 'accountId', 'priority']),
    )

    const { rows } = await db.raw(
      `insert into ??.task (kind, key, "createdBy") values ('a', 'b', 'c')
       returning priority, "accountId", uuid_extract_version(id) as version`,
      [schemaName],
    )

    expect(rows).toStrictEqual([{ priority: 2, accountId: null, version: 7 }])
  })

  it.each(['snake_case', 'camelCase'] as const)(
    'changes nothing the second time, and drops everything twice (%s)',
    async (columnNaming) => {
      const options = { schemaName, columnNaming }

      await createOutboxTables(db, options)

      const before = [await columns('outbox_task'), await indexes('outbox_task')]

      await db.raw(`insert into ??.outbox_task (kind, key, ??) values ('kept', '1', 'test')`, [
        schemaName,
        columnNaming === 'snake_case' ? 'created_by' : 'createdBy',
      ])
      await createOutboxTables(db, options)

      expect([await columns('outbox_task'), await indexes('outbox_task')]).toStrictEqual(before)

      const { rows } = await db.raw('select kind from ??.outbox_task', [schemaName])

      expect(rows).toStrictEqual([{ kind: 'kept' }])

      await dropOutboxTables(db, options)
      await dropOutboxTables(db, options)

      expect(await tables()).toStrictEqual([])
      expect(await enums()).toStrictEqual([])
    },
  )

  it('creates all of it or nothing', async () => {
    await expect(
      createOutboxTables(db, {
        schemaName,
        extraTaskColumns: [{ name: 'broken', sqlType: 'no_such_type' }],
      }),
    ).rejects.toThrow('no_such_type')

    expect(await enums()).toStrictEqual([])
  })

  it('follows the search path without a schema name', async () => {
    await db.transaction(async (tx) => {
      await tx.raw('set local search_path to ??', [schemaName])
      await createOutboxTables(tx)
    })

    expect(await tables()).toStrictEqual([
      'outbox_inbox',
      'outbox_switch',
      'outbox_task',
      'outbox_task_attempt',
      'outbox_worker',
    ])
  })
})

describe('in a Lucid migration', () => {
  it('runs on `this.db`, inside its transaction', async () => {
    const lucid = new FakeLucidDatabase(db)

    await expect(
      lucid.transaction(async (tx) => {
        await createOutboxTables(tx, { schemaName })
        throw new Error('the migration failed later')
      }),
    ).rejects.toThrow('the migration failed later')
    expect(await tables()).toStrictEqual([])

    await lucid.transaction((tx) => createOutboxTables(tx, { schemaName }))

    expect(await tables()).toHaveLength(5)

    await dropOutboxTables(lucid.connection(), { schemaName })

    expect(await tables()).toStrictEqual([])
  })

  it('only fills `this.schema`, which Lucid runs itself after what was queued before', async () => {
    const builder = db.schema.withSchema(schemaName).createTable('account', (table) => {
      table.uuid('id').primary()
    })

    await createOutboxTables(builder, {
      schemaName,
      extraTaskColumns: [
        { name: 'accountId', sqlType: `uuid references "${schemaName}".account (id)` },
      ],
    })

    expect(await tables()).toStrictEqual([])

    await builder

    expect(await tables()).toStrictEqual([
      'account',
      'outbox_inbox',
      'outbox_switch',
      'outbox_task',
      'outbox_task_attempt',
      'outbox_worker',
    ])

    const down = db.schema

    await dropOutboxTables(down, { schemaName })
    await down

    expect(await tables()).toStrictEqual(['account'])
  })
})

describe('quoted names', () => {
  it('keeps any name a name', async () => {
    const hostile = `x"; drop schema "${schemaName}`.slice(0, 40)

    const options: LucidOutboxSchemaOptions = {
      schemaName,
      columnNaming: 'camelCase',
      tableNames: {
        tasks: hostile,
        attempts: `what? 'now'`,
        workers: '$$; select 1',
        inbox: `in"b'ox`,
        switches: 'on? "off"',
      },
      enumNames: { state: `s'; end; $$`, outcome: 'o?"' },
      extraTaskColumns: [{ name: 'odd " ? name', sqlType: 'text' }],
    }

    await createOutboxTables(db, options)

    expect(await tables()).toStrictEqual(
      expect.arrayContaining([hostile, `what? 'now'`, '$$; select 1', `in"b'ox`, 'on? "off"']),
    )
    expect(await enums()).toStrictEqual(expect.arrayContaining([`s'; end; $$`, 'o?"']))
    expect(await columns(hostile)).toContain('odd " ? name')

    await dropOutboxTables(db, options)

    expect(await tables()).toStrictEqual([])
  })

  it('refuses a name Postgres would cut, or that is empty', () => {
    expect(() => generateOutboxSql({ tableNames: { tasks: 'a'.repeat(60) } })).toThrow('63 bytes')
    expect(() => generateOutboxSql({ schemaName: '' })).toThrow('is not a Postgres name')
  })

  it('refuses an extra column the engine already has', () => {
    expect(() =>
      generateOutboxSql({ extraTaskColumns: [{ name: 'run_at', sqlType: 'text' }] }),
    ).toThrow('already has a column runAt')
  })
})
