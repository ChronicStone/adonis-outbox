import { expect, test } from 'vite-plus/test'
import {
  createStaticSwitchStore,
  defineTasks,
  OutboxSwitches,
  taskDone,
  taskFail,
  taskRetry,
  taskWait,
} from '../src/index.js'
import type { TaskOutcome } from '../src/index.js'
import { DAY_MS, HOUR_MS, MINUTE_MS, outbox } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const at = (ms: number) => new Date(NOW.getTime() + ms)
const base = { createdBy: 'test' }

/** An outbox whose `mail` tasks end as `outcomes` says for their key. */
const setup = (outcomes: Record<string, TaskOutcome> = {}) =>
  outbox(
    defineTasks<'mailer'>()({
      mail: { switch: false, handler: async (task) => outcomes[task.key] ?? taskDone() },
      held: { switch: 'mailer', handler: async () => taskDone() },
      sync: { switch: false, clock: { every: HOUR_MS }, handler: async () => taskDone() },
    }),
    {
      switches: new OutboxSwitches({
        definitions: { mailer: {} },
        store: createStaticSwitchStore({ mailer: false }),
      }),
    },
  )

test('an empty queue has an empty overview', async () => {
  const { overview } = setup()

  await expect(overview.overview({ now: NOW })).resolves.toMatchObject({
    generatedAt: NOW,
    totals: {
      running: 0,
      queued: 0,
      waiting: 0,
      held: 0,
      failed: 0,
      succeededLastDay: 0,
      failedLastDay: 0,
    },
    oldestDueAt: null,
    failures: [],
    clocks: [{ kind: 'sync', switch: null, switchEnabled: null, switchState: null, task: null }],
    hours: [],
    days: [],
  })
})

test('counts what runs, waits, is held and failed', async () => {
  const { adapter, overview, service, worker } = setup({ bad: taskFail({ code: 'REFUSED' }) })

  await worker.ensureStanding({ now: NOW })
  await service.record({ ...base, kind: 'mail', key: 'bad' }, { now: at(-HOUR_MS) })
  await service.record({ ...base, kind: 'mail', key: 'good' }, { now: at(-HOUR_MS) })
  await worker.processDue({ now: at(-HOUR_MS) })
  await service.record({ ...base, kind: 'mail', key: 'due', runAt: at(-MINUTE_MS) })
  await service.record({ ...base, kind: 'mail', key: 'later', runAt: at(HOUR_MS) })
  await service.record({ ...base, kind: 'held', key: 'held', runAt: at(-DAY_MS) })

  const running = await service.record({ ...base, kind: 'mail', key: 'running' }, { now: NOW })

  await adapter.transaction((tx) =>
    adapter.updateTask(tx, { taskId: running.id, patch: { state: 'RUNNING' } }),
  )

  const report = await overview.overview({ now: NOW })

  expect(report.totals).toMatchObject({ running: 1, queued: 1, waiting: 1, held: 1, failed: 1 })
  expect(report.kinds.find((kind) => kind.kind === 'held')).toMatchObject({
    held: 1,
    queued: 0,
    switchEnabled: false,
    switchState: 'disabled',
  })
  expect(report.failures).toMatchObject([{ key: 'bad', code: 'REFUSED', failureCount: 1 }])
  expect(report.clocks).toMatchObject([
    { kind: 'sync', rhythm: { every: HOUR_MS }, task: { standing: true } },
  ])
})

test('a failure stays open until a newer run of the same work', async () => {
  const outcomes: Record<string, TaskOutcome> = {}

  outcomes.a = taskFail({ code: 'X' })

  const { overview, service, worker } = setup(outcomes)

  const again = async () => {
    await service.record({ ...base, kind: 'mail', key: 'a' })
    await worker.processDue()
  }

  await again()
  await again()

  await expect(overview.openFailures()).resolves.toMatchObject([{ kind: 'mail', failures: 2 }])

  outcomes.a = taskDone()
  await again()

  await expect(overview.openFailures()).resolves.toStrictEqual([])
})

test('lists as many failures as asked, and counts them all', async () => {
  const { overview, service, worker } = setup({
    a: taskFail({ code: 'X' }),
    b: taskFail({ code: 'X' }),
  })

  await service.record({ ...base, kind: 'mail', key: 'a' })
  await service.record({ ...base, kind: 'mail', key: 'b' })
  await worker.processDue()

  const report = await overview.overview({ failureLimit: 1 })

  expect(report.totals.failed).toBe(2)
  expect(report.failures).toHaveLength(1)
})

test('reports on a part of the registry when asked', async () => {
  const { overview, service } = setup()

  await service.record({ ...base, kind: 'mail', key: 'a' })

  const report = await overview.overview({
    kinds: { sync: { switch: false, clock: { every: HOUR_MS }, handler: async () => taskDone() } },
  })

  expect(report.kinds.map(({ kind, registered }) => [kind, registered])).toContainEqual([
    'sync',
    true,
  ])
  expect(report.clocks).toHaveLength(1)
})

test('adds attempts up by UTC hour and by local day, leaving waits out', async () => {
  const { overview, service, adapter } = setup()
  const { id } = await service.record({ ...base, kind: 'mail', key: 'a' })

  const attempt = (outcome: 'DONE' | 'RETRY' | 'WAIT', endedAt: string) => ({
    taskId: id,
    kind: 'mail',
    number: 1,
    outcome,
    code: null,
    error: null,
    reason: null,
    result: null,
    actorId: null,
    workerId: null,
    traceId: null,
    startedAt: new Date(endedAt),
    endedAt: new Date(endedAt),
  })

  await adapter.transaction((tx) =>
    adapter.insertAttempts(tx, [
      attempt('DONE', '2026-11-28T22:30:00Z'),
      // The next day in Paris.
      attempt('RETRY', '2026-11-28T23:30:00Z'),
      attempt('DONE', '2026-11-28T23:40:00Z'),
      attempt('WAIT', '2026-11-28T23:50:00Z'),
      attempt('DONE', '2026-10-01T00:00:00Z'),
    ]),
  )

  await expect(overview.attemptsByHour({ now: NOW })).resolves.toStrictEqual([
    { kind: 'mail', hour: '2026-11-28T22:00:00Z', succeeded: 1, failed: 0 },
    { kind: 'mail', hour: '2026-11-28T23:00:00Z', succeeded: 1, failed: 1 },
  ])
  await expect(
    overview.attemptsByDay({ now: NOW, timeZone: 'Europe/Paris' }),
  ).resolves.toStrictEqual([
    {
      kind: 'mail',
      day: '2026-11-28',
      succeeded: 1,
      failed: 0,
      lastAt: new Date('2026-11-28T22:30:00Z'),
    },
    {
      kind: 'mail',
      day: '2026-11-29',
      succeeded: 1,
      failed: 1,
      lastAt: new Date('2026-11-28T23:40:00Z'),
    },
  ])
  await expect(overview.attemptsByHour({ now: NOW, windowMs: 11 * HOUR_MS })).resolves.toHaveLength(
    1,
  )
  await expect(overview.overview({ now: NOW })).resolves.toMatchObject({
    totals: { succeededLastDay: 2, failedLastDay: 1 },
  })
})

test('a retry counts as a failed attempt and a wait as none', async () => {
  const { overview, service, worker } = setup({
    retry: taskRetry({ code: 'DOWN' }),
    wait: taskWait({ reason: 'QUOTA', until: at(DAY_MS * 400) }),
  })

  await service.record({ ...base, kind: 'mail', key: 'retry' })
  await service.record({ ...base, kind: 'mail', key: 'wait' })
  await worker.processDue()

  await expect(overview.attemptsByHour()).resolves.toMatchObject([{ succeeded: 0, failed: 1 }])
  await expect(overview.openFailures()).resolves.toStrictEqual([])
})
