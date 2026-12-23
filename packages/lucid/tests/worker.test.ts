import {
  createMemorySwitchStore,
  defineSwitches,
  defineTasks,
  OutboxSwitches,
  taskAgain,
  taskDone,
  taskFail,
  TaskLeaseLostError,
  taskRetry,
  taskSkip,
  taskWait,
} from '@adonis-outbox/core'
import type { OutboxTask, TaskHandlerFunction, TaskPatch } from '@adonis-outbox/core'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  DATABASE_URL,
  defined,
  HOUR_MS,
  MINUTE_MS,
  testOutbox,
  until,
  VARIANTS,
} from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const after = (ms: number) => new Date(NOW.getTime() + ms)
const base = { createdBy: 'test', runAt: NOW }
const done = async () => taskDone()

type Handler = TaskHandlerFunction<OutboxTask, any>

/** One kind `job`, so a test only writes its handler. */
const jobs = (handler: Handler) => defineTasks()({ job: { handler } })

describe.each(VARIANTS)('$name', (variant) => {
  const outbox = testOutbox(variant)
  const { adapter } = outbox

  const patch = (taskId: string, values: TaskPatch) =>
    adapter.transaction((tx) => adapter.updateTask(tx, { taskId, patch: values }))

  const claim = (input: { token?: string; kinds?: string[]; now?: Date; leaseUntil?: Date } = {}) =>
    adapter.claimTask({
      kinds: input.kinds ?? ['job'],
      claimToken: input.token ?? 'token',
      leaseUntil: input.leaseUntil ?? after(MINUTE_MS),
      workerId: 'w1',
      now: input.now ?? NOW,
    })

  beforeAll(outbox.open)

  beforeEach(outbox.clear)

  afterAll(outbox.close)

  describe('claims', () => {
    it('takes the due task that comes first, and says who holds it', async () => {
      const { service } = outbox.services(jobs(done))

      await service.recordMany([
        { ...base, kind: 'job', key: 'second' },
        { ...base, kind: 'job', key: 'first', runAt: after(-HOUR_MS) },
        { ...base, kind: 'job', key: 'later', runAt: after(1) },
      ])

      expect(await claim({ kinds: ['other'] })).toBeNull()
      expect(await claim()).toMatchObject({
        key: 'first',
        state: 'RUNNING',
        claimToken: 'token',
        leaseUntil: after(MINUTE_MS),
        workerId: 'w1',
        runs: 1,
        lastRunAt: NOW,
        updatedAt: NOW,
      })
      expect(await claim()).toMatchObject({ key: 'second' })
      expect(await claim()).toBeNull()
    })

    it('runs each task once, whatever number of workers claim', async () => {
      const ran: string[] = []

      const registry = jobs(async (task) => {
        ran.push(task.key)

        return taskDone()
      })

      const { newWorker, service } = outbox.services(registry)

      await service.recordMany(
        Array.from({ length: 60 }, (_, index) => ({
          ...base,
          kind: 'job' as const,
          key: String(index),
        })),
      )

      const processed = await Promise.all(
        Array.from({ length: 6 }, () => newWorker().processDue({ now: NOW })),
      )

      expect(processed.reduce((total, count) => total + count, 0)).toBe(60)
      expect(new Set(ran).size).toBe(60)
      expect(ran).toHaveLength(60)
      expect(await outbox.allDone()).toBeTruthy()
    })

    it('skips a row another transaction holds instead of waiting for it', async () => {
      const { service } = outbox.services(jobs(done))
      const { id } = await service.record({ ...base, kind: 'job', key: 'held' })

      await service.record({ ...base, kind: 'job', key: 'free', runAt: after(1) })
      await adapter.transaction(async (tx) => {
        await adapter.lockTask(tx, { taskId: id })

        expect(await claim({ now: after(1) })).toMatchObject({ key: 'free' })
      })
    })

    it('never runs two tasks of one serial key together', async () => {
      const running = { now: 0, most: 0 }

      const registry = jobs(async () => {
        running.now += 1
        running.most = Math.max(running.most, running.now)
        await new Promise((resolve) => {
          setTimeout(resolve, 5)
        })
        running.now -= 1

        return taskDone()
      })

      const { newWorker, service } = outbox.services(registry)

      await service.recordMany(
        Array.from({ length: 12 }, (_, index) => ({
          ...base,
          kind: 'job' as const,
          key: String(index),
          serialKey: 'provider',
        })),
      )

      await until(async () => {
        await Promise.all(Array.from({ length: 5 }, () => newWorker().processDue({ now: NOW })))

        return outbox.allDone()
      }, 'every task')

      expect(running.most).toBe(1)
    })

    it('answers a race for a serial key with the unique violation the engine expects', async () => {
      const { service } = outbox.services(jobs(done))

      await service.recordMany(
        ['1', '2'].map((key) => ({ ...base, kind: 'job' as const, key, serialKey: 'provider' })),
      )

      const [first, second] = await outbox.taskRows()

      await patch(first.id, { state: 'RUNNING' })

      await expect(patch(second.id, { state: 'RUNNING' })).rejects.toMatchObject({ code: '23505' })
      expect(await claim()).toBeNull()
    })
  })

  describe('leases', () => {
    it('are extended and checked for the token that holds them only', async () => {
      const { fence, service } = outbox.services(jobs(done))
      const { id } = await service.record({ ...base, kind: 'job', key: '1' })
      const leaseUntil = new Date(Date.now() + MINUTE_MS)

      await claim({ leaseUntil })

      const extend = (claimToken: string) =>
        adapter.extendLease({ taskId: id, claimToken, leaseUntil: after(HOUR_MS) })

      const holds = (claimToken: string, leaseAfter: Date) =>
        adapter.holdsLease({ taskId: id, claimToken, leaseAfter })

      expect(await holds('token', new Date(leaseUntil.getTime() - 1))).toBeTruthy()
      expect(await holds('token', leaseUntil)).toBeFalsy()
      expect(await holds('another', NOW)).toBeFalsy()
      await expect(fence.assertHeld({ id, claimToken: 'token' })).resolves.toBeUndefined()
      await expect(fence.assertHeld({ id, claimToken: 'another' })).rejects.toBeInstanceOf(
        TaskLeaseLostError,
      )

      expect(await extend('another')).toBeFalsy()
      expect(await extend('token')).toBeTruthy()
      expect(await service.getTask(id)).toMatchObject({ leaseUntil: after(HOUR_MS) })

      await patch(id, { state: 'QUEUED' })

      expect(await extend('token')).toBeFalsy()
    })

    it('stop a late worker from writing over the one that took its task', async () => {
      const taken = Promise.withResolvers<boolean>()
      const started = Promise.withResolvers<boolean>()
      const fenced = vi.fn<(error: Error) => void>()

      const registry = jobs(async (task, context) => {
        if (task.runs === 1) {
          started.resolve(true)
          await taken.promise
          await context.fence().catch(fenced)

          return taskDone({ by: 'late' })
        }

        return taskDone({ by: 'second' })
      })

      const { newWorker, service } = outbox.services(registry)
      const { id } = await service.record({ ...base, kind: 'job', key: '1', runAt: new Date() })
      const late = newWorker({ workerId: 'late' })
      const second = newWorker({ workerId: 'second' })
      const running = late.processDue()

      await started.promise

      const muchLater = new Date(Date.now() + HOUR_MS)

      expect(await second.reclaimExpired({ now: muchLater })).toBe(1)
      expect(await second.processDue({ now: muchLater })).toBe(1)

      taken.resolve(true)
      await running

      expect(fenced).toHaveBeenCalledWith(expect.any(TaskLeaseLostError))
      expect(await service.getTask(id)).toMatchObject({ state: 'DONE', result: { by: 'second' } })

      const attempts = await service.getAttempts(id)

      expect(
        attempts.map(({ outcome, workerId }) => `${outcome} ${workerId}`).toSorted(),
      ).toStrictEqual(['DONE second', 'LEASE_LOST late'])
    })

    it('grow while the handler runs, and abort it once they are taken', async () => {
      const seen = { extended: false, reason: new Error('not aborted') }

      const registry = jobs(async (task, { signal }) => {
        const first = defined(task.leaseUntil)

        await until(async () => {
          const current = await adapter.findTask(task.id)

          seen.extended = defined(current?.leaseUntil) > first

          return seen.extended
        }, 'a longer lease')
        await patch(task.id, { claimToken: 'thief' })
        await until(() => signal.aborted, 'the abort')
        seen.reason = signal.reason

        return taskDone()
      })

      const { service, worker } = outbox.services(registry, { options: { heartbeatMs: 20 } })
      const { id } = await service.record({ ...base, kind: 'job', key: '1' })

      await worker.processDue()

      expect(seen.extended).toBeTruthy()
      expect(seen.reason).toBeInstanceOf(TaskLeaseLostError)
      expect(await service.getTask(id)).toMatchObject({ state: 'RUNNING', claimToken: 'thief' })
      expect(await service.getAttempts(id)).toStrictEqual([])
    })

    it('are taken back when they end: queued again, then failed once retries are used up', async () => {
      const abandon = vi.fn<(task: OutboxTask) => Promise<void>>(async () => {})

      const { service, worker } = outbox.services(
        defineTasks()({
          job: { retryLadderMs: [1000], handler: { run: done, abandon } },
        }),
      )

      const { id } = await service.record({ ...base, kind: 'job', key: '1' })
      const lost = after(2 * MINUTE_MS)

      await claim()

      expect(await worker.reclaimExpired({ now: after(MINUTE_MS) })).toBe(0)
      expect(await worker.reclaimExpired({ now: lost })).toBe(1)
      expect(await service.getTask(id)).toMatchObject({
        state: 'QUEUED',
        attempts: 1,
        runAt: lost,
        claimToken: null,
        leaseUntil: null,
        workerId: null,
      })
      expect(await service.getAttempts(id)).toMatchObject([
        { outcome: 'LEASE_LOST', workerId: 'w1', startedAt: NOW, endedAt: lost },
      ])

      await claim({ now: lost, leaseUntil: lost })
      await worker.reclaimExpired({ now: after(HOUR_MS) })

      expect(await service.getTask(id)).toMatchObject({ state: 'FAILED', code: 'LEASE_LOST' })
      expect(abandon).toHaveBeenCalledOnce()
    })

    it('are taken back batch after batch', async () => {
      const batches: number[] = []

      const { service, worker } = outbox.services(jobs(done), {
        options: { reclaimBatchSize: 2 },
        hooks: { onReclaimedInTx: async (_tx, { expired }) => batches.push(expired.length) },
      })

      await service.recordMany(
        ['1', '2', '3', '4', '5'].map((key) => ({ ...base, kind: 'job' as const, key })),
      )

      for (let index = 0; index < 5; index += 1) {
        await claim({ token: `token-${index}` })
      }

      expect(await worker.reclaimExpired({ now: after(HOUR_MS) })).toBe(5)
      expect(batches).toStrictEqual([2, 2, 1])
    })

    it('are taken back by one worker only', async () => {
      const { newWorker, service } = outbox.services(jobs(done))

      await service.recordMany(
        Array.from({ length: 10 }, (_, index) => ({
          ...base,
          kind: 'job' as const,
          key: String(index),
        })),
      )

      for (let index = 0; index < 10; index += 1) {
        await claim({ token: `token-${index}` })
      }

      const taken = await Promise.all(
        Array.from({ length: 4 }, () => newWorker().reclaimExpired({ now: after(HOUR_MS) })),
      )

      expect(taken.reduce((total, count) => total + count, 0)).toBe(10)
      expect(await outbox.attemptRows()).toHaveLength(10)
    })
  })

  describe('settlement', () => {
    it.each([0, false, ''])('stores the result %o', async (result) => {
      const { service, worker } = outbox.services(jobs(async () => taskDone(result)))
      const { id } = await service.record({ ...base, kind: 'job', key: '1' })

      await worker.processDue()

      expect(await service.getTask(id)).toMatchObject({ state: 'DONE', result })
      expect(await service.getAttempts(id)).toMatchObject([{ outcome: 'DONE', result }])
    })

    it('climbs the retry ladder, keeps the partial result, then fails', async () => {
      const { service, worker } = outbox.services(
        defineTasks()({
          job: {
            retryLadderMs: [MINUTE_MS, HOUR_MS],
            handler: async (task) =>
              taskRetry({ code: 'DOWN', error: 'x'.repeat(600), result: { step: task.runs } }),
          },
        }),
      )

      const { id } = await service.record({ ...base, kind: 'job', key: '1' })

      await worker.processDue({ now: NOW })

      expect(await service.getTask(id)).toMatchObject({
        state: 'QUEUED',
        runAt: after(MINUTE_MS),
        attempts: 1,
        consecutiveFailures: 1,
        code: 'DOWN',
        result: { step: 1 },
      })

      expect(await worker.processDue({ now: after(MINUTE_MS - 1) })).toBe(0)

      await worker.processDue({ now: after(MINUTE_MS) })
      await worker.processDue({ now: after(MINUTE_MS + HOUR_MS) })

      expect(await service.getTask(id)).toMatchObject({
        state: 'FAILED',
        settledAt: after(MINUTE_MS + HOUR_MS),
        attempts: 2,
        consecutiveFailures: 3,
        result: { step: 2 },
      })

      const attempts = await service.getAttempts(id)

      expect(attempts.map((each) => each.number)).toStrictEqual([3, 2, 1])
      expect(attempts[0]?.error).toHaveLength(500)
      expect(await service.getAttempts(id, { limit: 1 })).toStrictEqual(attempts.slice(0, 1))
    })

    it('waits without spending a retry, until it is released', async () => {
      const { service, worker } = outbox.services(
        jobs(async (task) =>
          task.runs === 1 ? taskWait({ reason: 'QUOTA', until: after(HOUR_MS) }) : taskDone(),
        ),
      )

      const { id } = await service.record({ ...base, kind: 'job', key: '1' })

      await worker.processDue({ now: NOW })

      expect(await service.getTask(id)).toMatchObject({
        state: 'QUEUED',
        attempts: 0,
        waitReason: 'QUOTA',
        runAt: after(HOUR_MS),
      })
      expect(await worker.processDue({ now: NOW })).toBe(0)
      expect(await service.release({ kind: 'job', keys: ['1'] }, { now: NOW })).toBe(1)
      expect(await worker.processDue({ now: NOW })).toBe(1)
      expect(await service.getTask(id)).toMatchObject({ state: 'DONE', waitReason: null })
    })

    it('runs once more what was recorded again meanwhile', async () => {
      const payloads: unknown[] = []

      const { service, worker } = outbox.services(
        jobs(async (task) => {
          payloads.push(task.payload)

          if (task.runs === 1) {
            await service.record({ ...base, kind: 'job', key: '1', payload: { v: 2 } })
          }

          return taskDone()
        }),
      )

      const { id } = await service.record({ ...base, kind: 'job', key: '1', payload: { v: 1 } })

      expect(await worker.processDue({ now: NOW })).toBe(2)
      expect(payloads).toStrictEqual([{ v: 1 }, { v: 2 }])
      expect(await service.getTask(id)).toMatchObject({ state: 'DONE', dirty: false, runs: 2 })
    })

    it('skips, fails and runs again as the handler says', async () => {
      const { service, worker } = outbox.services(
        jobs(async (task) =>
          defined(
            {
              skip: taskSkip('GONE'),
              fail: taskFail({ code: 'INVALID' }),
              again: taskAgain({ at: after(HOUR_MS), result: { page: 2 } }),
            }[task.key],
          ),
        ),
      )

      await service.recordMany(
        ['skip', 'fail', 'again'].map((key) => ({ ...base, kind: 'job' as const, key })),
      )
      await worker.processDue({ now: NOW })

      const rows = await outbox.taskRows()

      expect(Object.fromEntries(rows.map((row) => [row.key, [row.state, row.code]]))).toStrictEqual(
        {
          skip: ['SKIPPED', 'GONE'],
          fail: ['FAILED', 'INVALID'],
          again: ['QUEUED', null],
        },
      )
    })

    it('rolls back with its hook, whose transaction is the one of the task', async () => {
      const seen: string[] = []

      const { service, worker } = outbox.services(jobs(done), {
        hooks: {
          onSettledInTx: async (tx, { task }) => {
            await service.recordIn(tx, { ...base, kind: 'job', key: `after-${task.key}` })
            seen.push(task.state)

            if (task.key === 'bad') {
              throw new Error('the hook failed')
            }
          },
        },
      })

      const bad = await service.record({ ...base, kind: 'job', key: 'bad' })

      await worker.processDue({ now: NOW, limit: 1 })

      expect(seen).toStrictEqual(['DONE'])
      expect(await service.getTask(bad.id)).toMatchObject({ state: 'RUNNING' })
      expect(await outbox.taskRows()).toHaveLength(1)
      expect(await outbox.attemptRows()).toHaveLength(0)
    })
  })

  it('holds the kinds whose switch is off', async () => {
    const catalog = defineSwitches({ mailer: { default: 'disabled' } })

    const switches = new OutboxSwitches({
      definitions: catalog.definitions,
      store: createMemorySwitchStore(),
    })

    const { service, worker } = outbox.services(
      defineTasks(catalog)({
        job: { switch: false, handler: done },
        mail: { switch: 'mailer', handler: done },
      }),
      { switches },
    )

    await service.recordMany([
      { ...base, kind: 'job', key: '1' },
      { ...base, kind: 'mail', key: '1' },
    ])

    expect(await worker.processDue({ now: NOW })).toBe(1)

    await switches.enable('mailer', { reason: 'launch' })

    expect(await worker.processDue({ now: NOW })).toBe(1)
  })

  it('keeps one task for each clock, next to the ones recorded by hand', async () => {
    const registry = defineTasks()({
      job: { clock: { every: HOUR_MS }, handler: done },
    })

    const { newWorker, service, worker } = outbox.services(registry)

    await Promise.all(
      Array.from({ length: 5 }, () => newWorker().ensureStanding({ now: after(-HOUR_MS) })),
    )

    const [clock, ...others] = await adapter.findStandingTasks()

    expect(others).toStrictEqual([])
    expect(clock).toMatchObject({ key: 'job', standing: true, payload: {}, runAt: NOW })

    const { id } = await service.record({ ...base, kind: 'job', key: 'by hand' })

    expect(await worker.processDue({ now: NOW })).toBe(2)
    expect(await service.getTask(defined(clock).id)).toMatchObject({
      state: 'QUEUED',
      runAt: after(HOUR_MS),
      lastOkAt: NOW,
    })
    expect(await service.getTask(id)).toMatchObject({ state: 'DONE', standing: false })
  })

  describe('worker lanes', () => {
    it('leave a kind to the specialized worker while it is online', async () => {
      const registry = defineTasks()({
        job: { handler: done },
        site: { handler: done },
      })

      const { newWorker, service } = outbox.services(registry, {
        options: { pollIntervalMs: 20, switchCacheMs: 0 },
      })

      const builder = newWorker({ workerId: 'builder' })
      const general = newWorker({ workerId: 'general' })
      const deferWhenOnline = [{ lane: 'sites', kinds: ['site'] }]

      builder.start({ kinds: ['site'], lanes: ['sites', 'images'] })
      await until(() => service.workerOnline({ lane: 'sites' }), 'the builder')

      expect(await service.workerOnline()).toBeTruthy()
      expect(await service.workerOnline({ lane: 'videos' })).toBeFalsy()
      expect(await outbox.workerRows()).toMatchObject([{ lanes: ['sites', 'images'] }])

      const site = await service.record({ createdBy: 'test', kind: 'site', key: '1' })

      expect(await general.processDue({ deferWhenOnline })).toBe(0)

      await until(() => outbox.isDone(site.id), 'the site')

      expect(await service.getAttempts(site.id)).toMatchObject([{ workerId: 'builder' }])

      await builder.stop()

      expect(await service.workerOnline()).toBeFalsy()

      await service.record({ createdBy: 'test', kind: 'site', key: '2' })

      expect(await general.processDue({ deferWhenOnline })).toBe(1)
    })

    it('do not count a worker that went silent, and forget it later', async () => {
      const { newWorker, service } = outbox.services(jobs(done))
      const startedAt = after(-48 * HOUR_MS)

      await adapter.saveWorker({ id: 'silent', lanes: ['sites'], now: startedAt })
      await adapter.saveWorker({ id: 'silent', lanes: [], now: after(-2 * MINUTE_MS) })

      const [silent] = await outbox.workerRows()

      expect(Object.values(silent)).toStrictEqual(['silent', [], startedAt, after(-2 * MINUTE_MS)])
      expect(await service.workerOnline({ now: NOW })).toBeFalsy()
      expect(await service.workerOnline({ now: after(-2 * MINUTE_MS) })).toBeTruthy()

      await newWorker({ workerId: 'alive' }).markPresent({ now: after(48 * HOUR_MS) })

      expect(await outbox.workerRows()).toMatchObject([{ id: 'alive' }])
    })
  })

  it('wakes on NOTIFY, only once the transaction commits', async () => {
    const { newWorker, service } = outbox.services(jobs(done))

    // Without the notification, the task would wait for a minute.
    const worker = newWorker({
      options: { notifyChannel: outbox.schemaName, pollIntervalMs: MINUTE_MS },
      listenUrl: DATABASE_URL,
    })

    worker.start()

    try {
      await until(async () => {
        const { rows } = await outbox.db.raw(
          `select 1 from pg_stat_activity where query = ? and state = 'idle'`,
          [`listen "${outbox.schemaName}"`],
        )

        return rows.length > 0
      }, 'the LISTEN connection')

      const { id } = await adapter.transaction((tx) =>
        service.recordIn(tx, { createdBy: 'test', kind: 'job', key: '1' }),
      )

      await until(() => outbox.isDone(id), 'the task')

      expect(await service.getAttempts(id)).toMatchObject([{ workerId: worker.workerId }])
    } finally {
      await worker.stop()
    }
  })
})
