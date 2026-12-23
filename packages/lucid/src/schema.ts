import { OutboxError, TASK_ATTEMPT_OUTCOMES, TASK_STATES } from '@adonis-outbox/core'
import type { InboxMessage, OutboxTaskAttempt, OutboxTaskColumns } from '@adonis-outbox/core'
import type { ExtraTaskColumn } from './extra_columns.js'
import { columnName, propertyName } from './naming.js'
import type { ColumnNaming } from './naming.js'
import { quoteIdentifier, quoteLiteral, quoteQualified } from './sql.js'

/**
 * Names the outbox in the database. Give the migration and the adapter the same options, written
 * once `as const` so the extra columns keep their types.
 */
export interface LucidOutboxSchemaOptions<
  TColumns extends readonly ExtraTaskColumn[] = readonly ExtraTaskColumn[],
> {
  /** An existing Postgres schema. Left out, the `search_path` of the connection applies. */
  schemaName?: string
  tableNames?: {
    tasks?: string
    attempts?: string
    workers?: string
    inbox?: string
    switches?: string
  }
  enumNames?: { state?: string; outcome?: string }
  /** An SQL expression, such as `uuidv7()` from Postgres 18 on. Defaults to `gen_random_uuid()`. */
  idDefaultSql?: string
  /** Defaults to `snake_case`. */
  columnNaming?: ColumnNaming
  extraTaskColumns?: TColumns
}

export interface OutboxWorkerColumns {
  id: string
  lanes: string[]
  startedAt: Date
  seenAt: Date
}

/** A message a consumer of `OutboxInbox` has processed. */
export interface OutboxInboxColumns extends InboxMessage {
  processedAt: Date
}

/** What an operator last said of a switch. */
export interface OutboxSwitchColumns {
  key: string
  /** Null once reset: the switch follows its default again. */
  enabled: boolean | null
  until: Date | null
  reason: string
  actorId: string | null
  updatedAt: Date
  /** Changes with each write. */
  revision: string
}

/** What names the switch table. Accepts the full options of `createOutboxTables` as well. */
export type LucidSwitchTableOptions = LucidOutboxSchemaOptions

/** Statements to run in order. */
export interface OutboxSql {
  up: string[]
  down: string[]
}

type ColumnTypes<TRow> = Record<keyof TRow & string, string>

const LIVE_STATES = `${quoteLiteral(TASK_STATES.QUEUED)}, ${quoteLiteral(TASK_STATES.RUNNING)}`

/** The columns of each table, in order, as `create table` declares them. */
const columnTypes = (input: {
  idDefaultSql: string
  tasks: string
  taskId: string
  state: string
  outcome: string
}) => ({
  tasks: {
    id: `uuid PRIMARY KEY DEFAULT ${input.idDefaultSql}`,
    kind: 'text NOT NULL',
    key: 'text NOT NULL',
    state: `${input.state} NOT NULL DEFAULT ${quoteLiteral(TASK_STATES.QUEUED)}`,
    standing: 'boolean NOT NULL DEFAULT false',
    subjectType: 'text',
    subjectId: 'text',
    serialKey: 'text',
    runAt: 'timestamptz NOT NULL DEFAULT now()',
    attempts: 'integer NOT NULL DEFAULT 0',
    runs: 'integer NOT NULL DEFAULT 0',
    consecutiveFailures: 'integer NOT NULL DEFAULT 0',
    claimToken: 'text',
    leaseUntil: 'timestamptz',
    workerId: 'text',
    dirty: 'boolean NOT NULL DEFAULT false',
    waitReason: 'text',
    code: 'text',
    payload: `jsonb NOT NULL DEFAULT '{}'`,
    result: 'jsonb',
    causedBy: 'text',
    createdBy: 'text NOT NULL',
    traceId: 'text',
    lastRunAt: 'timestamptz',
    lastOkAt: 'timestamptz',
    createdAt: 'timestamptz NOT NULL DEFAULT now()',
    updatedAt: 'timestamptz NOT NULL DEFAULT now()',
    settledAt: 'timestamptz',
  } satisfies ColumnTypes<OutboxTaskColumns>,
  attempts: {
    id: `uuid PRIMARY KEY DEFAULT ${input.idDefaultSql}`,
    taskId: `uuid NOT NULL REFERENCES ${input.tasks} (${input.taskId}) ON DELETE CASCADE`,
    number: 'integer NOT NULL',
    outcome: `${input.outcome} NOT NULL`,
    code: 'text',
    error: 'text',
    result: 'jsonb',
    workerId: 'text',
    actorId: 'text',
    reason: 'text',
    traceId: 'text',
    startedAt: 'timestamptz NOT NULL',
    endedAt: 'timestamptz NOT NULL',
  } satisfies ColumnTypes<OutboxTaskAttempt>,
  workers: {
    id: 'text PRIMARY KEY',
    lanes: `text[] NOT NULL DEFAULT '{}'`,
    startedAt: 'timestamptz NOT NULL DEFAULT now()',
    seenAt: 'timestamptz NOT NULL DEFAULT now()',
  } satisfies ColumnTypes<OutboxWorkerColumns>,
  inbox: {
    consumer: 'text NOT NULL',
    messageId: 'text NOT NULL',
    processedAt: 'timestamptz NOT NULL DEFAULT now()',
  } satisfies ColumnTypes<OutboxInboxColumns>,
  switches: {
    key: 'text PRIMARY KEY',
    enabled: 'boolean',
    until: 'timestamptz',
    reason: 'text NOT NULL',
    actorId: 'text',
    updatedAt: 'timestamptz NOT NULL DEFAULT now()',
    revision: 'uuid NOT NULL DEFAULT gen_random_uuid()',
  } satisfies ColumnTypes<OutboxSwitchColumns>,
})

const quoteColumns = <TColumn extends string>(
  types: Record<TColumn, string>,
  naming: ColumnNaming | undefined,
) =>
  // SAFETY: the entries are those of `types`, so every one of its columns is there.
  Object.fromEntries(
    Object.keys(types).map((property) => [property, quoteIdentifier(columnName(property, naming))]),
  ) as Record<TColumn, string>

const resolveExtraColumns = (
  columns: readonly ExtraTaskColumn[],
  input: { naming: ColumnNaming | undefined; taken: readonly string[] },
) => {
  const seen = new Set(input.taken)

  return columns.map((column) => {
    const property = propertyName(column.name)

    if (seen.has(property)) {
      throw new OutboxError(`The task table already has a column ${property}.`, {
        code: 'E_OUTBOX_COLUMN',
      })
    }

    seen.add(property)

    return { ...column, property, quoted: quoteIdentifier(columnName(column.name, input.naming)) }
  })
}

/** Every name of the outbox, quoted, with the type of each column. */
export const resolveSchema = (options: LucidOutboxSchemaOptions = {}) => {
  const { columnNaming, schemaName } = options

  const names = {
    tasks: options.tableNames?.tasks ?? 'outbox_task',
    attempts: options.tableNames?.attempts ?? 'outbox_task_attempt',
    workers: options.tableNames?.workers ?? 'outbox_worker',
    inbox: options.tableNames?.inbox ?? 'outbox_inbox',
    switches: options.tableNames?.switches ?? 'outbox_switch',
  }

  const tables = {
    tasks: quoteQualified(schemaName, names.tasks),
    attempts: quoteQualified(schemaName, names.attempts),
    workers: quoteQualified(schemaName, names.workers),
    inbox: quoteQualified(schemaName, names.inbox),
    switches: quoteQualified(schemaName, names.switches),
  }

  const enums = {
    state: quoteQualified(schemaName, options.enumNames?.state ?? 'outbox_task_state'),
    outcome: quoteQualified(
      schemaName,
      options.enumNames?.outcome ?? 'outbox_task_attempt_outcome',
    ),
  }

  const types = columnTypes({
    ...enums,
    idDefaultSql: options.idDefaultSql ?? 'gen_random_uuid()',
    tasks: tables.tasks,
    taskId: quoteIdentifier(columnName('id', columnNaming)),
  })

  return {
    names,
    tables,
    enums,
    types,
    columns: {
      tasks: quoteColumns(types.tasks, columnNaming),
      attempts: quoteColumns(types.attempts, columnNaming),
      workers: quoteColumns(types.workers, columnNaming),
      inbox: quoteColumns(types.inbox, columnNaming),
      switches: quoteColumns(types.switches, columnNaming),
    },
    extraColumns: resolveExtraColumns(options.extraTaskColumns ?? [], {
      naming: columnNaming,
      taken: Object.keys(types.tasks),
    }),
  }
}

export type ResolvedSchema = ReturnType<typeof resolveSchema>

export type ResolvedExtraColumn = ResolvedSchema['extraColumns'][number]

/** `create type` has no `if not exists`. The body is a literal, so no name can end it early. */
const createEnum = (name: string, values: readonly string[]) => {
  const create = `CREATE TYPE ${name} AS ENUM (${values.map(quoteLiteral).join(', ')})`

  return `DO ${quoteLiteral(`BEGIN ${create}; EXCEPTION WHEN duplicate_object THEN NULL; END`)}`
}

const createTable = (name: string, columns: readonly string[]) =>
  `CREATE TABLE IF NOT EXISTS ${name} (\n  ${columns.join(',\n  ')}\n)`

const declareColumns = <TColumn extends string>(
  quoted: Record<TColumn, string>,
  types: Record<TColumn, string>,
) =>
  // SAFETY: `quoted` was built from the keys of `types`.
  (Object.keys(types) as TColumn[]).map((column) => `${quoted[column]} ${types[column]}`)

const declareExtraColumn = (column: ResolvedExtraColumn) =>
  [
    column.quoted,
    column.sqlType,
    ...(column.nullable === false ? ['NOT NULL'] : []),
    ...(column.defaultSql === undefined ? [] : [`DEFAULT ${column.defaultSql}`]),
  ].join(' ')

const createIndexes = ({ columns, names, tables }: ResolvedSchema) => {
  const { attempts, inbox, tasks, workers } = columns
  const queued = `${tasks.state} = ${quoteLiteral(TASK_STATES.QUEUED)}`
  const running = `${tasks.state} = ${quoteLiteral(TASK_STATES.RUNNING)}`

  const index = (table: keyof typeof tables, suffix: string, definition: string) =>
    `INDEX IF NOT EXISTS ${quoteIdentifier(`${names[table]}_${suffix}`)} ON ${tables[table]} ${definition}`

  return [
    // One live task for each piece of work: what recording twice merges on.
    `CREATE UNIQUE ${index('tasks', 'live_uidx', `(${tasks.kind}, ${tasks.key}) WHERE ${tasks.state} IN (${LIVE_STATES})`)}`,
    // One running task for each serial key, whatever two workers claim at once.
    `CREATE UNIQUE ${index('tasks', 'serial_uidx', `(${tasks.serialKey}) WHERE ${running} AND ${tasks.serialKey} IS NOT NULL`)}`,
    `CREATE ${index('tasks', 'due_idx', `(${tasks.runAt}, ${tasks.id}) WHERE ${queued}`)}`,
    `CREATE ${index('tasks', 'lease_idx', `(${tasks.leaseUntil}) WHERE ${running}`)}`,
    `CREATE ${index('tasks', 'kind_state_idx', `(${tasks.kind}, ${tasks.state})`)}`,
    `CREATE ${index('tasks', 'work_idx', `(${tasks.kind}, ${tasks.key}, ${tasks.createdAt})`)}`,
    `CREATE ${index('tasks', 'created_idx', `(${tasks.createdAt}, ${tasks.id})`)}`,
    `CREATE ${index('tasks', 'subject_idx', `(${tasks.subjectType}, ${tasks.subjectId})`)}`,
    `CREATE ${index('tasks', 'settled_idx', `(${tasks.state}, ${tasks.settledAt})`)}`,
    `CREATE ${index('attempts', 'task_idx', `(${attempts.taskId}, ${attempts.startedAt})`)}`,
    `CREATE ${index('attempts', 'ended_idx', `(${attempts.endedAt})`)}`,
    `CREATE ${index('workers', 'seen_idx', `(${workers.seenAt})`)}`,
    `CREATE ${index('inbox', 'processed_idx', `(${inbox.processedAt})`)}`,
  ]
}

const switchTableSql = ({ columns, tables, types }: ResolvedSchema): OutboxSql => ({
  up: [createTable(tables.switches, declareColumns(columns.switches, types.switches))],
  down: [`DROP TABLE IF EXISTS ${tables.switches}`],
})

/** The statements that create and drop the switch table alone. `generateOutboxSql` has them too. */
export const generateOutboxSwitchSql = (options: LucidSwitchTableOptions = {}): OutboxSql =>
  switchTableSql(resolveSchema(options))

/**
 * The statements that create and drop the outbox, to run or to copy into a migration of any tool.
 * Each can run again: what exists is left as it is, so a column added to `extraTaskColumns` later
 * needs its own `alter table`.
 */
export const generateOutboxSql = (options: LucidOutboxSchemaOptions = {}): OutboxSql => {
  const schema = resolveSchema(options)
  const { columns, enums, extraColumns, tables, types } = schema
  const switches = switchTableSql(schema)

  return {
    up: [
      createEnum(enums.state, Object.values(TASK_STATES)),
      createEnum(enums.outcome, Object.values(TASK_ATTEMPT_OUTCOMES)),
      createTable(tables.tasks, [
        ...declareColumns(columns.tasks, types.tasks),
        ...extraColumns.map(declareExtraColumn),
      ]),
      createTable(tables.attempts, declareColumns(columns.attempts, types.attempts)),
      createTable(tables.workers, declareColumns(columns.workers, types.workers)),
      createTable(tables.inbox, [
        ...declareColumns(columns.inbox, types.inbox),
        // What makes a second delivery wait for the first, then find it.
        `PRIMARY KEY (${columns.inbox.consumer}, ${columns.inbox.messageId})`,
      ]),
      ...switches.up,
      ...createIndexes(schema),
    ],
    down: [
      ...switches.down,
      `DROP TABLE IF EXISTS ${tables.inbox}`,
      `DROP TABLE IF EXISTS ${tables.workers}`,
      `DROP TABLE IF EXISTS ${tables.attempts}`,
      `DROP TABLE IF EXISTS ${tables.tasks}`,
      `DROP TYPE IF EXISTS ${enums.outcome}`,
      `DROP TYPE IF EXISTS ${enums.state}`,
    ],
  }
}
