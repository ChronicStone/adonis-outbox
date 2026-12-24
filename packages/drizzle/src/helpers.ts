import { TASK_OPERATOR_CODES, TASK_STATES } from '@adonis-outbox/core'
import { and, inArray, isNotNull, sql } from 'drizzle-orm'
import type { SQL, SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { statusColumn } from './delivery_definition.js'
import type { DrizzleDeliveryDefinition } from './delivery_definition.js'
import { taskStateList } from './schema.js'
import type { OutboxSchema } from './schema.js'

/**
 * For a query that looks for work nobody recorded: true when no task of this kind and key is open
 * (queued, running, or failed and waiting for an operator), nor ignored by an operator without a
 * newer task since.
 *
 * ```ts
 * db.select().from(exports).where(
 *   withoutOpenTask({ tasks, kind: 'exports.build', key: exports.id }),
 * )
 * ```
 *
 * The `key` is read as text, so a uuid or number column is given as it is.
 */
export const withoutOpenTask = (input: {
  tasks: OutboxSchema['tasks']
  kind: string
  key: SQLWrapper | string
}): SQL => {
  const { kind, tasks } = input
  const key = sql`cast(${input.key} as text)`
  const ignored = alias(tasks, 'ignored')
  const newer = alias(tasks, 'newer')
  const open = taskStateList([TASK_STATES.QUEUED, TASK_STATES.RUNNING, TASK_STATES.FAILED])

  return sql`(not exists (
    select 1 from ${tasks}
    where ${tasks.kind} = ${kind}
      and ${tasks.key} = ${key}
      and ${tasks.state} in (${open})
  ) and not exists (
    select 1 from ${tasks} as ${sql.identifier('ignored')}
    where ${ignored.kind} = ${kind}
      and ${ignored.key} = ${key}
      and ${ignored.state} = ${TASK_STATES.CANCELLED}
      and ${ignored.code} = ${TASK_OPERATOR_CODES.IGNORE}
      and not exists (
        select 1 from ${tasks} as ${sql.identifier('newer')}
        where ${newer.kind} = ${kind}
          and ${newer.key} = ${key}
          and ${newer.createdAt} > ${ignored.createdAt}
      )
  ))`
}

/**
 * The deliveries still to send whose task was lost or never recorded. A failed delivery is left
 * out: it waits for an operator.
 */
export const untaskedDelivery = (input: {
  tasks: OutboxSchema['tasks']
  definition: DrizzleDeliveryDefinition
}): SQL | undefined => {
  const { statuses, table, taskKind } = input.definition

  return and(
    inArray(statusColumn(table), [statuses.PLANNED, statuses.PROCESSING]),
    table.plannedAt ? isNotNull(table.plannedAt) : undefined,
    withoutOpenTask({ tasks: input.tasks, kind: taskKind, key: table.id }),
  )
}
