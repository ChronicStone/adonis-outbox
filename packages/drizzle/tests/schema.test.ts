import { eq, getTableName, sql } from 'drizzle-orm'
import {
  boolean,
  check,
  getTableConfig,
  index,
  integer,
  jsonb,
  pgEnum,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { describe, expect, test } from 'vite-plus/test'
import * as drizzleOutbox from '../src/index.js'
import { createOutboxSchema, generateDrizzleOutboxSql } from '../src/index.js'
import { useDatabase } from './support.js'

/** An enum of the application, with a name Postgres only takes quoted. */
const urgency = pgEnum('Urgency', ['LOW', "IT'S ON FIRE"])

/** One column of each sort the DDL has to write. */
const schema = createOutboxSchema({
  tableNames: { tasks: 'Job' },
  extraTaskColumns: {
    tags: text()
      .array()
      .default(['a"b', "c'd", String.raw`e\f`, 'null']),
    settings: jsonb()
      .$type<{ names: string[] }>()
      .notNull()
      .default({ names: ["it's"] }),
    list: jsonb().$type<number[]>().default([1, 2]),
    weight: integer().notNull().default(3),
    urgency: urgency().default("IT'S ON FIRE"),
    urgent: boolean().default(false),
    openedAt: timestamp({ withTimezone: true }).default(new Date('2026-01-02T03:04:05.678Z')),
    reference: text('ref_no').unique(),
    label: text().generatedAlwaysAs(sql`'job ' || 'label'`),
    position: integer().generatedAlwaysAsIdentity(),
  },
  extraTaskIndexes: (table) => [
    index('job_weight_idx').on(table.weight.desc().nullsLast(), sql`lower(${table.kind})`),
    index('job_payload_idx').using('gin', table.payload.op('jsonb_path_ops')),
    uniqueIndex('job_position_unique').on(table.position).with({ fillfactor: 80 }),
    unique('job_weight_position').on(table.weight, table.position).nullsNotDistinct(),
    check('job_weight_positive', sql`${table.weight} > 0`),
  ],
})

const database = useDatabase({
  schema,
  setup: `create type "Urgency" as enum ('LOW', 'IT''S ON FIRE')`,
})

const { db, pool } = database

const insert = (values: Partial<typeof schema.tasks.$inferInsert>) =>
  db
    .insert(schema.tasks)
    .values({ kind: 'k', key: JSON.stringify(values), createdBy: 'test', ...values })
    .execute()

test('exposes the package entry point', () => {
  expect(drizzleOutbox).toMatchObject({
    createDrizzleAdapter: expect.any(Function),
    createDrizzleDeliveryStore: expect.any(Function),
    createDrizzleInboxStore: expect.any(Function),
    createDrizzleSwitchStore: expect.any(Function),
    createOutboxSchema: expect.any(Function),
    generateDrizzleOutboxSql: expect.any(Function),
  })
})

describe('the names', () => {
  test('are the default ones when none is given', () => {
    const plain = createOutboxSchema()

    expect(
      [plain.tasks, plain.taskAttempts, plain.taskWorkers, plain.inbox, plain.switches].map(
        getTableName,
      ),
    ).toStrictEqual([
      'outbox_task',
      'outbox_task_attempt',
      'outbox_worker',
      'outbox_inbox',
      'outbox_switch',
    ])
    expect([plain.taskStateEnum.enumName, plain.taskAttemptOutcomeEnum.enumName]).toStrictEqual([
      'outbox_task_state',
      'outbox_task_attempt_outcome',
    ])
    expect(generateDrizzleOutboxSql(plain)).toContain('"id" uuid default gen_random_uuid()')
  })

  test('of the indexes follow the ones of their table', () => {
    const named = createOutboxSchema({
      tableNames: { tasks: 'job', attempts: 'try', inbox: 'seen' },
    })

    const indexNames = [named.tasks, named.taskAttempts, named.taskWorkers, named.inbox].flatMap(
      (table) => getTableConfig(table).indexes.map(({ config }) => config.name),
    )

    expect(indexNames).toStrictEqual([
      'job_live_key_unique',
      'job_running_serial_unique',
      'job_due_idx',
      'job_lease_idx',
      'job_kind_state_idx',
      'job_kind_key_created_idx',
      'job_created_id_idx',
      'job_subject_idx',
      'job_settled_idx',
      'try_task_started_idx',
      'try_ended_task_outcome_idx',
      'outbox_worker_seen_idx',
      'seen_processed_idx',
    ])
  })
})

describe('the statements', () => {
  test('give each column the default drizzle knows', async () => {
    const [task] = await db
      .insert(schema.tasks)
      .values({ kind: 'k', key: '1', createdBy: 'test' })
      .returning()

    expect(task).toMatchObject({
      state: 'QUEUED',
      payload: {},
      dirty: false,
      runs: 0,
      tags: ['a"b', "c'd", String.raw`e\f`, 'null'],
      settings: { names: ["it's"] },
      list: [1, 2],
      weight: 3,
      urgency: "IT'S ON FIRE",
      urgent: false,
      openedAt: new Date('2026-01-02T03:04:05.678Z'),
      reference: null,
      label: 'job label',
      position: 1,
    })
  })

  test('create the constraints and indexes of the application', async () => {
    const { rows } = await pool.query<{ indexname: string; indexdef: string }>(
      `select indexname, indexdef from pg_indexes
       where schemaname = current_schema() and tablename = 'Job'`,
    )

    const definitions = new Map(rows.map((row) => [row.indexname, row.indexdef]))

    expect(definitions.get('job_weight_idx')).toContain('(weight DESC NULLS LAST, lower(kind))')
    expect(definitions.get('job_payload_idx')).toContain('USING gin (payload jsonb_path_ops)')
    expect(definitions.get('job_position_unique')).toMatch(/UNIQUE.*fillfactor='80'/u)
    expect(definitions.get('job_weight_position')).toContain('NULLS NOT DISTINCT')

    await insert({ reference: 'one' })

    await expect(insert({ reference: 'one', weight: 2 })).rejects.toMatchObject({
      cause: { code: '23505' },
    })
    await expect(insert({ weight: -1 })).rejects.toMatchObject({
      cause: { constraint: 'job_weight_positive' },
    })
  })

  test('keep one live task by key and one running task by serial key', async () => {
    await insert({ key: '1', state: 'DONE' })
    await insert({ key: '1', state: 'DONE' })
    await insert({ key: '1', state: 'QUEUED', serialKey: 's' })

    await expect(insert({ key: '1', state: 'RUNNING' })).rejects.toMatchObject({
      cause: { constraint: 'Job_live_key_unique' },
    })

    await insert({ key: '2', state: 'RUNNING', serialKey: 's' })
    await insert({ key: '3', state: 'QUEUED', serialKey: 's' })

    await expect(insert({ key: '4', state: 'RUNNING', serialKey: 's' })).rejects.toMatchObject({
      cause: { constraint: 'Job_running_serial_unique' },
    })
  })

  test('delete the attempts of a task with it', async () => {
    const [task] = await db
      .insert(schema.tasks)
      .values({ kind: 'k', key: '1', createdBy: 'test' })
      .returning()

    const now = new Date()

    await db.insert(schema.taskAttempts).values({
      taskId: task?.id ?? '',
      number: 1,
      outcome: 'DONE',
      actorId: 'ann',
      startedAt: now,
      endedAt: now,
    })
    await db.delete(schema.tasks).where(eq(schema.tasks.id, task?.id ?? ''))

    await expect(db.$count(schema.taskAttempts)).resolves.toBe(0)
  })

  test('leave out the inbox of a schema that has none', () => {
    const { inbox: _inbox, ...earlier } = createOutboxSchema()

    expect(generateDrizzleOutboxSql(earlier)).not.toContain('inbox')
    expect(generateDrizzleOutboxSql(createOutboxSchema())).toContain(
      'primary key ("consumer", "messageId")',
    )
  })

  test('create the table of the switches, unless the schema has none', () => {
    const { switches: _switches, ...earlier } = createOutboxSchema()

    expect(generateDrizzleOutboxSql(earlier)).not.toContain('switch')

    const named = createOutboxSchema({ tableNames: { switches: 'job_switch' } })
    const statements = generateDrizzleOutboxSql(named).split(';\n')

    expect(statements.filter((statement) => statement.includes('switch'))).toStrictEqual([
      [
        'create table "job_switch" (',
        '  "key" text not null primary key,',
        '  "enabled" boolean,',
        '  "until" timestamp with time zone,',
        '  "reason" text not null,',
        '  "actorId" text,',
        '  "updatedAt" timestamp with time zone default now() not null,',
        '  "revision" uuid default gen_random_uuid() not null',
        ')',
      ].join('\n'),
    ])
  })

  test('need a name for every index', () => {
    const nameless = createOutboxSchema({ extraTaskIndexes: (table) => [index().on(table.code)] })

    expect(() => generateDrizzleOutboxSql(nameless)).toThrow('Every outbox index needs a name.')
  })
})
