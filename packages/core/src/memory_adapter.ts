import type {
  DeliveryPatch,
  DeliveryRecipientPatch,
  DeliveryStore,
  InboxMessage,
  InboxStore,
  OutboxAdapter,
  TaskInsert,
} from './adapter.js'
import {
  DELIVERY_RECIPIENT_STATUSES,
  DELIVERY_STATUSES,
  DELIVERY_UNCERTAIN,
  TASK_FAILED_OUTCOMES,
  TASK_STATES,
  TASK_SUCCEEDED_OUTCOMES,
} from './constants.js'
import { TaskNotFoundError } from './errors.js'
import { MemoryDatabase } from './memory_database.js'
import { memoryIds } from './memory_ids.js'
import { MemoryTable } from './memory_table.js'
import { MemoryTransaction } from './memory_transaction.js'
import { MemoryUniqueViolationError } from './memory_unique_violation_error.js'
import { jsonCopy } from './schema.js'
import type {
  DeliveryRecipientStatus,
  DeliveryStatus,
  OutboxTask,
  OutboxTaskAttempt,
  OutboxTaskColumns,
  RecordedTask,
  TaskAttemptOutcome,
} from './types.js'

export interface MemoryWorker {
  id: string
  lanes: string[]
  startedAt: Date
  seenAt: Date
}

export interface MemoryAdapterOptions<
  TExtra extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
> {
  database?: MemoryDatabase
  /**
   * Application columns a merged record updates when it gives them a value. The others keep what the
   * live task has.
   */
  coalesceColumns?: readonly (keyof TExtra & string)[]
  /** Applies the `extraFilters` of `release`. Without it, they are refused. */
  matchesFilters?: (task: OutboxTask & TExtra, filters: TExtraFilters) => boolean
}

export interface MemoryAdapter<
  TExtra extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
> extends OutboxAdapter<OutboxTask & TExtra, MemoryTransaction, Partial<TExtra>, TExtraFilters> {
  readonly database: MemoryDatabase
  /** Every committed notification, by channel, oldest first. */
  readonly notifications: readonly string[]
  /** What each of `notifications` carried, in the same order. Empty for a recorded task. */
  readonly notificationPayloads: readonly string[]
  /** The committed rows, for assertions. */
  tasks: () => (OutboxTask & TExtra)[]
  attempts: () => OutboxTaskAttempt[]
  workers: () => MemoryWorker[]
}

const isLive = (task: Pick<OutboxTaskColumns, 'state'>) =>
  task.state === TASK_STATES.QUEUED || task.state === TASK_STATES.RUNNING

/** Names a piece of work, for the lock of its live task. */
const workKey = (work: { kind: string; key: string }) =>
  `work:${JSON.stringify([work.kind, work.key])}`

/** The UTC hour of a date, as the overview writes it. */
const hourOf = (date: Date) => `${date.toISOString().slice(0, 13)}:00:00Z`

const patched = <TRow extends { attemptCount: number }>(
  row: TRow,
  { attemptCount, ...patch }: DeliveryPatch | DeliveryRecipientPatch,
): TRow => ({
  ...row,
  ...patch,
  attemptCount:
    attemptCount === 'increment' ? row.attemptCount + 1 : (attemptCount ?? row.attemptCount),
})

const compare = (left: string, right: string) => {
  if (left === right) {
    return 0
  }

  return left < right ? -1 : 1
}

const byId = (left: { id: string }, right: { id: string }) => compare(left.id, right.id)

/** Ids settle a tie: a JavaScript date only has milliseconds, where Postgres has microseconds. */
const isNewer = (
  left: Pick<OutboxTaskColumns, 'id' | 'createdAt'>,
  right: Pick<OutboxTaskColumns, 'id' | 'createdAt'>,
) => (left.createdAt.getTime() - right.createdAt.getTime() || byId(left, right)) > 0

const groupBy = <TItem>(items: readonly TItem[], keyOf: (item: TItem) => string) => {
  const groups = new Map<string, [TItem, ...TItem[]]>()

  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)

    if (group) {
      group.push(item)
    } else {
      groups.set(key, [item])
    }
  }

  return [...groups.values()]
}

const totals = (attempts: readonly { succeeded: number; failed: number }[]) => ({
  succeeded: attempts.reduce((total, attempt) => total + attempt.succeeded, 0),
  failed: attempts.reduce((total, attempt) => total + attempt.failed, 0),
})

/**
 * An adapter without a database, for tests. It keeps the guarantees the engine relies on: one live
 * task for each kind and key, one running task for each serial key, claims fenced by their token,
 * hidden uncommitted writes, and row locks.
 *
 * `TExtra` types the application's own task columns.
 */
export const createMemoryAdapter = <
  TExtra extends object = Record<never, never>,
  TExtraFilters extends object = Record<never, never>,
>(
  options: MemoryAdapterOptions<TExtra, TExtraFilters> = {},
): MemoryAdapter<TExtra, TExtraFilters> => {
  type Task = OutboxTask & TExtra

  type Tx = MemoryTransaction

  const database = options.database ?? new MemoryDatabase()
  const tasks = new MemoryTable<Task>('tasks')
  const attempts = new MemoryTable<OutboxTaskAttempt>('attempts')
  const workers = new MemoryTable<MemoryWorker>('workers')
  const notifications: string[] = []
  const notificationPayloads: string[] = []
  const nextId = memoryIds()

  /** Locks the live task of this work, or the right to insert it. */
  const lockWork = async (tx: Tx, work: { kind: string; key: string }) => {
    await database.lock(tx, workKey(work))

    const find = () =>
      tasks.select(
        (task) => task.kind === work.kind && task.key === work.key && isLive(task),
        tx,
      )[0]

    for (let live = find(); live; live = find()) {
      await database.lock(tx, tasks.lockKey(live.id))

      const current = tasks.get(live.id, tx)

      // It may have ended while its lock was awaited: the work is then free again.
      if (current && isLive(current)) {
        return current
      }
    }

    return null
  }

  const lockTask = async (tx: Tx, taskId: string) => {
    await database.lock(tx, tasks.lockKey(taskId))

    return tasks.get(taskId, tx)
  }

  /** Writes a task that becomes live or running again, unless its unique keys are taken. */
  const saveTask = (tx: Tx, task: Task) => {
    // Only the rows that would clash are copied, not every live task.
    const clashes = (matches: (other: Task) => boolean) =>
      tasks.select((other) => other.id !== task.id && isLive(other) && matches(other), tx).length >
      0

    if (isLive(task) && clashes((other) => other.kind === task.kind && other.key === task.key)) {
      throw new MemoryUniqueViolationError(
        `A live task already exists for ${task.kind}:${task.key}.`,
      )
    }

    if (
      task.state === TASK_STATES.RUNNING &&
      task.serialKey !== null &&
      clashes((other) => other.state === TASK_STATES.RUNNING && other.serialKey === task.serialKey)
    ) {
      throw new MemoryUniqueViolationError(`A task already runs with the key ${task.serialKey}.`)
    }

    tasks.put(tx, task)
  }

  const newTask = (
    input: Omit<TaskInsert, 'extra'> & { extra: object; standing: boolean },
    now: Date,
  ): Task => {
    const { extra, payload, ...columns } = input

    const task: OutboxTask = {
      ...extra,
      ...columns,
      payload: jsonCopy(payload),
      id: nextId(),
      state: TASK_STATES.QUEUED,
      attempts: 0,
      runs: 0,
      consecutiveFailures: 0,
      claimToken: null,
      leaseUntil: null,
      workerId: null,
      dirty: false,
      waitReason: null,
      code: null,
      result: null,
      lastRunAt: null,
      lastOkAt: null,
      createdAt: now,
      updatedAt: now,
      settledAt: null,
    }

    // SAFETY: `extra` holds the application's columns. One the caller left out reads as `undefined`.
    return task as Task
  }

  /** What a merged record changes on the live task. */
  const mergeRecord = (
    live: Task,
    record: TaskInsert<Partial<TExtra>>,
    input: { stickyPayloadKeys: readonly string[]; now: Date },
  ): Task => {
    const sticky = input.stickyPayloadKeys.flatMap((key) =>
      (live.payload[key] ?? null) === null ? [] : [[key, live.payload[key]] as const],
    )

    const extra = (options.coalesceColumns ?? []).flatMap((column) => {
      const value: unknown = record.extra[column]

      return value === undefined || value === null ? [] : [[column, value] as const]
    })

    return {
      ...live,
      ...Object.fromEntries(extra),
      payload: { ...jsonCopy(record.payload), ...Object.fromEntries(sticky) },
      runAt: record.runAt < live.runAt ? record.runAt : live.runAt,
      dirty: live.dirty || live.state === TASK_STATES.RUNNING,
      updatedAt: input.now,
    }
  }

  const engineAttempts = (since: Date) => {
    const succeeded: readonly TaskAttemptOutcome[] = TASK_SUCCEEDED_OUTCOMES
    const failed: readonly TaskAttemptOutcome[] = TASK_FAILED_OUTCOMES

    return attempts
      .select((attempt) => attempt.endedAt >= since)
      .flatMap((attempt) => {
        const kind = tasks.get(attempt.taskId)?.kind

        const counts = {
          succeeded: succeeded.includes(attempt.outcome) ? 1 : 0,
          failed: failed.includes(attempt.outcome) ? 1 : 0,
        }

        return kind && counts.succeeded + counts.failed > 0
          ? [{ kind, endedAt: attempt.endedAt, ...counts }]
          : []
      })
  }

  return {
    database,
    notifications,
    notificationPayloads,
    tasks: () => tasks.select(() => true).toSorted(byId),
    attempts: () => attempts.select(() => true).toSorted(byId),
    workers: () => workers.select(() => true),

    transaction: (run) => database.transaction(run),
    isTransaction: (tx) => tx instanceof MemoryTransaction,

    async notify(channel, tx, payload = '') {
      await database.within(tx, (own) => {
        own.afterCommit.push(() => {
          notifications.push(channel)
          notificationPayloads.push(payload)
        })
      })
    },

    async insertTasks({ records, stickyPayloadKeys, now }, tx) {
      return await database.within(tx, async (own) => {
        const recorded: RecordedTask[] = []

        for (const record of records) {
          const live = await lockWork(own, record)

          const task = live
            ? mergeRecord(live, record, { stickyPayloadKeys, now })
            : newTask({ ...record, standing: false }, now)

          saveTask(own, task)
          recorded.push({
            id: task.id,
            kind: task.kind,
            key: task.key,
            state: task.state,
            dirty: task.dirty,
            created: !live,
          })
        }

        return recorded
      })
    },

    async insertStanding({ tasks: standing, now }) {
      await database.transaction(async (tx) => {
        for (const task of standing) {
          if (!(await lockWork(tx, task))) {
            saveTask(
              tx,
              newTask(
                {
                  ...task,
                  payload: {},
                  subjectType: null,
                  subjectId: null,
                  causedBy: null,
                  traceId: null,
                  extra: {},
                  standing: true,
                },
                now,
              ),
            )
          }
        }
      })
    },

    async releaseTasks({ kind, keys, subjectType, subjectIds, extraFilters, now }, tx) {
      if (extraFilters && !options.matchesFilters) {
        throw new Error('The memory adapter needs `matchesFilters` to apply extra filters.')
      }

      const matches = (task: Task) =>
        task.kind === kind &&
        ((task.state === TASK_STATES.QUEUED && task.waitReason !== null && task.runAt > now) ||
          task.state === TASK_STATES.RUNNING) &&
        (!keys || keys.includes(task.key)) &&
        (subjectType === undefined || task.subjectType === subjectType) &&
        (!subjectIds || (task.subjectId !== null && subjectIds.includes(task.subjectId))) &&
        (!extraFilters || options.matchesFilters?.(task, extraFilters) === true)

      return await database.within(tx, async (own) => {
        let released = 0

        for (const { id } of tasks.select(matches, own)) {
          const task = await lockTask(own, id)

          if (task && matches(task)) {
            tasks.put(own, {
              ...task,
              ...(task.state === TASK_STATES.QUEUED
                ? { runAt: now, waitReason: null }
                : { dirty: true }),
              updatedAt: now,
            })
            released += 1
          }
        }

        return released
      })
    },

    findTask: (taskId) => Promise.try(() => tasks.get(taskId)),
    findTasks: (taskIds) => Promise.try(() => tasks.select((task) => taskIds.includes(task.id))),
    findAttempts: ({ taskId, limit }) =>
      Promise.try(() =>
        attempts
          .select((attempt) => attempt.taskId === taskId)
          .toSorted(
            (left, right) =>
              right.startedAt.getTime() - left.startedAt.getTime() || byId(right, left),
          )
          .slice(0, limit),
      ),

    async lockTask(tx, { taskId, claimToken }) {
      const task = await lockTask(tx, taskId)

      const held =
        claimToken === undefined ||
        (task?.state === TASK_STATES.RUNNING && task.claimToken === claimToken)

      return held ? task : null
    },

    async updateTask(tx, { taskId, patch }) {
      const task = await lockTask(tx, taskId)

      if (!task) {
        throw new TaskNotFoundError()
      }

      const changes =
        'result' in patch ? { ...patch, result: jsonCopy(patch.result ?? null) } : patch

      // SAFETY: a patch only holds engine columns, and the engine checked the result it stores.
      const updated = { ...task, ...changes } as Task

      if (!isLive(task) && isLive(updated)) {
        // Waits for a task being recorded for the same work, as a unique index does.
        await database.lock(tx, workKey(updated))
      }

      saveTask(tx, updated)

      return structuredClone(updated)
    },

    async mergePayload(tx, { taskId, values }) {
      const task = await lockTask(tx, taskId)

      if (task) {
        tasks.put(tx, { ...task, payload: { ...task.payload, ...jsonCopy(values) } })
      }
    },

    insertAttempts: (tx, inserted) =>
      Promise.try(() => {
        for (const attempt of inserted) {
          attempts.put(tx, { ...attempt, id: nextId(), result: jsonCopy(attempt.result ?? null) })
        }
      }),

    async claimTask({ kinds, claimToken, leaseUntil, workerId, now }) {
      return await database.transaction((tx) => {
        const isDue = (task: Task) =>
          task.state === TASK_STATES.QUEUED && task.runAt <= now && kinds.includes(task.kind)

        const running = new Set(
          tasks.select((task) => task.state === TASK_STATES.RUNNING).map((task) => task.serialKey),
        )

        const due = tasks
          .select(
            (task) => isDue(task) && (task.serialKey === null || !running.has(task.serialKey)),
          )
          .toSorted(
            (left, right) => left.runAt.getTime() - right.runAt.getTime() || byId(left, right),
          )

        const candidate = due.find(
          (task) =>
            database.tryLock(tx, tasks.lockKey(task.id)) &&
            (task.serialKey === null || database.tryLock(tx, `serial:${task.serialKey}`)),
        )

        if (!candidate) {
          return null
        }

        const claimed: Task = {
          ...candidate,
          state: TASK_STATES.RUNNING,
          claimToken,
          leaseUntil,
          workerId,
          runs: candidate.runs + 1,
          lastRunAt: now,
          waitReason: null,
          updatedAt: now,
        }

        saveTask(tx, claimed)

        return structuredClone(claimed)
      })
    },

    async extendLease({ taskId, claimToken, leaseUntil }) {
      return await database.transaction(async (tx) => {
        const task = await lockTask(tx, taskId)

        if (task?.state !== TASK_STATES.RUNNING || task.claimToken !== claimToken) {
          return false
        }

        tasks.put(tx, { ...task, leaseUntil })

        return true
      })
    },

    holdsLease: ({ taskId, claimToken, leaseAfter }) =>
      Promise.try(() => {
        const task = tasks.get(taskId)

        return (
          task?.state === TASK_STATES.RUNNING &&
          task.claimToken === claimToken &&
          task.leaseUntil !== null &&
          task.leaseUntil > leaseAfter
        )
      }),

    lockExpired: (tx, { now, limit }) =>
      Promise.try(() => {
        const leaseEnd = (task: Task) => task.leaseUntil?.getTime() ?? Number.POSITIVE_INFINITY
        const locked: Task[] = []

        const expired = tasks
          .select(
            (task) => task.state === TASK_STATES.RUNNING && leaseEnd(task) < now.getTime(),
            tx,
          )
          .toSorted((left, right) => leaseEnd(left) - leaseEnd(right) || byId(left, right))

        for (const task of expired) {
          if (locked.length < limit && database.tryLock(tx, tasks.lockKey(task.id))) {
            locked.push(task)
          }
        }

        return locked
      }),

    async saveWorker({ id, lanes, now }) {
      await database.transaction((tx) => {
        const startedAt = workers.get(id)?.startedAt ?? now

        workers.put(tx, { id, lanes: [...lanes], startedAt, seenAt: now })
      })
    },

    async deleteWorker(id) {
      await database.transaction((tx) => workers.remove(tx, id))
    },

    async deleteStaleWorkers({ seenBefore }) {
      await database.transaction((tx) => {
        for (const { id } of workers.select((worker) => worker.seenAt < seenBefore)) {
          workers.remove(tx, id)
        }
      })
    },

    hasWorker: ({ seenAfter, lane }) =>
      Promise.try(
        () =>
          workers.select(
            (worker) =>
              worker.seenAt > seenAfter && (lane === undefined || worker.lanes.includes(lane)),
          ).length > 0,
      ),

    async purgeTasks({ states, settledBefore, limit }) {
      return await database.transaction((tx) => {
        const purged = tasks
          .select(
            (task) =>
              states.includes(task.state) &&
              task.settledAt !== null &&
              task.settledAt < settledBefore,
          )
          .slice(0, limit)

        const ids = new Set(purged.map((task) => task.id))

        for (const id of ids) {
          tasks.remove(tx, id)
        }

        for (const attempt of attempts.select(({ taskId }) => ids.has(taskId))) {
          attempts.remove(tx, attempt.id)
        }

        return purged.length
      })
    },

    findSubjectTasks: ({ subjectType, subjectIds, kinds }) =>
      Promise.try(() =>
        tasks.select(
          (task) =>
            isLive(task) &&
            task.subjectType === subjectType &&
            task.subjectId !== null &&
            subjectIds.includes(task.subjectId) &&
            kinds.includes(task.kind),
        ),
      ),

    countByKind: ({ now }) =>
      Promise.try(() => {
        const groups = groupBy(tasks.select(isLive), (task) =>
          JSON.stringify([task.kind, task.state, task.standing]),
        )

        return groups.map((group) => {
          const [{ kind, state, standing }] = group
          const due = group.map((task) => task.runAt.getTime()).filter((at) => at <= now.getTime())

          return {
            kind,
            state,
            standing,
            total: group.length,
            due: due.length,
            oldestDueAt: due.length > 0 ? new Date(Math.min(...due)) : null,
          }
        })
      }),

    findStandingTasks: () =>
      Promise.try(() => tasks.select((task) => task.standing && isLive(task))),

    findOpenFailures: () =>
      Promise.try(() => {
        const all = tasks.select(() => true)

        return all
          .filter((task) => task.state === TASK_STATES.FAILED && !task.standing)
          .flatMap((task) => {
            const same = all.filter((other) => other.kind === task.kind && other.key === task.key)
            const endedAnotherWay = same.filter((other) => other.state !== TASK_STATES.FAILED)

            return same.some((other) => isNewer(other, task))
              ? []
              : [
                  {
                    task,
                    failures: same.filter(
                      (other) =>
                        other.state === TASK_STATES.FAILED &&
                        endedAnotherWay.every((each) => isNewer(other, each)),
                    ).length,
                  },
                ]
          })
          .toSorted(
            (left, right) =>
              (right.task.settledAt?.getTime() ?? 0) - (left.task.settledAt?.getTime() ?? 0) ||
              byId(right.task, left.task),
          )
          .map(({ task, failures }) => ({ id: task.id, kind: task.kind, failures }))
      }),

    attemptsByHour: ({ since }) =>
      Promise.try(() =>
        groupBy(engineAttempts(since), ({ kind, endedAt }) =>
          JSON.stringify([kind, hourOf(endedAt)]),
        )
          .map((group) => ({
            kind: group[0].kind,
            hour: hourOf(group[0].endedAt),
            ...totals(group),
          }))
          .toSorted((left, right) => compare(left.hour, right.hour)),
      ),

    attemptsByDay: ({ since, timeZone }) =>
      Promise.try(() => {
        // The Canadian locale writes a date as YYYY-MM-DD.
        const day = new Intl.DateTimeFormat('en-CA', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })

        return groupBy(engineAttempts(since), ({ kind, endedAt }) =>
          JSON.stringify([kind, day.format(endedAt)]),
        )
          .map((group) => ({
            kind: group[0].kind,
            day: day.format(group[0].endedAt),
            ...totals(group),
            lastAt: new Date(Math.max(...group.map((attempt) => attempt.endedAt.getTime()))),
          }))
          .toSorted((left, right) => compare(left.day, right.day))
      }),
  }
}

export interface MemoryDelivery {
  id: string
  status: DeliveryStatus
  attemptCount: number
  claimToken: string | null
  claimedAt: Date | null
  claimExpiresAt: Date | null
  lastError: string | null
  /** Left `undefined` for a delivery that is never planned ahead. */
  plannedAt?: Date | null
  sentAt: Date | null
  skippedAt: Date | null
  updatedAt: Date
}

export interface MemoryDeliveryRecipient {
  id: string
  deliveryId: string
  status: DeliveryRecipientStatus
  attemptCount: number
  lastError: string | null
  sentAt: Date | null
  updatedAt: Date
}

export interface MemoryDeliveryStore extends DeliveryStore<MemoryTransaction> {
  readonly database: MemoryDatabase
  /** Creates a delivery, `PLANNED` unless told otherwise, and its recipients, `PENDING`. */
  add: (
    delivery: Partial<MemoryDelivery> & {
      id: string
      recipients?: (Partial<MemoryDeliveryRecipient> & { id: string })[]
    },
  ) => Promise<void>
  /** The committed delivery. */
  delivery: (id: string) => MemoryDelivery | null
  /** Its committed recipients, by id. */
  recipients: (deliveryId: string) => MemoryDeliveryRecipient[]
}

/** A delivery store without a database, for tests. */
export const createMemoryDeliveryStore = (
  options: {
    database?: MemoryDatabase
    /** Keeps a row for each person a delivery reaches. Defaults to false. */
    recipients?: boolean
    /** Defaults to true. */
    canSkip?: boolean
  } = {},
): MemoryDeliveryStore => {
  const database = options.database ?? new MemoryDatabase()
  const deliveries = new MemoryTable<MemoryDelivery>('deliveries')
  const people = new MemoryTable<MemoryDeliveryRecipient>('recipients')

  const lockDelivery = async (
    tx: MemoryTransaction,
    { id, claimToken }: { id: string; claimToken?: string },
  ) => {
    await database.lock(tx, deliveries.lockKey(id))

    const delivery = deliveries.get(id, tx)

    return claimToken === undefined || delivery?.claimToken === claimToken ? delivery : null
  }

  const updateRecipient = async (
    tx: MemoryTransaction,
    input: {
      id: string
      statuses?: readonly DeliveryRecipientStatus[]
      excludeUncertain?: boolean
      patch: DeliveryRecipientPatch
    },
  ) => {
    await database.lock(tx, people.lockKey(input.id))

    const recipient = people.get(input.id, tx)

    if (
      !recipient ||
      (input.statuses && !input.statuses.includes(recipient.status)) ||
      (input.excludeUncertain && recipient.lastError === DELIVERY_UNCERTAIN)
    ) {
      return false
    }

    people.put(tx, patched(recipient, input.patch))

    return true
  }

  return {
    database,
    hasRecipients: options.recipients ?? false,
    canSkip: options.canSkip ?? true,

    async add({ recipients = [], ...delivery }) {
      const now = new Date()

      await database.transaction((tx) => {
        deliveries.put(tx, {
          status: DELIVERY_STATUSES.PLANNED,
          attemptCount: 0,
          claimToken: null,
          claimedAt: null,
          claimExpiresAt: null,
          lastError: null,
          sentAt: null,
          skippedAt: null,
          updatedAt: now,
          ...delivery,
        })

        for (const recipient of recipients) {
          people.put(tx, {
            deliveryId: delivery.id,
            status: DELIVERY_RECIPIENT_STATUSES.PENDING,
            attemptCount: 0,
            lastError: null,
            sentAt: null,
            updatedAt: now,
            ...recipient,
          })
        }
      })
    },
    delivery: (id) => deliveries.get(id),
    recipients: (deliveryId) =>
      people.select((recipient) => recipient.deliveryId === deliveryId).toSorted(byId),

    transaction: (run) => database.transaction(run),
    lockDelivery,

    async updateDelivery({ id, claimToken, patch }, tx) {
      return await database.within(tx, async (own) => {
        const delivery = await lockDelivery(own, { id, claimToken })

        if (!delivery) {
          return false
        }

        deliveries.put(own, patched(delivery, patch))

        return true
      })
    },

    findRecipients: (tx, { deliveryId, statuses }) =>
      Promise.try(() =>
        people
          .select((row) => row.deliveryId === deliveryId && statuses.includes(row.status), tx)
          .toSorted(byId)
          .map(({ id, lastError }) => ({ id, lastError })),
      ),

    async updateRecipient({ deliveryId, claimToken, ...input }, tx) {
      return await database.within(tx, async (own) => {
        const held = await lockDelivery(own, { id: deliveryId, claimToken })

        return held !== null && people.get(input.id, own)?.deliveryId === deliveryId
          ? await updateRecipient(own, input)
          : false
      })
    },

    async updateRecipients(tx, { deliveryId, ...input }) {
      for (const { id } of people.select((row) => row.deliveryId === deliveryId, tx)) {
        await updateRecipient(tx, { id, ...input })
      }
    },
  }
}

export interface MemoryInboxMessage extends InboxMessage {
  processedAt: Date
}

export interface MemoryInboxStore extends InboxStore<MemoryTransaction> {
  readonly database: MemoryDatabase
  /** The committed messages, oldest first, for assertions. */
  messages: () => MemoryInboxMessage[]
}

const inboxId = ({ consumer, messageId }: InboxMessage) => JSON.stringify([consumer, messageId])

const byProcessedAt = (left: MemoryInboxMessage, right: MemoryInboxMessage) =>
  left.processedAt.getTime() - right.processedAt.getTime()

/**
 * An inbox store without a database, for tests. Give it the `database` of the memory adapter to
 * process a message and record its tasks in one transaction.
 */
export const createMemoryInboxStore = (database = new MemoryDatabase()): MemoryInboxStore => {
  const inbox = new MemoryTable<MemoryInboxMessage & { id: string }>('inbox')

  const claim = async (tx: MemoryTransaction, message: MemoryInboxMessage) => {
    const id = inboxId(message)

    await database.lock(tx, inbox.lockKey(id))

    if (inbox.get(id, tx)) {
      return false
    }

    inbox.put(tx, { ...message, id })

    return true
  }

  return {
    database,
    messages: () =>
      inbox
        .select(() => true)
        .toSorted(byProcessedAt)
        .map(({ id: _, ...message }) => message),

    isTransaction: (tx) => tx instanceof MemoryTransaction,
    claim,
    has: (message) => Promise.try(() => inbox.get(inboxId(message)) !== null),
    record: (message) => database.transaction((tx) => claim(tx, message)),

    purge: ({ processedBefore, limit }) =>
      database.transaction((tx) => {
        const purged = inbox
          .select((message) => message.processedAt < processedBefore)
          .toSorted(byProcessedAt)
          .slice(0, limit)

        for (const { id } of purged) {
          inbox.remove(tx, id)
        }

        return purged.length
      }),
  }
}
