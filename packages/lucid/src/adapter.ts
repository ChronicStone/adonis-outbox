import {
  OutboxError,
  TASK_FAILED_OUTCOMES,
  TASK_STATES,
  TASK_SUCCEEDED_OUTCOMES,
  TaskNotFoundError,
} from '@adonis-outbox/core'
import type {
  DailyAttempts,
  HourlyAttempts,
  OpenFailure,
  OutboxAdapter,
  OutboxTask,
  OutboxTaskAttempt,
  RecordedTask,
  SubjectTask,
  TaskInsert,
  TaskKindCount,
} from '@adonis-outbox/core'
import { isTransactionClient, runSql, toDate } from './client.js'
import type { LucidClient, TransactionOf, TransactionSource } from './client.js'
import type {
  ExtraTaskColumn,
  ExtraTaskFilters,
  ExtraTaskInput,
  ExtraTaskRow,
  RowOfInput,
} from './extra_columns.js'
import { resolveSchema } from './schema.js'
import type { LucidOutboxSchemaOptions, ResolvedExtraColumn } from './schema.js'
import { joinSql, quoteIdentifier, quoteLiteral, rawSql, sql } from './sql.js'
import type { SqlBinding, SqlFragment } from './sql.js'

export interface LucidAdapterOptions<
  TClient = LucidClient,
  TColumns extends readonly ExtraTaskColumn[] = readonly ExtraTaskColumn[],
  TMerged extends string = string,
  TFilterColumns = Partial<Record<string, string>>,
> extends LucidOutboxSchemaOptions<TColumns> {
  /** A `Knex` instance, the Lucid `db` service, or one of its connections. */
  db: TClient
  /**
   * The extra columns a merged record updates when it gives them a value. The others keep what the
   * live task has.
   */
  conflictMergeColumns?: readonly TMerged[]
  /**
   * More names for the `extraFilters` of `release`, each with the column it reads:
   * `{ accountIds: 'accountId' }`. Every extra column is already a filter under its own name. A
   * filter takes one value, a list, or null for the tasks that have none.
   */
  filterColumns?: TFilterColumns
}

type ColumnOf<TRow> = keyof TRow & string

type NoColumns = Record<never, never>

/** Without filters, any name is refused: TypeScript would accept them all for an empty type. */
type FilterColumnsOf<TFilters, TColumn extends string> = [keyof TFilters] extends [never]
  ? Record<string, never>
  : { [K in ColumnOf<TFilters>]?: TColumn }

const LIVE = rawSql(`${quoteLiteral(TASK_STATES.QUEUED)}, ${quoteLiteral(TASK_STATES.RUNNING)}`)
const QUEUED = rawSql(quoteLiteral(TASK_STATES.QUEUED))
const RUNNING = rawSql(quoteLiteral(TASK_STATES.RUNNING))
const FAILED = rawSql(quoteLiteral(TASK_STATES.FAILED))
const SUCCEEDED_OUTCOMES = rawSql(TASK_SUCCEEDED_OUTCOMES.map(quoteLiteral).join(', '))
const FAILED_OUTCOMES = rawSql(TASK_FAILED_OUTCOMES.map(quoteLiteral).join(', '))

const and = (conditions: readonly SqlFragment[]) => joinSql(conditions, ' and ')
const list = (fragments: readonly SqlFragment[]) => joinSql(fragments, ', ')

/** A JSON array would otherwise reach the driver as a Postgres array. */
const toJson = (value: any) =>
  value === null || value === undefined ? null : JSON.stringify(value)

const isDateColumn = (sqlType: string) => /^timestamp(?!.*\[\])/iu.test(sqlType)
const isJsonColumn = (sqlType: string) => /^jsonb?\b(?!\s*\[)/iu.test(sqlType)

const workIdentity = (work: { kind: string; key: string }) => JSON.stringify([work.kind, work.key])

const fragmentsOf = <TColumn extends string>(quoted: Record<TColumn, string>) =>
  // SAFETY: the entries are those of `quoted`, so every one of its columns is there.
  Object.fromEntries(
    Object.entries<string>(quoted).map(([property, name]) => [property, rawSql(name)]),
  ) as Record<TColumn, SqlFragment>

/** Selects columns under their property names, and turns what comes back into a row. */
const createReader = (
  columns: readonly { property: string; quoted: string; sqlType: string }[],
) => {
  const dates = columns.flatMap(({ property, sqlType }) =>
    isDateColumn(sqlType) ? [property] : [],
  )

  return {
    selection: rawSql(
      columns.map(({ property, quoted }) => `${quoted} as ${quoteIdentifier(property)}`).join(', '),
    ),
    read: <TRow>(row: TRow): TRow => {
      const read: any = { ...row }

      for (const property of dates) {
        read[property] = toDate(read[property])
      }

      return read
    },
  }
}

const describeColumns = <TColumn extends string>(
  quoted: Record<TColumn, string>,
  types: Record<TColumn, string>,
) =>
  Object.entries<string>(quoted).map(([property, name]) => ({
    property,
    quoted: name,
    // SAFETY: `quoted` and `types` come from the same resolved schema, so they share their keys.
    sqlType: types[property as TColumn],
  }))

/** The values of the application's columns, checked against the columns the adapter knows. */
const createExtraColumns = (columns: readonly ResolvedExtraColumn[]) => {
  const known = new Map(columns.map((column) => [column.property, column]))

  const find = (property: string) => {
    const column = known.get(property)

    if (!column) {
      throw new OutboxError(
        `The adapter has no column ${property}. Add it to \`extraTaskColumns\`.`,
        {
          code: 'E_OUTBOX_COLUMN',
        },
      )
    }

    return column
  }

  return {
    find,
    check: (extra: any) => {
      for (const property of Object.keys(extra)) {
        find(property)
      }
    },
    insertValue: (column: ResolvedExtraColumn, extra: any) => {
      const value = extra[column.property]

      if (value === undefined) {
        return rawSql('default')
      }

      return sql`${isJsonColumn(column.sqlType) ? toJson(value) : value}`
    },
  }
}

/**
 * Stores the outbox in Postgres through Knex or Lucid.
 *
 * ```ts
 * const adapter = createLucidAdapter({
 *   db,
 *   extraTaskColumns: [{ name: 'accountId', sqlType: 'uuid' }],
 *   filterColumns: { accountIds: 'accountId' },
 * })
 * ```
 *
 * `db` decides the transaction that handlers and hooks receive: a `TransactionClientContract` from
 * Lucid, a `Knex.Transaction` from Knex. The task row, the columns a record takes and the filters of
 * `release` are read from `extraTaskColumns`. At run time, either kind of transaction works.
 */
export function createLucidAdapter<
  TClient extends LucidClient,
  const TColumns extends readonly ExtraTaskColumn[] = readonly [],
  const TFilterColumns extends Record<string, ColumnOf<ExtraTaskRow<TColumns>>> = NoColumns,
>(
  options: LucidAdapterOptions<TClient, TColumns, ColumnOf<ExtraTaskRow<TColumns>>, TFilterColumns>,
): OutboxAdapter<
  OutboxTask & ExtraTaskRow<TColumns>,
  TransactionOf<TClient>,
  ExtraTaskInput<TColumns>,
  ExtraTaskFilters<ExtraTaskRow<TColumns>, TFilterColumns>
>
/**
 * The same with its types written by hand, for a transaction typed as a union for example. Nothing
 * is inferred here: a mistake the first signature refuses would otherwise pass as a type of its own.
 */
export function createLucidAdapter<
  TTx,
  TExtraInput extends object = NoColumns,
  TExtraFilters extends object = NoColumns,
>(
  options: LucidAdapterOptions<
    LucidClient & TransactionSource<NoInfer<TTx>>,
    readonly ExtraTaskColumn[],
    ColumnOf<NoInfer<TExtraInput>>,
    FilterColumnsOf<NoInfer<TExtraFilters>, ColumnOf<NoInfer<TExtraInput>>>
  >,
): OutboxAdapter<OutboxTask & RowOfInput<TExtraInput>, TTx, TExtraInput, TExtraFilters>
export function createLucidAdapter(
  options: LucidAdapterOptions,
): OutboxAdapter<any, any, any, any> {
  const { db } = options
  const schema = resolveSchema(options)
  const extra = createExtraColumns(schema.extraColumns)
  const merged = (options.conflictMergeColumns ?? []).map(extra.find)

  const filterColumns = new Map(
    Object.entries(options.filterColumns ?? {}).flatMap(([name, column]) =>
      column === undefined ? [] : [[name, extra.find(column)] as const],
    ),
  )

  const tasks = rawSql(schema.tables.tasks)
  const attempts = rawSql(schema.tables.attempts)
  const workers = rawSql(schema.tables.workers)
  const task = fragmentsOf(schema.columns.tasks)
  const attempt = fragmentsOf(schema.columns.attempts)
  const worker = fragmentsOf(schema.columns.workers)

  const taskReader = createReader([
    ...describeColumns(schema.columns.tasks, schema.types.tasks),
    ...schema.extraColumns,
  ])

  const attemptReader = createReader(
    describeColumns(schema.columns.attempts, schema.types.attempts),
  )

  const isLive = sql`${task.state} in (${LIVE})`

  const isHeld = (input: { taskId: string; claimToken: string }) =>
    sql`${task.id} = ${input.taskId} and ${task.state} = ${RUNNING} and ${task.claimToken} = ${input.claimToken}`

  const queryTasks = async (statement: SqlFragment, tx?: LucidClient) => {
    const { rows } = await runSql<OutboxTask>(tx ?? db, statement)

    return rows.map(taskReader.read)
  }

  const queryTask = async (statement: SqlFragment, tx?: LucidClient) => {
    const [found] = await queryTasks(statement, tx)

    return found ?? null
  }

  const queryRows = async <TRow>(statement: SqlFragment) => {
    const { rows } = await runSql<TRow>(db, statement)

    return rows
  }

  const execute = async (statement: SqlFragment, tx?: LucidClient) => {
    const { rowCount } = await runSql(tx ?? db, statement)

    return rowCount ?? 0
  }

  /** The live task's own non-null sticky keys, as an object to lay over the new payload. */
  const stickyPayload = (keys: readonly string[]) => sql`coalesce((
    select jsonb_object_agg(marker.key, marker.value)
    from jsonb_each(live.${task.payload}) as marker
    where marker.key = any(${keys}::text[]) and marker.value <> 'null'::jsonb
  ), '{}'::jsonb)`

  /** Names the records that give the column a value: a column default is not one. */
  const mergeColumn = (column: ResolvedExtraColumn, records: readonly TaskInsert<any>[]) => {
    const given = records.flatMap((record) => {
      const value = record.extra[column.property]

      return value === undefined || value === null ? [] : [sql`(${record.kind}, ${record.key})`]
    })

    const name = rawSql(column.quoted)

    return given.length === 0
      ? []
      : [
          sql`${name} = case when (excluded.${task.kind}, excluded.${task.key}) in (${list(given)}) then excluded.${name} else live.${name} end`,
        ]
  }

  const engineAttempts = (since: Date) =>
    sql`from ${attempts} as attempt
      join ${tasks} as task on task.${task.id} = attempt.${attempt.taskId}
      where attempt.${attempt.endedAt} >= ${since}
        and attempt.${attempt.outcome} in (${SUCCEEDED_OUTCOMES}, ${FAILED_OUTCOMES})`

  const countOutcomes = sql`count(*) filter (where attempt.${attempt.outcome} in (${SUCCEEDED_OUTCOMES}))::int as "succeeded",
      count(*) filter (where attempt.${attempt.outcome} in (${FAILED_OUTCOMES}))::int as "failed"`

  return {
    transaction: (run) => db.transaction(run),
    isTransaction: isTransactionClient,

    notify: async (channel, tx, payload = '') => {
      await execute(sql`select pg_notify(${channel}, ${payload})`, tx)
    },

    insertTasks: async ({ records, stickyPayloadKeys, now }, tx) => {
      if (records.length === 0) {
        return []
      }

      for (const record of records) {
        extra.check(record.extra)
      }

      // Always locked in the same order, so two batches with the same work cannot deadlock.
      const ordered = records.toSorted((left, right) =>
        workIdentity(left) < workIdentity(right) ? -1 : 1,
      )

      const columns = [
        task.kind,
        task.key,
        task.payload,
        task.runAt,
        task.subjectType,
        task.subjectId,
        task.serialKey,
        task.causedBy,
        task.createdBy,
        task.traceId,
        task.createdAt,
        task.updatedAt,
        ...schema.extraColumns.map((column) => rawSql(column.quoted)),
      ]

      const values = ordered.map((record) => {
        const own = [
          sql`${record.kind}`,
          sql`${record.key}`,
          sql`${toJson(record.payload)}`,
          sql`${record.runAt}`,
          sql`${record.subjectType}`,
          sql`${record.subjectId}`,
          sql`${record.serialKey}`,
          sql`${record.causedBy}`,
          sql`${record.createdBy}`,
          sql`${record.traceId}`,
          sql`${now}`,
          sql`${now}`,
          ...schema.extraColumns.map((column) => extra.insertValue(column, record.extra)),
        ]

        return sql`(${list(own)})`
      })

      const changes = [
        sql`${task.payload} = excluded.${task.payload} || ${stickyPayload(stickyPayloadKeys)}`,
        sql`${task.runAt} = least(live.${task.runAt}, excluded.${task.runAt})`,
        sql`${task.dirty} = live.${task.dirty} or live.${task.state} = ${RUNNING}`,
        sql`${task.updatedAt} = excluded.${task.updatedAt}`,
        ...merged.flatMap((column) => mergeColumn(column, ordered)),
      ]

      const { rows } = await runSql<RecordedTask>(
        tx ?? db,
        // A row this statement inserted has no `xmax`; one it updated carries its own lock there.
        sql`insert into ${tasks} as live (${list(columns)})
          values ${list(values)}
          on conflict (${task.kind}, ${task.key}) where ${isLive}
          do update set ${list(changes)}
          returning live.${task.id} as "id", live.${task.kind} as "kind", live.${task.key} as "key",
            live.${task.state} as "state", live.${task.dirty} as "dirty", (live.xmax = 0) as "created"`,
      )

      const recorded = new Map(rows.map((row) => [workIdentity(row), row]))

      return records.flatMap((record) => recorded.get(workIdentity(record)) ?? [])
    },

    insertStanding: async ({ tasks: standing, now }) => {
      if (standing.length === 0) {
        return
      }

      const values = standing.map(
        (each) =>
          sql`(${each.kind}, ${each.key}, ${each.serialKey}, ${each.runAt}, ${each.createdBy}, true, '{}', ${now}, ${now})`,
      )

      await execute(
        sql`insert into ${tasks} (${list([
          task.kind,
          task.key,
          task.serialKey,
          task.runAt,
          task.createdBy,
          task.standing,
          task.payload,
          task.createdAt,
          task.updatedAt,
        ])})
          values ${list(values)}
          on conflict (${task.kind}, ${task.key}) where ${isLive} do nothing`,
      )
    },

    releaseTasks: ({ kind, keys, subjectType, subjectIds, extraFilters, now }, tx) => {
      const conditions = [
        sql`${task.kind} = ${kind}`,
        sql`(${task.state} = ${RUNNING} or (${task.state} = ${QUEUED} and ${task.waitReason} is not null and ${task.runAt} > ${now}))`,
      ]

      if (keys) {
        conditions.push(sql`${task.key} = any(${keys})`)
      }

      if (subjectType !== undefined) {
        conditions.push(sql`${task.subjectType} = ${subjectType}`)
      }

      if (subjectIds) {
        conditions.push(sql`${task.subjectId} = any(${subjectIds})`)
      }

      for (const [name, value] of Object.entries<any>(extraFilters ?? {})) {
        const column = rawSql((filterColumns.get(name) ?? extra.find(name)).quoted)

        if (value === null) {
          conditions.push(sql`${column} is null`)
        } else if (value !== undefined) {
          conditions.push(
            Array.isArray(value) ? sql`${column} = any(${value})` : sql`${column} = ${value}`,
          )
        }
      }

      return execute(
        sql`update ${tasks} set
            ${task.runAt} = case when ${task.state} = ${QUEUED} then ${now}::timestamptz else ${task.runAt} end,
            ${task.waitReason} = case when ${task.state} = ${QUEUED} then null else ${task.waitReason} end,
            ${task.dirty} = ${task.dirty} or ${task.state} = ${RUNNING},
            ${task.updatedAt} = ${now}
          where ${and(conditions)}`,
        tx,
      )
    },

    findTask: (taskId) =>
      queryTask(sql`select ${taskReader.selection} from ${tasks} where ${task.id} = ${taskId}`),

    findTasks: (taskIds) =>
      queryTasks(
        sql`select ${taskReader.selection} from ${tasks} where ${task.id} = any(${taskIds})`,
      ),

    findAttempts: async ({ taskId, limit }) => {
      const rows = await queryRows<OutboxTaskAttempt>(
        sql`select ${attemptReader.selection} from ${attempts}
          where ${attempt.taskId} = ${taskId}
          order by ${attempt.startedAt} desc, ${attempt.id} desc
          limit ${limit}`,
      )

      return rows.map(attemptReader.read)
    },

    lockTask: (tx, { taskId, claimToken }) =>
      queryTask(
        sql`select ${taskReader.selection} from ${tasks}
          where ${claimToken === undefined ? sql`${task.id} = ${taskId}` : isHeld({ taskId, claimToken })}
          for update`,
        tx,
      ),

    updateTask: async (tx, { taskId, patch }) => {
      const { result, ...columns } = patch

      // SAFETY: a patch only holds columns of the task.
      const entries = Object.entries(columns) as [keyof typeof columns, SqlBinding | undefined][]

      const changes = entries.flatMap(([property, value]) =>
        value === undefined ? [] : [sql`${task[property]} = ${value}`],
      )

      if (result !== undefined) {
        changes.push(sql`${task.result} = ${toJson(result)}`)
      }

      const updated = await queryTask(
        changes.length === 0
          ? sql`select ${taskReader.selection} from ${tasks} where ${task.id} = ${taskId} for update`
          : sql`update ${tasks} set ${list(changes)} where ${task.id} = ${taskId} returning ${taskReader.selection}`,
        tx,
      )

      if (!updated) {
        throw new TaskNotFoundError()
      }

      return updated
    },

    mergePayload: async (tx, { taskId, values }) => {
      await execute(
        sql`update ${tasks} set ${task.payload} = ${task.payload} || ${toJson(values)}::jsonb where ${task.id} = ${taskId}`,
        tx,
      )
    },

    insertAttempts: async (tx, inserted) => {
      if (inserted.length === 0) {
        return
      }

      const values = inserted.map(
        (each) =>
          sql`(${each.taskId}, ${each.number}, ${each.outcome}, ${each.code}, ${each.error}, ${toJson(each.result)}, ${each.workerId}, ${each.actorId}, ${each.reason}, ${each.traceId}, ${each.startedAt}, ${each.endedAt})`,
      )

      await execute(
        sql`insert into ${attempts} (${list([
          attempt.taskId,
          attempt.number,
          attempt.outcome,
          attempt.code,
          attempt.error,
          attempt.result,
          attempt.workerId,
          attempt.actorId,
          attempt.reason,
          attempt.traceId,
          attempt.startedAt,
          attempt.endedAt,
        ])}) values ${list(values)}`,
        tx,
      )
    },

    claimTask: ({ kinds, claimToken, leaseUntil, workerId, now }) =>
      queryTask(
        sql`update ${tasks} set
            ${task.state} = ${RUNNING},
            ${task.claimToken} = ${claimToken},
            ${task.leaseUntil} = ${leaseUntil},
            ${task.workerId} = ${workerId},
            ${task.runs} = ${task.runs} + 1,
            ${task.lastRunAt} = ${now},
            ${task.waitReason} = null,
            ${task.updatedAt} = ${now}
          where ${task.id} = (
            select due.${task.id} from ${tasks} as due
            where due.${task.state} = ${QUEUED}
              and due.${task.kind} = any(${kinds})
              and due.${task.runAt} <= ${now}
              and (due.${task.serialKey} is null or not exists (
                select 1 from ${tasks} as running
                where running.${task.state} = ${RUNNING}
                  and running.${task.serialKey} = due.${task.serialKey}
              ))
            order by due.${task.runAt}, due.${task.id}
            limit 1
            for update of due skip locked
          )
          returning ${taskReader.selection}`,
      ),

    extendLease: async ({ taskId, claimToken, leaseUntil }) => {
      const extended = await execute(
        sql`update ${tasks} set ${task.leaseUntil} = ${leaseUntil} where ${isHeld({ taskId, claimToken })}`,
      )

      return extended > 0
    },

    holdsLease: async ({ taskId, claimToken, leaseAfter }) => {
      const held = await execute(
        sql`select 1 from ${tasks} where ${isHeld({ taskId, claimToken })} and ${task.leaseUntil} > ${leaseAfter}`,
      )

      return held > 0
    },

    lockExpired: (tx, { limit, now }) =>
      queryTasks(
        sql`select ${taskReader.selection} from ${tasks}
          where ${task.state} = ${RUNNING} and ${task.leaseUntil} < ${now}
          order by ${task.leaseUntil}, ${task.id}
          limit ${limit}
          for update skip locked`,
        tx,
      ),

    saveWorker: async ({ id, lanes, now }) => {
      await execute(
        sql`insert into ${workers} (${worker.id}, ${worker.lanes}, ${worker.startedAt}, ${worker.seenAt})
          values (${id}, ${lanes}, ${now}, ${now})
          on conflict (${worker.id}) do update set
            ${worker.lanes} = excluded.${worker.lanes}, ${worker.seenAt} = excluded.${worker.seenAt}`,
      )
    },

    deleteWorker: async (id) => {
      await execute(sql`delete from ${workers} where ${worker.id} = ${id}`)
    },

    deleteStaleWorkers: async ({ seenBefore }) => {
      await execute(sql`delete from ${workers} where ${worker.seenAt} < ${seenBefore}`)
    },

    hasWorker: async ({ seenAfter, lane }) => {
      const conditions = [sql`${worker.seenAt} > ${seenAfter}`]

      if (lane !== undefined) {
        conditions.push(sql`${lane} = any(${worker.lanes})`)
      }

      const found = await execute(sql`select 1 from ${workers} where ${and(conditions)} limit 1`)

      return found > 0
    },

    /** The attempts go with their task, by `on delete cascade`. */
    purgeTasks: ({ states, settledBefore, limit }) =>
      execute(
        sql`with settled as (
            select ${task.id} as id from ${tasks}
            where ${task.state} = any(${states}) and ${task.settledAt} < ${settledBefore}
            order by ${task.settledAt}
            limit ${limit}
            for update skip locked
          )
          delete from ${tasks} as purged using settled where purged.${task.id} = settled.id`,
      ),

    findSubjectTasks: async ({ subjectType, subjectIds, kinds }) => {
      const rows = await queryRows<SubjectTask>(
        sql`select ${task.runAt} as "runAt", ${task.state} as "state",
            ${task.subjectId} as "subjectId", ${task.waitReason} as "waitReason"
          from ${tasks}
          where ${isLive}
            and ${task.subjectType} = ${subjectType}
            and ${task.subjectId} = any(${subjectIds})
            and ${task.kind} = any(${kinds})`,
      )

      return rows.map((row) => ({ ...row, runAt: new Date(row.runAt) }))
    },

    countByKind: async ({ now }) => {
      const rows = await queryRows<TaskKindCount>(
        sql`select ${task.kind} as "kind", ${task.state} as "state", ${task.standing} as "standing",
            count(*)::int as "total",
            (count(*) filter (where ${task.runAt} <= ${now}))::int as "due",
            min(${task.runAt}) filter (where ${task.runAt} <= ${now}) as "oldestDueAt"
          from ${tasks}
          where ${isLive}
          group by 1, 2, 3
          order by 1, 2, 3`,
      )

      return rows.map((row) => ({ ...row, oldestDueAt: toDate(row.oldestDueAt) }))
    },

    findStandingTasks: () =>
      queryTasks(
        sql`select ${taskReader.selection} from ${tasks} where ${task.standing} and ${isLive}`,
      ),

    findOpenFailures: () =>
      queryRows<OpenFailure>(
        sql`select last.${task.id} as "id", last.${task.kind} as "kind", (
            select count(*)::int from ${tasks} as failed
            where failed.${task.kind} = last.${task.kind}
              and failed.${task.key} = last.${task.key}
              and failed.${task.state} = ${FAILED}
              and not exists (
                select 1 from ${tasks} as other
                where other.${task.kind} = last.${task.kind}
                  and other.${task.key} = last.${task.key}
                  and other.${task.state} <> ${FAILED}
                  and (other.${task.createdAt}, other.${task.id}) > (failed.${task.createdAt}, failed.${task.id})
              )
          ) as "failures"
          from ${tasks} as last
          where last.${task.state} = ${FAILED}
            and not last.${task.standing}
            and not exists (
              select 1 from ${tasks} as newer
              where newer.${task.kind} = last.${task.kind}
                and newer.${task.key} = last.${task.key}
                and (newer.${task.createdAt}, newer.${task.id}) > (last.${task.createdAt}, last.${task.id})
            )
          order by last.${task.settledAt} desc nulls last, last.${task.id} desc`,
      ),

    attemptsByHour: ({ since }) =>
      queryRows<HourlyAttempts>(
        sql`select task.${task.kind} as "kind",
            to_char(attempt.${attempt.endedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24":00:00Z"') as "hour",
            ${countOutcomes}
          ${engineAttempts(since)}
          group by 1, 2
          order by 2, 1`,
      ),

    attemptsByDay: async ({ since, timeZone }) => {
      const rows = await queryRows<DailyAttempts>(
        sql`select task.${task.kind} as "kind",
            to_char(attempt.${attempt.endedAt} at time zone ${timeZone}::text, 'YYYY-MM-DD') as "day",
            ${countOutcomes},
            max(attempt.${attempt.endedAt}) as "lastAt"
          ${engineAttempts(since)}
          group by 1, 2
          order by 2, 1`,
      )

      return rows.map((row) => ({ ...row, lastAt: new Date(row.lastAt) }))
    },
  }
}
