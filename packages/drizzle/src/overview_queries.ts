import { TASK_FAILED_OUTCOMES, TASK_STATES, TASK_SUCCEEDED_OUTCOMES } from '@adonis-outbox/core'
import type { OutboxAdapter, OutboxTask, TaskAttemptOutcome } from '@adonis-outbox/core'
import { and, count, desc, eq, gt, gte, inArray, lte, max, ne, notExists, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { AnyPgColumn, PgAsyncDatabase } from 'drizzle-orm/pg-core'
import type { OutboxSchema } from './schema.js'

const { FAILED, QUEUED, RUNNING } = TASK_STATES

/** How many attempts succeeded and failed, among the rows of a group. */
const outcomeCounts = (outcome: AnyPgColumn) => {
  const countOf = (outcomes: readonly TaskAttemptOutcome[]) =>
    sql<number>`count(*) filter (where ${inArray(outcome, [...outcomes])})`.mapWith(Number)

  return { succeeded: countOf(TASK_SUCCEEDED_OUTCOMES), failed: countOf(TASK_FAILED_OUTCOMES) }
}

type OverviewQueries = Pick<
  OutboxAdapter<OutboxTask>,
  | 'attemptsByDay'
  | 'attemptsByHour'
  | 'countByKind'
  | 'findOpenFailures'
  | 'findStandingTasks'
  | 'findSubjectTasks'
>

/** What the overview and `progress` read. */
export const createOverviewQueries = (input: {
  db: PgAsyncDatabase<any, any>
  schema: OutboxSchema
}): OverviewQueries => {
  const { db } = input
  const { taskAttempts, tasks } = input.schema
  const isLive = inArray(tasks.state, [QUEUED, RUNNING])

  /** Operator actions and waits are neither a success nor a failure. */
  const engineAttempts = (since: Date) =>
    and(
      gte(taskAttempts.endedAt, since),
      inArray(taskAttempts.outcome, [...TASK_SUCCEEDED_OUTCOMES, ...TASK_FAILED_OUTCOMES]),
    )

  return {
    async findSubjectTasks({ kinds, subjectIds, subjectType }) {
      return await db
        .select({
          subjectId: tasks.subjectId,
          state: tasks.state,
          runAt: tasks.runAt,
          waitReason: tasks.waitReason,
        })
        .from(tasks)
        .where(
          and(
            eq(tasks.subjectType, subjectType),
            inArray(tasks.subjectId, [...subjectIds]),
            inArray(tasks.kind, [...kinds]),
            isLive,
          ),
        )
    },

    async countByKind({ now }) {
      const isDue = lte(tasks.runAt, now)

      return await db
        .select({
          kind: tasks.kind,
          state: tasks.state,
          standing: tasks.standing,
          total: count(),
          due: sql<number>`count(*) filter (where ${isDue})`.mapWith(Number),
          oldestDueAt: sql<Date | null>`min(${tasks.runAt}) filter (where ${isDue})`.mapWith(
            tasks.runAt,
          ),
        })
        .from(tasks)
        .where(isLive)
        .groupBy(tasks.kind, tasks.state, tasks.standing)
    },

    async findStandingTasks() {
      return await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.standing, true), isLive))
    },

    async findOpenFailures() {
      const newer = alias(tasks, 'newer')
      const earlier = alias(tasks, 'earlier')
      const settled = alias(tasks, 'settled')

      const lastEndedAnotherWay = db
        .select({ at: max(settled.createdAt) })
        .from(settled)
        .where(
          and(eq(settled.kind, tasks.kind), eq(settled.key, tasks.key), ne(settled.state, FAILED)),
        )

      const consecutive = db
        .select({ total: count() })
        .from(earlier)
        .where(
          and(
            eq(earlier.kind, tasks.kind),
            eq(earlier.key, tasks.key),
            eq(earlier.state, FAILED),
            gt(
              earlier.createdAt,
              sql`coalesce((${lastEndedAnotherWay}), '-infinity'::timestamptz)`,
            ),
          ),
        )

      return await db
        .select({
          id: tasks.id,
          kind: tasks.kind,
          failures: sql<number>`(${consecutive})`.mapWith(Number),
        })
        .from(tasks)
        .where(
          and(
            eq(tasks.state, FAILED),
            eq(tasks.standing, false),
            notExists(
              db
                .select({ id: newer.id })
                .from(newer)
                .where(
                  and(
                    eq(newer.kind, tasks.kind),
                    eq(newer.key, tasks.key),
                    gt(newer.createdAt, tasks.createdAt),
                  ),
                ),
            ),
          ),
        )
        .orderBy(desc(tasks.settledAt), desc(tasks.id))
    },

    async attemptsByHour({ since }) {
      const bucket = sql`date_trunc('hour', ${taskAttempts.endedAt} at time zone 'UTC')`

      return await db
        .select({
          kind: tasks.kind,
          hour: sql<string>`to_char(${bucket}, 'YYYY-MM-DD"T"HH24:00:00"Z"')`,
          ...outcomeCounts(taskAttempts.outcome),
        })
        .from(taskAttempts)
        .innerJoin(tasks, eq(tasks.id, taskAttempts.taskId))
        .where(engineAttempts(since))
        .groupBy(tasks.kind, bucket)
        .orderBy(bucket, tasks.kind)
    },

    async attemptsByDay({ since, timeZone }) {
      // The time zone is bound once: Postgres takes two parameters for two different expressions,
      // so a day computed in both the selection and the grouping would not match itself.
      const attempts = db
        .select({
          kind: tasks.kind,
          day: sql<string>`to_char(${taskAttempts.endedAt} at time zone ${timeZone}, 'YYYY-MM-DD')`.as(
            'day',
          ),
          outcome: taskAttempts.outcome,
          endedAt: taskAttempts.endedAt,
        })
        .from(taskAttempts)
        .innerJoin(tasks, eq(tasks.id, taskAttempts.taskId))
        .where(engineAttempts(since))
        .as('attempts')

      return await db
        .select({
          kind: attempts.kind,
          day: attempts.day,
          ...outcomeCounts(attempts.outcome),
          lastAt: sql<Date>`max(${attempts.endedAt})`.mapWith(taskAttempts.endedAt),
        })
        .from(attempts)
        .groupBy(attempts.kind, attempts.day)
        .orderBy(attempts.day, attempts.kind)
    },
  }
}
