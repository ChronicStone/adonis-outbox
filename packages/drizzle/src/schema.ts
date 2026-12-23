import { TASK_ATTEMPT_OUTCOMES, TASK_STATES } from '@adonis-outbox/core'
import type { JsonRecord, TaskState } from '@adonis-outbox/core'
import { getColumns, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type {
  AnyPgColumn,
  AnyPgColumnBuilder,
  PgBuildColumns,
  PgBuildExtraConfigColumns,
  PgEnumObject,
  PgTableExtraConfigValue,
  PgTableWithColumns,
} from 'drizzle-orm/pg-core'

/** Columns as `pgTable` takes them. */
export type OutboxColumnBuilders = Record<string, AnyPgColumnBuilder>

/** No extra column. */
export type NoColumns = Record<never, never>

export type OutboxTaskStateEnum = PgEnumObject<typeof TASK_STATES>

export type OutboxAttemptOutcomeEnum = PgEnumObject<typeof TASK_ATTEMPT_OUTCOMES>

const timestamptz = () => timestamp({ withTimezone: true })

const taskColumns = (input: { idDefault: SQL; stateEnum: OutboxTaskStateEnum }) => ({
  id: uuid().default(input.idDefault).primaryKey(),
  kind: text().notNull(),
  key: text().notNull(),
  state: input.stateEnum().notNull().default(TASK_STATES.QUEUED),
  standing: boolean().notNull().default(false),
  subjectType: text(),
  subjectId: text(),
  serialKey: text(),
  runAt: timestamptz().notNull().defaultNow(),
  attempts: integer().notNull().default(0),
  runs: integer().notNull().default(0),
  consecutiveFailures: integer().notNull().default(0),
  claimToken: uuid(),
  leaseUntil: timestamptz(),
  workerId: text(),
  dirty: boolean().notNull().default(false),
  waitReason: text(),
  code: text(),
  payload: jsonb().$type<JsonRecord>().notNull().default({}),
  result: jsonb().$type<JsonRecord>(),
  causedBy: text(),
  createdBy: text().notNull(),
  traceId: text(),
  lastRunAt: timestamptz(),
  lastOkAt: timestamptz(),
  createdAt: timestamptz().notNull().defaultNow(),
  updatedAt: timestamptz().notNull().defaultNow(),
  settledAt: timestamptz(),
})

const attemptColumns = (input: {
  idDefault: SQL
  outcomeEnum: OutboxAttemptOutcomeEnum
  taskId: () => AnyPgColumn
}) => ({
  id: uuid().default(input.idDefault).primaryKey(),
  taskId: uuid().notNull().references(input.taskId, { onDelete: 'cascade' }),
  number: integer().notNull(),
  outcome: input.outcomeEnum().notNull(),
  code: text(),
  error: text(),
  result: jsonb().$type<JsonRecord>(),
  workerId: text(),
  reason: text(),
  traceId: text(),
  startedAt: timestamptz().notNull(),
  endedAt: timestamptz().notNull(),
})

const actorColumn = () => text()

const workerColumns = () => ({
  id: text().primaryKey(),
  startedAt: timestamptz().notNull().defaultNow(),
  seenAt: timestamptz().notNull().defaultNow(),
  /** What the worker announces, for the workers that defer to it. */
  lanes: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
})

const inboxColumns = () => ({
  consumer: text().notNull(),
  messageId: text().notNull(),
  processedAt: timestamptz().notNull().defaultNow(),
})

const switchColumns = () => ({
  key: text().primaryKey(),
  /** Null once reset: the switch follows its declared default again. */
  enabled: boolean(),
  until: timestamptz(),
  reason: text().notNull(),
  actorId: text(),
  updatedAt: timestamptz().notNull().defaultNow(),
  revision: uuid().notNull().defaultRandom(),
})

type CoreTaskColumns = ReturnType<typeof taskColumns>

type CoreAttemptColumns = ReturnType<typeof attemptColumns>

type CoreWorkerColumns = ReturnType<typeof workerColumns>

type InboxColumns = ReturnType<typeof inboxColumns>

type SwitchColumns = ReturnType<typeof switchColumns>

type ActorColumn = ReturnType<typeof actorColumn>

/** The later columns win, so an application may give the actor column its own foreign key. */
type MergeColumns<TColumns, TExtra> = Omit<TColumns, keyof TExtra> & TExtra

type AttemptColumns<TActorColumn extends string, TExtra> = MergeColumns<
  CoreAttemptColumns & Record<TActorColumn, ActorColumn>,
  TExtra
>

/** Refuses an extra column that would replace one the engine relies on. */
type NotColumnsOf<TColumns> = { [K in keyof TColumns]?: never }

export type OutboxTable<
  TName extends string,
  TColumns extends OutboxColumnBuilders,
> = PgTableWithColumns<{
  name: TName
  schema: undefined
  columns: PgBuildColumns<TName, TColumns>
  dialect: 'pg'
  isAlias: false
}>

/** The messages each consumer of `OutboxInbox` has processed. */
export type OutboxInboxTable<TName extends string = string> = OutboxTable<TName, InboxColumns>

/** What operators last said of each switch of `OutboxSwitches`. */
export type OutboxSwitchTable<TName extends string = string> = OutboxTable<TName, SwitchColumns>

/** What the adapter needs from a schema, whatever columns the application added to it. */
export interface OutboxSchema {
  readonly tasks: OutboxTable<string, CoreTaskColumns>
  readonly taskAttempts: OutboxTable<string, CoreAttemptColumns>
  readonly taskWorkers: OutboxTable<string, CoreWorkerColumns>
  /** Only `createDrizzleInboxStore` reads it: the adapter runs on a schema without it. */
  readonly inbox?: OutboxInboxTable
  /** Only `createDrizzleSwitchStore` reads it: the adapter runs on a schema without it. */
  readonly switches?: OutboxSwitchTable
  readonly taskStateEnum: OutboxTaskStateEnum
  readonly taskAttemptOutcomeEnum: OutboxAttemptOutcomeEnum
  /** The column of `taskAttempts` that names the operator. */
  readonly actorColumn: string
}

/** The schema `createOutboxSchema` returns: its tables keep their names and extra columns typed. */
export interface ExtendedOutboxSchema<
  TTasks extends string,
  TAttempts extends string,
  TWorkers extends string,
  TActorColumn extends string,
  TExtraTask extends OutboxColumnBuilders,
  TExtraAttempt extends OutboxColumnBuilders,
  TExtraWorker extends OutboxColumnBuilders,
  TInbox extends string = 'outbox_inbox',
  TSwitches extends string = 'outbox_switch',
> extends Pick<OutboxSchema, 'taskAttemptOutcomeEnum' | 'taskStateEnum'> {
  readonly tasks: OutboxTable<TTasks, CoreTaskColumns & TExtraTask>
  readonly taskAttempts: OutboxTable<TAttempts, AttemptColumns<TActorColumn, TExtraAttempt>>
  readonly taskWorkers: OutboxTable<TWorkers, CoreWorkerColumns & TExtraWorker>
  readonly inbox: OutboxInboxTable<TInbox>
  readonly switches: OutboxSwitchTable<TSwitches>
  readonly actorColumn: TActorColumn
}

type TableExtras<TColumns extends OutboxColumnBuilders> = (
  table: PgBuildExtraConfigColumns<TColumns>,
) => PgTableExtraConfigValue[]

export interface OutboxSchemaOptions<
  TTasks extends string = 'outbox_task',
  TAttempts extends string = 'outbox_task_attempt',
  TWorkers extends string = 'outbox_worker',
  TActorColumn extends string = 'actorId',
  TExtraTask extends OutboxColumnBuilders = NoColumns,
  TExtraAttempt extends OutboxColumnBuilders = NoColumns,
  TExtraWorker extends OutboxColumnBuilders = NoColumns,
  TInbox extends string = 'outbox_inbox',
  TSwitches extends string = 'outbox_switch',
> {
  /** Index names start with the name of their table. */
  tableNames?: {
    tasks?: TTasks
    attempts?: TAttempts
    workers?: TWorkers
    inbox?: TInbox
    switches?: TSwitches
  }
  enumNames?: { state?: string; outcome?: string }
  /** Default of the task and attempt ids. Defaults to `gen_random_uuid()`. */
  idDefault?: SQL
  /**
   * Names the column that holds the operator of an attempt. To give it a foreign key, declare the
   * same column in `extraAttemptColumns`.
   */
  actorColumnName?: TActorColumn
  /** The application's own task columns. `record` accepts them and `release` filters on them. */
  extraTaskColumns?: TExtraTask & NotColumnsOf<CoreTaskColumns>
  extraTaskIndexes?: TableExtras<CoreTaskColumns & TExtraTask>
  /** Columns the engine leaves to their default. */
  extraAttemptColumns?: TExtraAttempt & NotColumnsOf<CoreAttemptColumns>
  extraAttemptIndexes?: TableExtras<AttemptColumns<TActorColumn, TExtraAttempt>>
  /** Columns the engine leaves to their default. */
  extraWorkerColumns?: TExtraWorker & NotColumnsOf<CoreWorkerColumns>
}

/**
 * States written as literals. Postgres matches an `ON CONFLICT ... WHERE` with a partial index only
 * when it can read the predicate, which it cannot do through a parameter.
 */
export const taskStateList = (states: readonly TaskState[]): SQL =>
  sql.raw(states.map((state) => `'${state}'`).join(', '))

/** The predicate of the index that keeps one live task for each kind and key. */
export const isLiveTask = (table: { state: AnyPgColumn }): SQL =>
  sql`${table.state} in (${taskStateList([TASK_STATES.QUEUED, TASK_STATES.RUNNING])})`

const hasState = (table: { state: AnyPgColumn }, state: TaskState) =>
  sql`${table.state} = ${taskStateList([state])}`

type CreateOutboxSchema = <
  const TTasks extends string = 'outbox_task',
  const TAttempts extends string = 'outbox_task_attempt',
  const TWorkers extends string = 'outbox_worker',
  const TActorColumn extends string = 'actorId',
  TExtraTask extends OutboxColumnBuilders = NoColumns,
  TExtraAttempt extends OutboxColumnBuilders = NoColumns,
  TExtraWorker extends OutboxColumnBuilders = NoColumns,
  const TInbox extends string = 'outbox_inbox',
  const TSwitches extends string = 'outbox_switch',
>(
  options?: OutboxSchemaOptions<
    TTasks,
    TAttempts,
    TWorkers,
    TActorColumn,
    TExtraTask,
    TExtraAttempt,
    TExtraWorker,
    TInbox,
    TSwitches
  >,
) => ExtendedOutboxSchema<
  // Only the options say what a schema holds, never the place it is given to.
  NoInfer<TTasks>,
  NoInfer<TAttempts>,
  NoInfer<TWorkers>,
  NoInfer<TActorColumn>,
  NoInfer<TExtraTask>,
  NoInfer<TExtraAttempt>,
  NoInfer<TExtraWorker>,
  NoInfer<TInbox>,
  NoInfer<TSwitches>
>

/** The options without the types of the application's columns. */
interface AnyOutboxSchemaOptions {
  tableNames?: {
    tasks?: string
    attempts?: string
    workers?: string
    inbox?: string
    switches?: string
  }
  enumNames?: { state?: string; outcome?: string }
  idDefault?: SQL
  actorColumnName?: string
  extraTaskColumns?: OutboxColumnBuilders
  extraTaskIndexes?: (table: any) => PgTableExtraConfigValue[]
  extraAttemptColumns?: OutboxColumnBuilders
  extraAttemptIndexes?: (table: any) => PgTableExtraConfigValue[]
  extraWorkerColumns?: OutboxColumnBuilders
}

/**
 * Builds the tables and enums of the outbox. Export each of them from a schema file so drizzle-kit
 * finds them, and give the whole object to `createDrizzleAdapter`:
 *
 * ```ts
 * export const outboxSchema = createOutboxSchema({
 *   extraTaskColumns: { accountId: uuid().references(() => accounts.id) },
 * })
 * export const {
 *   tasks,
 *   taskAttempts,
 *   taskWorkers,
 *   inbox,
 *   switches,
 *   taskStateEnum,
 *   taskAttemptOutcomeEnum,
 * } = outboxSchema
 * ```
 *
 * `inbox` is only for `OutboxInbox`, and `switches` for `createDrizzleSwitchStore`. An application
 * that does not use one can leave it out: its table is then never created, and nothing misses it.
 */
// TypeScript cannot follow the spread of a generic column map, so `CreateOutboxSchema` restates what
// the options say and the body is checked against `OutboxSchema`.
export const createOutboxSchema: CreateOutboxSchema = (
  options: AnyOutboxSchemaOptions = {},
): any => {
  const tasksName = options.tableNames?.tasks ?? 'outbox_task'
  const attemptsName = options.tableNames?.attempts ?? 'outbox_task_attempt'
  const workersName = options.tableNames?.workers ?? 'outbox_worker'
  const inboxName = options.tableNames?.inbox ?? 'outbox_inbox'
  const switchesName = options.tableNames?.switches ?? 'outbox_switch'
  const actorColumnName = options.actorColumnName ?? 'actorId'
  const idDefault = options.idDefault ?? sql`gen_random_uuid()`
  const taskStateEnum = pgEnum(options.enumNames?.state ?? 'outbox_task_state', TASK_STATES)

  const taskAttemptOutcomeEnum = pgEnum(
    options.enumNames?.outcome ?? 'outbox_task_attempt_outcome',
    TASK_ATTEMPT_OUTCOMES,
  )

  const tasks = pgTable(
    tasksName,
    { ...options.extraTaskColumns, ...taskColumns({ idDefault, stateEnum: taskStateEnum }) },
    (table) => [
      uniqueIndex(`${tasksName}_live_key_unique`)
        .on(table.kind, table.key)
        .where(isLiveTask(table)),
      uniqueIndex(`${tasksName}_running_serial_unique`)
        .on(table.serialKey)
        .where(sql`${hasState(table, TASK_STATES.RUNNING)} and ${table.serialKey} is not null`),
      index(`${tasksName}_due_idx`)
        .on(table.runAt, table.id)
        .where(hasState(table, TASK_STATES.QUEUED)),
      index(`${tasksName}_lease_idx`)
        .on(table.leaseUntil)
        .where(hasState(table, TASK_STATES.RUNNING)),
      index(`${tasksName}_kind_state_idx`).on(table.kind, table.state),
      index(`${tasksName}_kind_key_created_idx`).on(table.kind, table.key, table.createdAt),
      index(`${tasksName}_created_id_idx`).on(table.createdAt, table.id),
      index(`${tasksName}_subject_idx`).on(table.subjectType, table.subjectId),
      index(`${tasksName}_settled_idx`).on(table.state, table.settledAt),
      ...(options.extraTaskIndexes?.(table) ?? []),
    ],
  )

  const taskAttempts = pgTable(
    attemptsName,
    {
      [actorColumnName]: actorColumn(),
      ...options.extraAttemptColumns,
      ...attemptColumns({
        idDefault,
        outcomeEnum: taskAttemptOutcomeEnum,
        taskId: () => tasks.id,
      }),
    },
    (table) => [
      index(`${attemptsName}_task_started_idx`).on(table.taskId, table.startedAt),
      index(`${attemptsName}_ended_task_outcome_idx`).on(
        table.endedAt,
        table.taskId,
        table.outcome,
      ),
      ...(options.extraAttemptIndexes?.(table) ?? []),
    ],
  )

  const taskWorkers = pgTable(
    workersName,
    { ...options.extraWorkerColumns, ...workerColumns() },
    (table) => [index(`${workersName}_seen_idx`).on(table.seenAt)],
  )

  const inbox = pgTable(inboxName, inboxColumns(), (table) => [
    primaryKey({ columns: [table.consumer, table.messageId] }),
    index(`${inboxName}_processed_idx`).on(table.processedAt),
  ])

  const switches = pgTable(switchesName, switchColumns())

  return {
    tasks,
    taskAttempts,
    taskWorkers,
    inbox,
    switches,
    taskStateEnum,
    taskAttemptOutcomeEnum,
    actorColumn: actorColumnName,
  } satisfies OutboxSchema
}

/** The task columns the engine does not know, by property name. */
export const applicationTaskColumns = (schema: OutboxSchema): Map<string, AnyPgColumn> => {
  const engineColumns = Object.keys(
    taskColumns({ idDefault: sql``, stateEnum: schema.taskStateEnum }),
  )

  return new Map(
    Object.entries<AnyPgColumn>(getColumns(schema.tasks)).filter(
      ([name]) => !engineColumns.includes(name),
    ),
  )
}
