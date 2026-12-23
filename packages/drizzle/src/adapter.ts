import { OutboxError, TASK_STATES, TaskNotFoundError } from '@adonis-outbox/core'
import type { OutboxAdapter, OutboxTask } from '@adonis-outbox/core'
import {
  and,
  asc,
  desc,
  eq,
  getColumns,
  gt,
  inArray,
  is,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm'
import { alias, PgAsyncTransaction } from 'drizzle-orm/pg-core'
import type { AnyPgColumn, PgAsyncDatabase } from 'drizzle-orm/pg-core'
import { createOverviewQueries } from './overview_queries.js'
import { applicationTaskColumns, isLiveTask } from './schema.js'
import type { OutboxSchema } from './schema.js'
import type {
  DrizzleAdapterOptions,
  InferDrizzleTransaction,
  InferOutboxExtraFilters,
  InferOutboxExtraInput,
  InferOutboxTaskRow,
} from './types.js'

/** A Drizzle database over any Postgres driver, or one of its transactions. */
export type DrizzleDatabase = PgAsyncDatabase<any, any>

/** An adapter whose rows, transaction, record input and filters are those of the schema. */
export interface DrizzleOutboxAdapter<
  TDb extends DrizzleDatabase = DrizzleDatabase,
  TSchema extends OutboxSchema = OutboxSchema,
> extends OutboxAdapter<
  InferOutboxTaskRow<TSchema>,
  InferDrizzleTransaction<TDb>,
  InferOutboxExtraInput<TSchema>,
  InferOutboxExtraFilters<TSchema>
> {
  readonly db: TDb
  readonly schema: TSchema
  readonly listenUrl: string | undefined
}

type CreateDrizzleAdapter = <TDb extends DrizzleDatabase, TSchema extends OutboxSchema>(
  options: DrizzleAdapterOptions<TDb, TSchema>,
) => DrizzleOutboxAdapter<TDb, TSchema>

/** Any adapter over any schema: what the queries are written against. */
type AnyOutboxAdapter = OutboxAdapter<OutboxTask, DrizzleDatabase, any, any>

/** The options without the types of the application's columns. */
interface AnyDrizzleAdapterOptions {
  db: DrizzleDatabase
  schema: OutboxSchema
  conflictMergeColumns?: readonly string[]
  actorColumn?: string
  listenUrl?: string
}

const { QUEUED, RUNNING } = TASK_STATES

/** The value an `ON CONFLICT` update would have inserted. */
const excluded = (column: AnyPgColumn) => sql`excluded.${sql.identifier(column.name)}`

const unknownColumn = (name: string, table: string) =>
  new OutboxError(`The outbox schema has no column ${name} in ${table}.`, {
    code: 'E_OUTBOX_COLUMN',
  })

const workIdentity = (work: { kind: string; key: string }) => JSON.stringify([work.kind, work.key])

const byIdentity = (left: { kind: string; key: string }, right: { kind: string; key: string }) =>
  workIdentity(left) < workIdentity(right) ? -1 : 1

const given = (values: any) =>
  Object.entries<any>(values).filter(([, value]) => value !== undefined)

/** The application's own task columns: what a record gives them, and how `release` reads them. */
const createApplicationColumns = (schema: OutboxSchema) => {
  const columns = applicationTaskColumns(schema)

  const find = (name: string) => {
    const column = columns.get(name)

    if (!column) {
      throw unknownColumn(name, '`tasks`')
    }

    return column
  }

  return {
    find,

    /** Never an engine column, so a record cannot overwrite one. */
    values: (extra: any) => {
      const entries = given(extra)

      for (const [name] of entries) {
        find(name)
      }

      return Object.fromEntries(entries)
    },

    filters: (filters: any) =>
      given(filters).map(([name, value]) => {
        const column = find(name)

        if (value === null) {
          return isNull(column)
        }

        return Array.isArray(value) ? inArray(column, value) : eq(column, value)
      }),
  }
}

const createReleases = ({ db, schema }: AnyDrizzleAdapterOptions) => {
  const { tasks } = schema
  const application = createApplicationColumns(schema)
  const isQueued = eq(tasks.state, QUEUED)

  return {
    async releaseTasks({ extraFilters, keys, kind, now, subjectIds, subjectType }, tx = db) {
      const released = await tx
        .update(tasks)
        .set({
          runAt: sql`case when ${isQueued} then ${sql.param(now, tasks.runAt)}::timestamptz else ${tasks.runAt} end`,
          waitReason: sql`case when ${isQueued} then null else ${tasks.waitReason} end`,
          dirty: sql`${tasks.dirty} or ${tasks.state} = ${RUNNING}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(tasks.kind, kind),
            or(
              and(isQueued, isNotNull(tasks.waitReason), gt(tasks.runAt, now)),
              eq(tasks.state, RUNNING),
            ),
            keys && inArray(tasks.key, [...keys]),
            subjectType === undefined ? undefined : eq(tasks.subjectType, subjectType),
            subjectIds && inArray(tasks.subjectId, [...subjectIds]),
            ...application.filters(extraFilters ?? {}),
          ),
        )
        .returning({ id: tasks.id })

      return released.length
    },
  } satisfies Partial<AnyOutboxAdapter>
}

const createRecords = ({ conflictMergeColumns = [], db, schema }: AnyDrizzleAdapterOptions) => {
  const { tasks } = schema
  const application = createApplicationColumns(schema)

  const mergedColumns = Object.fromEntries(
    conflictMergeColumns.map((name) => {
      const column = application.find(name)

      return [name, sql`coalesce(${excluded(column)}, ${column})`]
    }),
  )

  /** The new payload, then the markers a run left on the live task: they outlive a merged request. */
  const mergedPayload = (stickyPayloadKeys: readonly string[]) => {
    if (stickyPayloadKeys.length === 0) {
      return excluded(tasks.payload)
    }

    const keys = sql.join(
      stickyPayloadKeys.map((key) => sql`${key}`),
      sql`, `,
    )

    // Only a marker that is null itself is dropped: what it holds is kept as it is.
    return sql`${excluded(tasks.payload)} || coalesce((
      select jsonb_object_agg(marker.key, marker.value)
      from jsonb_each(${tasks.payload}) as marker
      where marker.key in (${keys}) and marker.value <> 'null'::jsonb
    ), '{}'::jsonb)`
  }

  return {
    async insertTasks({ now, records, stickyPayloadKeys }, tx = db) {
      if (records.length === 0) {
        return []
      }

      const rows = await tx
        .insert(tasks)
        .values(
          // Always locked in the same order, so two batches that share tasks never deadlock.
          records.toSorted(byIdentity).map(({ extra, ...record }) => ({
            ...application.values(extra),
            ...record,
          })),
        )
        .onConflictDoUpdate({
          target: [tasks.kind, tasks.key],
          targetWhere: isLiveTask(tasks),
          set: {
            ...mergedColumns,
            payload: mergedPayload(stickyPayloadKeys),
            runAt: sql`least(${tasks.runAt}, ${excluded(tasks.runAt)})`,
            dirty: sql`${tasks.dirty} or ${tasks.state} = ${RUNNING}`,
            updatedAt: now,
          },
        })
        .returning({
          id: tasks.id,
          kind: tasks.kind,
          key: tasks.key,
          state: tasks.state,
          dirty: tasks.dirty,
          // Postgres stamps `xmax` on a row it updated, and leaves 0 on one it inserted.
          created: sql<boolean>`(xmax = 0)`,
        })

      const positions = new Map(
        records.map((record, position) => [workIdentity(record), position] as const),
      )

      const positionOf = (work: { kind: string; key: string }) =>
        positions.get(workIdentity(work)) ?? 0

      return rows.toSorted((left, right) => positionOf(left) - positionOf(right))
    },

    async insertStanding({ tasks: standing }) {
      if (standing.length === 0) {
        return
      }

      await db
        .insert(tasks)
        .values(standing.map((task) => ({ ...task, standing: true })))
        .onConflictDoNothing({ target: [tasks.kind, tasks.key], where: isLiveTask(tasks) })
    },
  } satisfies Partial<AnyOutboxAdapter>
}

const createAttempts = ({ actorColumn, db, schema }: AnyDrizzleAdapterOptions) => {
  const { taskAttempts } = schema
  const actorName = actorColumn ?? schema.actorColumn

  const actor = Object.entries<AnyPgColumn>(getColumns(taskAttempts)).find(
    ([name]) => name === actorName,
  )?.[1]

  if (!actor) {
    throw unknownColumn(actorName, '`taskAttempts`')
  }

  /** Named one by one, because the actor column has the name the application chose. */
  const columns = {
    taskId: taskAttempts.taskId,
    number: taskAttempts.number,
    outcome: taskAttempts.outcome,
    code: taskAttempts.code,
    error: taskAttempts.error,
    result: taskAttempts.result,
    workerId: taskAttempts.workerId,
    reason: taskAttempts.reason,
    traceId: taskAttempts.traceId,
    startedAt: taskAttempts.startedAt,
    endedAt: taskAttempts.endedAt,
  }

  return {
    async insertAttempts(tx, attempts) {
      if (attempts.length === 0) {
        return
      }

      // The list of columns is only known here, so drizzle cannot check the rows against it.
      const connection: any = tx

      await connection
        .insert(taskAttempts, ...Object.keys(columns), actorName)
        .values(attempts.map(({ actorId, ...attempt }) => ({ ...attempt, [actorName]: actorId })))
    },

    async findAttempts({ limit, taskId }) {
      return await db
        .select({ id: taskAttempts.id, ...columns, actorId: sql<string | null>`${actor}` })
        .from(taskAttempts)
        .where(eq(taskAttempts.taskId, taskId))
        .orderBy(desc(taskAttempts.startedAt), desc(taskAttempts.id))
        .limit(limit)
    },
  } satisfies Partial<AnyOutboxAdapter>
}

const createTasks = ({ db, schema }: AnyDrizzleAdapterOptions) => {
  const { tasks } = schema

  return {
    async findTask(taskId) {
      const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId))

      return task ?? null
    },

    async findTasks(taskIds) {
      return await db
        .select()
        .from(tasks)
        .where(inArray(tasks.id, [...taskIds]))
    },

    async lockTask(tx, { claimToken, taskId }) {
      const [task] = await tx
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.id, taskId),
            claimToken === undefined
              ? undefined
              : and(eq(tasks.state, RUNNING), eq(tasks.claimToken, claimToken)),
          ),
        )
        .for('update')

      return task ?? null
    },

    async updateTask(tx, { patch, taskId }) {
      // Checked against the schema of its kind by the engine. Absent, the column keeps its value.
      const result: any = patch.result

      const [task] = await tx
        .update(tasks)
        .set({ ...patch, result })
        .where(eq(tasks.id, taskId))
        .returning()

      if (!task) {
        throw new TaskNotFoundError()
      }

      return task
    },

    async mergePayload(tx, { taskId, values }) {
      await tx
        .update(tasks)
        .set({ payload: sql`${tasks.payload} || ${sql.param(values, tasks.payload)}::jsonb` })
        .where(eq(tasks.id, taskId))
    },

    async purgeTasks({ limit, settledBefore, states }) {
      const old = db.$with('old').as(
        db
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(inArray(tasks.state, [...states]), lt(tasks.settledAt, settledBefore)))
          .limit(limit)
          // A failed task an operator is requeueing right now is left alone.
          .for('update', { skipLocked: true }),
      )

      // The attempts go with their task, by the foreign key.
      const purged = await db
        .with(old)
        .delete(tasks)
        .where(inArray(tasks.id, db.select({ id: old.id }).from(old)))
        .returning({ id: tasks.id })

      return purged.length
    },
  } satisfies Partial<AnyOutboxAdapter>
}

const createClaims = ({ db, schema }: AnyDrizzleAdapterOptions) => {
  const { tasks } = schema
  const holder = alias(tasks, 'running_task')

  const isClaimed = (input: { taskId: string; claimToken: string }) =>
    and(
      eq(tasks.id, input.taskId),
      eq(tasks.state, RUNNING),
      eq(tasks.claimToken, input.claimToken),
    )

  return {
    async claimTask({ claimToken, kinds, leaseUntil, now, workerId }) {
      return await db.transaction(async (tx) => {
        const [candidate] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.state, QUEUED),
              lte(tasks.runAt, now),
              inArray(tasks.kind, [...kinds]),
              or(
                isNull(tasks.serialKey),
                notExists(
                  tx
                    .select({ id: holder.id })
                    .from(holder)
                    .where(and(eq(holder.state, RUNNING), eq(holder.serialKey, tasks.serialKey))),
                ),
              ),
            ),
          )
          .orderBy(asc(tasks.runAt), asc(tasks.id))
          .limit(1)
          .for('update', { skipLocked: true })

        if (!candidate) {
          return null
        }

        const [claimed] = await tx
          .update(tasks)
          .set({
            state: RUNNING,
            claimToken,
            leaseUntil,
            workerId,
            runs: sql`${tasks.runs} + 1`,
            lastRunAt: now,
            waitReason: null,
            updatedAt: now,
          })
          .where(eq(tasks.id, candidate.id))
          .returning()

        return claimed ?? null
      })
    },

    async extendLease({ claimToken, leaseUntil, taskId }) {
      const extended = await db
        .update(tasks)
        .set({ leaseUntil })
        .where(isClaimed({ taskId, claimToken }))
        .returning({ id: tasks.id })

      return extended.length > 0
    },

    async holdsLease({ claimToken, leaseAfter, taskId }) {
      const held = await db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(isClaimed({ taskId, claimToken }), gt(tasks.leaseUntil, leaseAfter)))

      return held.length > 0
    },

    async lockExpired(tx, { limit, now }) {
      return await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.state, RUNNING), lt(tasks.leaseUntil, now)))
        .orderBy(asc(tasks.leaseUntil))
        .limit(limit)
        .for('update', { skipLocked: true })
    },
  } satisfies Partial<AnyOutboxAdapter>
}

const createWorkers = ({ db, schema }: AnyDrizzleAdapterOptions) => {
  const { taskWorkers } = schema

  return {
    async saveWorker({ id, lanes, now }) {
      await db
        .insert(taskWorkers)
        .values({ id, lanes: [...lanes], startedAt: now, seenAt: now })
        .onConflictDoUpdate({ target: taskWorkers.id, set: { lanes: [...lanes], seenAt: now } })
    },

    async deleteWorker(id) {
      await db.delete(taskWorkers).where(eq(taskWorkers.id, id))
    },

    async deleteStaleWorkers({ seenBefore }) {
      await db.delete(taskWorkers).where(lt(taskWorkers.seenAt, seenBefore))
    },

    async hasWorker({ lane, seenAfter }) {
      const seen = await db
        .select({ id: taskWorkers.id })
        .from(taskWorkers)
        .where(
          and(
            gt(taskWorkers.seenAt, seenAfter),
            lane === undefined ? undefined : sql`${lane} = any(${taskWorkers.lanes})`,
          ),
        )
        .limit(1)

      return seen.length > 0
    },
  } satisfies Partial<AnyOutboxAdapter>
}

/**
 * The adapter over a Drizzle database. Its types come from the schema and the database: `recordIn`
 * takes the application's columns and its transaction, `release` filters on those columns, and
 * handlers read them on the task.
 *
 * ```ts
 * const adapter = createDrizzleAdapter({ db, schema: outboxSchema })
 * const outbox = new OutboxService({ registry, adapter })
 * ```
 */
// The queries only know the engine's columns, so `CreateDrizzleAdapter` restates what the schema adds.
export const createDrizzleAdapter: CreateDrizzleAdapter = (
  options: AnyDrizzleAdapterOptions,
): any => {
  const { db, listenUrl, schema } = options

  return {
    db,
    schema,
    listenUrl,

    async transaction(run) {
      return await db.transaction(run)
    },

    // The base class of the transactions of every Postgres driver, savepoints included.
    isTransaction: (tx) => is(tx, PgAsyncTransaction),

    async notify(channel, tx = db, payload = '') {
      await tx.execute(sql`select pg_notify(${channel}, ${payload})`)
    },

    ...createRecords(options),
    ...createReleases(options),
    ...createTasks(options),
    ...createAttempts(options),
    ...createClaims(options),
    ...createWorkers(options),
    ...createOverviewQueries({ db, schema }),
  } satisfies AnyOutboxAdapter & Pick<AnyDrizzleAdapterOptions, 'db' | 'listenUrl' | 'schema'>
}
