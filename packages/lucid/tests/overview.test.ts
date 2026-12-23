import {
  createStaticSwitchStore,
  defineSwitches,
  defineTasks,
  OutboxSwitches,
  taskDone,
} from '@adonis-outbox/core'
import type { TaskAttemptOutcome, TaskState } from '@adonis-outbox/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { defined, HOUR_MS, testOutbox, VARIANTS } from './support.js'

const NOW = new Date('2026-11-29T10:30:00.000Z')
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR_MS)
const handler = async () => taskDone()

const catalog = defineSwitches({ mailer: {} })

const registry = defineTasks(catalog)({
  mail: { switch: 'mailer', handler },
  sync: { switch: false, clock: { every: HOUR_MS }, handler },
})

describe.each(VARIANTS)('$name', (variant) => {
  const outbox = testOutbox(variant)
  const { adapter } = outbox

  const switches = new OutboxSwitches({
    definitions: catalog.definitions,
    store: createStaticSwitchStore(),
  })

  const { overview, service, worker } = outbox.services(registry, { switches })

  /** Records a task and closes it, as if it had run at that time. */
  const settled = async (input: { key: string; state: TaskState; hours: number }) => {
    const { id } = await service.record(
      { kind: 'mail', key: input.key, createdBy: 'test' },
      { now: at(input.hours) },
    )

    await adapter.transaction((tx) =>
      adapter.updateTask(tx, {
        taskId: id,
        patch: { state: input.state, settledAt: at(input.hours) },
      }),
    )

    return id
  }

  const attempts = (taskId: string, ended: [TaskAttemptOutcome, Date][]) =>
    adapter.transaction((tx) =>
      adapter.insertAttempts(
        tx,
        ended.map(([outcome, endedAt], index) => ({
          taskId,
          number: index,
          outcome,
          code: null,
          error: null,
          result: null,
          workerId: null,
          actorId: null,
          reason: null,
          traceId: null,
          startedAt: endedAt,
          endedAt,
        })),
      ),
    )

  beforeAll(outbox.open)

  beforeEach(outbox.clear)

  afterAll(outbox.close)

  it('counts the open tasks by kind', async () => {
    const recorded = await service.recordMany([
      { kind: 'mail', key: 'due', createdBy: 'test', runAt: at(-2) },
      { kind: 'mail', key: 'due too', createdBy: 'test', runAt: at(-1) },
      { kind: 'mail', key: 'later', createdBy: 'test', runAt: at(1) },
      { kind: 'mail', key: 'running', createdBy: 'test', runAt: at(-3) },
    ])

    await worker.ensureStanding({ now: NOW })
    await settled({ key: 'done', state: 'DONE', hours: -1 })
    await adapter.transaction((tx) =>
      adapter.updateTask(tx, { taskId: defined(recorded[3]).id, patch: { state: 'RUNNING' } }),
    )

    expect(await overview.countByKind({ now: NOW })).toStrictEqual([
      { kind: 'mail', state: 'QUEUED', standing: false, total: 3, due: 2, oldestDueAt: at(-2) },
      { kind: 'mail', state: 'RUNNING', standing: false, total: 1, due: 1, oldestDueAt: at(-3) },
      { kind: 'sync', state: 'QUEUED', standing: true, total: 1, due: 0, oldestDueAt: null },
    ])
  })

  it('lists a failure until something newer happens, with its streak', async () => {
    await settled({ key: 'streak', state: 'FAILED', hours: -5 })
    await settled({ key: 'streak', state: 'DONE', hours: -4 })
    await settled({ key: 'streak', state: 'FAILED', hours: -3 })

    const streak = await settled({ key: 'streak', state: 'FAILED', hours: -2 })
    const fresh = await settled({ key: 'fresh', state: 'FAILED', hours: -1 })

    await settled({ key: 'fixed', state: 'FAILED', hours: -2 })
    await settled({ key: 'fixed', state: 'DONE', hours: -1 })
    await settled({ key: 'retried', state: 'FAILED', hours: -2 })
    await service.record({ kind: 'mail', key: 'retried', createdBy: 'test' }, { now: NOW })

    expect(await overview.openFailures()).toStrictEqual([
      { id: fresh, kind: 'mail', failures: 1 },
      { id: streak, kind: 'mail', failures: 2 },
    ])

    await service.ignore({ taskId: fresh, reason: 'known' })

    expect(await overview.openFailures()).toHaveLength(1)
  })

  it('counts attempts by UTC hour and by local day, without operators and waits', async () => {
    const id = await settled({ key: '1', state: 'DONE', hours: -1 })
    const lateEvening = new Date('2026-11-28T23:30:00.000Z')

    await attempts(id, [
      ['DONE', at(0)],
      ['AGAIN', at(0)],
      ['RETRY', at(-1)],
      ['FAIL', at(-1)],
      ['LEASE_LOST', lateEvening],
      ['WAIT', at(0)],
      ['SKIP', at(0)],
      ['REQUEUED', at(0)],
      ['CANCELLED', at(0)],
      ['DONE', at(-100)],
    ])

    expect(await overview.attemptsByHour({ now: NOW })).toStrictEqual([
      { kind: 'mail', hour: '2026-11-28T23:00:00Z', succeeded: 0, failed: 1 },
      { kind: 'mail', hour: '2026-11-29T09:00:00Z', succeeded: 0, failed: 2 },
      { kind: 'mail', hour: '2026-11-29T10:00:00Z', succeeded: 2, failed: 0 },
    ])

    const windowMs = 24 * HOUR_MS

    expect(await overview.attemptsByDay({ now: NOW, windowMs })).toStrictEqual([
      { kind: 'mail', day: '2026-11-28', succeeded: 0, failed: 1, lastAt: lateEvening },
      { kind: 'mail', day: '2026-11-29', succeeded: 2, failed: 2, lastAt: NOW },
    ])
    // Half past midnight in Paris.
    expect(
      await overview.attemptsByDay({ now: NOW, windowMs, timeZone: 'Europe/Paris' }),
    ).toStrictEqual([{ kind: 'mail', day: '2026-11-29', succeeded: 2, failed: 3, lastAt: NOW }])
  })

  it('reports the whole queue', async () => {
    await worker.ensureStanding({ now: NOW })
    await service.record({ kind: 'mail', key: 'due', createdBy: 'test', runAt: at(-2) })

    const failure = await settled({ key: 'failed', state: 'FAILED', hours: -1 })

    await attempts(failure, [['FAIL', at(-1)]])

    const report = await overview.overview({ now: NOW })

    expect(report.totals).toStrictEqual({
      running: 0,
      queued: 1,
      waiting: 0,
      held: 0,
      failed: 1,
      succeededLastDay: 0,
      failedLastDay: 1,
    })
    expect(report.oldestDueAt).toStrictEqual(at(-2))
    expect(report.failures).toMatchObject([{ id: failure, key: 'failed', failureCount: 1 }])
    expect(report.clocks).toMatchObject([{ kind: 'sync', task: { standing: true, runAt: at(1) } }])
    expect(report.kinds).toMatchObject([
      { kind: 'mail', late: true, failed: 1, lastRunAt: at(-1) },
      { kind: 'sync', clock: true, late: false },
    ])
  })
})
