import { describe, expect, test, vi } from 'vite-plus/test'
import {
  settlementEvent,
  settleTask,
  taskAgain,
  taskDone,
  taskFail,
  taskRetry,
  taskSkip,
  taskWait,
} from '../src/index.js'
import type { SettleTaskInput, TaskOutcome } from '../src/index.js'
import { settleLostLease } from '../src/settlement.js'
import { DAY_MS, HOUR_MS, MINUTE_MS } from './support.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const LATER = new Date('2026-11-30T08:00:00.000Z')
const NEXT_CLOCK = new Date(NOW.getTime() + 6 * HOUR_MS)
const CLOCK = { clock: { every: 6 * HOUR_MS } }

const settle = (
  outcome: TaskOutcome<any>,
  task: Partial<SettleTaskInput['task']> = {},
  input: Partial<SettleTaskInput> = {},
) =>
  settleTask({
    task: { attempts: 0, consecutiveFailures: 0, dirty: false, standing: false, ...task },
    outcome,
    definition: task.standing ? CLOCK : {},
    now: NOW,
    ...input,
  })

const at = (ms: number) => new Date(NOW.getTime() + ms)

const REARMED = {
  state: 'QUEUED',
  attempts: 0,
  consecutiveFailures: 0,
  dirty: false,
  lastOkAt: NOW,
}

describe('a one-off task', () => {
  test('closes on DONE', () => {
    expect(settle(taskDone({ sent: 1 }))).toStrictEqual({
      state: 'DONE',
      settledAt: NOW,
      code: null,
      lastOkAt: NOW,
      result: { sent: 1 },
    })
  })

  test('runs again at the time AGAIN gives, with a clean slate', () => {
    expect(settle(taskAgain({ at: LATER }), { attempts: 3, consecutiveFailures: 5 })).toStrictEqual(
      {
        ...REARMED,
        runAt: LATER,
        code: null,
        result: null,
      },
    )
  })

  test('waits without spending a retry', () => {
    const next = settle(taskWait({ reason: 'QUOTA', until: LATER }), { attempts: 2 })

    expect(next).toStrictEqual({ state: 'QUEUED', runAt: LATER, waitReason: 'QUOTA', dirty: false })
  })

  test('closes on SKIP with its reason', () => {
    expect(settle(taskSkip('GONE'))).toStrictEqual({
      state: 'SKIPPED',
      settledAt: NOW,
      code: 'GONE',
    })
  })

  test.each([
    [0, MINUTE_MS],
    [1, 5 * MINUTE_MS],
    [2, 30 * MINUTE_MS],
    [3, 2 * HOUR_MS],
    [4, 6 * HOUR_MS],
    [5, 12 * HOUR_MS],
    [6, 24 * HOUR_MS],
  ])('climbs step %i of the ladder on RETRY', (attempts, delay) => {
    expect(
      settle(taskRetry({ code: 'DOWN' }), { attempts, consecutiveFailures: attempts }),
    ).toStrictEqual({
      state: 'QUEUED',
      runAt: at(delay),
      attempts: attempts + 1,
      consecutiveFailures: attempts + 1,
      code: 'DOWN',
    })
  })

  test('fails once the ladder is used up', () => {
    expect(
      settle(taskRetry({ code: 'DOWN' }), { attempts: 7, consecutiveFailures: 7 }),
    ).toStrictEqual({
      state: 'FAILED',
      settledAt: NOW,
      consecutiveFailures: 8,
      code: 'DOWN',
    })
  })

  test('fails at once on FAIL, whatever is left of the ladder', () => {
    expect(settle(taskFail({ code: 'REFUSED' }))).toStrictEqual({
      state: 'FAILED',
      settledAt: NOW,
      consecutiveFailures: 1,
      code: 'REFUSED',
    })
  })

  test('closes even when its kind has a clock', () => {
    expect(settle(taskDone(), {}, { definition: CLOCK }).state).toBe('DONE')
    expect(settle(taskSkip('GONE'), {}, { definition: CLOCK }).state).toBe('SKIPPED')
    expect(settle(taskFail({ code: 'NO' }), {}, { definition: CLOCK }).state).toBe('FAILED')
  })
})

describe('a one-off task recorded again while it ran', () => {
  const dirty = { dirty: true, attempts: 2, consecutiveFailures: 2 }

  test.each([
    ['DONE', taskDone()],
    ['AGAIN', taskAgain({ at: LATER })],
  ])('runs now with a clean slate after %s', (_type, outcome) => {
    expect(settle(outcome, dirty)).toStrictEqual({
      ...REARMED,
      runAt: NOW,
      code: null,
      result: null,
    })
  })

  test('runs now instead of waiting', () => {
    expect(settle(taskWait({ reason: 'QUOTA', until: LATER }), dirty)).toStrictEqual({
      state: 'QUEUED',
      runAt: NOW,
      waitReason: 'QUOTA',
      dirty: false,
    })
  })

  test('runs now instead of being skipped', () => {
    expect(settle(taskSkip('GONE'), dirty)).toStrictEqual({
      state: 'QUEUED',
      runAt: NOW,
      attempts: 0,
      dirty: false,
    })
  })

  test.each([
    ['RETRY', taskRetry({ code: 'DOWN' })],
    ['FAIL', taskFail({ code: 'DOWN' })],
  ])('runs now after %s, keeping its attempts and counting the failure', (_type, outcome) => {
    expect(settle(outcome, { ...dirty, attempts: 7 })).toStrictEqual({
      state: 'QUEUED',
      runAt: NOW,
      dirty: false,
      consecutiveFailures: 3,
      code: 'DOWN',
    })
  })
})

describe('a standing task', () => {
  const standing = { standing: true, attempts: 2, consecutiveFailures: 2 }

  test('re-arms on its clock after DONE', () => {
    expect(settle(taskDone({ read: 4 }), standing)).toStrictEqual({
      ...REARMED,
      runAt: NEXT_CLOCK,
      code: null,
      result: { read: 4 },
    })
  })

  test('re-arms at the time AGAIN gives', () => {
    expect(settle(taskAgain({ at: LATER }), standing)).toMatchObject({ ...REARMED, runAt: LATER })
  })

  test('re-arms on its clock after SKIP, keeping the reason', () => {
    expect(settle(taskSkip('NOTHING'), standing)).toStrictEqual({
      ...REARMED,
      runAt: NEXT_CLOCK,
      code: 'NOTHING',
      result: null,
    })
  })

  test('waits until the time WAIT gives', () => {
    expect(settle(taskWait({ reason: 'QUOTA', until: LATER }), standing)).toMatchObject({
      state: 'QUEUED',
      runAt: LATER,
    })
  })

  test.each([
    ['RETRY', taskRetry({ code: 'DOWN' })],
    ['FAIL', taskFail({ code: 'DOWN' })],
  ])('never closes on %s: it follows the ladder', (_type, outcome) => {
    expect(settle(outcome, standing)).toStrictEqual({
      state: 'QUEUED',
      runAt: at(30 * MINUTE_MS),
      attempts: 3,
      consecutiveFailures: 3,
      dirty: false,
      code: 'DOWN',
    })
  })

  test('retries at most an hour later, and stops climbing at the end of the ladder', () => {
    for (const attempts of [3, 6, 7]) {
      expect(settle(taskRetry({ code: 'DOWN' }), { ...standing, attempts })).toMatchObject({
        runAt: at(HOUR_MS),
        attempts: Math.min(attempts + 1, 7),
      })
    }
  })

  test('takes a retry cap of its own', () => {
    expect(
      settle(taskRetry({ code: 'DOWN' }), standing, { standingRetryCapMs: 10_000 }),
    ).toMatchObject({ runAt: at(10_000) })
  })

  test('never retries later than its next clock run', () => {
    expect(
      settle(taskRetry({ code: 'DOWN' }), standing, { definition: { clock: { every: 5000 } } }),
    ).toMatchObject({ runAt: at(5000) })
  })

  test.each([
    taskDone(),
    taskAgain({ at: LATER }),
    taskSkip('GONE'),
    taskWait({ reason: 'QUOTA', until: LATER }),
    taskRetry({ code: 'DOWN' }),
    taskFail({ code: 'DOWN' }),
  ])('runs now after $type when it was recorded again meanwhile', (outcome) => {
    expect(settle(outcome, { ...standing, dirty: true })).toMatchObject({
      state: 'QUEUED',
      runAt: NOW,
      dirty: false,
    })
  })
})

describe('the result a retry carries', () => {
  const outcome = taskRetry({ code: 'PARTIAL', result: { cursor: 'after' } })

  test.each([{}, { dirty: true }, { standing: true }])('is saved for %o', (task) => {
    expect(settle(outcome, task)).toMatchObject({ result: { cursor: 'after' } })
  })

  test.each([0, false, '', null])('is saved when it is %o', (result) => {
    expect(settle(taskRetry({ code: 'DOWN', result }))).toHaveProperty('result', result)
    expect(settle(taskDone(result))).toHaveProperty('result', result)
  })

  test.each([{}, { dirty: true }, { standing: true }])(
    'leaves the saved one alone when absent, for %o',
    (task) => {
      expect(settle(taskRetry({ code: 'DOWN' }), task)).not.toHaveProperty('result')
    },
  )
})

describe('the retry ladder', () => {
  test('of the kind comes before the one of the engine', () => {
    const outcome = taskRetry({ code: 'DOWN' })

    expect(settle(outcome, {}, { retryLadderMs: [10] })).toMatchObject({ runAt: at(10) })
    expect(
      settle(outcome, {}, { retryLadderMs: [10], definition: { retryLadderMs: [20] } }),
    ).toMatchObject({ runAt: at(20) })
    expect(settle(outcome, { attempts: 1 }, { definition: { retryLadderMs: [20] } })).toMatchObject(
      { state: 'FAILED' },
    )
  })

  test.each([
    [0, 0.75],
    [0.5, 0.875],
    [1, 1],
  ])('spreads a retry with `retryJitter`, for a random %d', (random, share) => {
    const jitter = { retryJitter: 0.25, random: () => random }
    const outcome = taskRetry({ code: 'DOWN' })

    expect(settle(outcome, {}, jitter)).toMatchObject({ runAt: at(share * MINUTE_MS) })
    expect(settle(outcome, { attempts: 6 }, jitter)).toMatchObject({ runAt: at(share * DAY_MS) })
    // A standing task: the share is taken from its cap.
    expect(settle(outcome, { attempts: 6, standing: true }, jitter)).toMatchObject({
      runAt: at(share * HOUR_MS),
    })
  })

  test('never jitters a retry past the next clock run', () => {
    const everyMinute = { definition: { clock: { every: MINUTE_MS } }, retryJitter: 0.25 }
    const task = { attempts: 1, standing: true }

    // 75% of five minutes is still past the clock.
    expect(
      settle(taskRetry({ code: 'DOWN' }), task, { ...everyMinute, random: () => 0 }),
    ).toMatchObject({ runAt: at(MINUTE_MS) })
  })

  test('jitters to whole milliseconds, at least one unless the step has none', () => {
    const jitter = { retryJitter: 0.9, random: () => 0 }
    const outcome = taskRetry({ code: 'DOWN' })

    for (const [step, delay] of [
      [18, 2],
      [1, 1],
      [0, 0],
    ] as const) {
      expect(settle(outcome, {}, { ...jitter, retryLadderMs: [step] })).toMatchObject({
        runAt: at(delay),
      })
    }
  })

  test('has no jitter by default', () => {
    const random = vi.fn<() => number>(() => 0)

    expect(settle(taskRetry({ code: 'DOWN' }), {}, { random })).toMatchObject({
      runAt: at(MINUTE_MS),
    })
    expect(random).not.toHaveBeenCalled()
  })

  test('decides when a lost lease is the last one', () => {
    const lost = (task: { attempts: number; standing: boolean }) =>
      settleLostLease({ task: { consecutiveFailures: 2, dirty: false, ...task }, now: NOW })

    expect(lost({ attempts: 6, standing: false })).toStrictEqual({
      state: 'QUEUED',
      settledAt: null,
      attempts: 7,
      consecutiveFailures: 3,
      dirty: false,
      runAt: NOW,
      code: 'LEASE_LOST',
    })
    expect(lost({ attempts: 7, standing: false })).toMatchObject({
      state: 'FAILED',
      settledAt: NOW,
      attempts: 7,
      consecutiveFailures: 3,
    })
    expect(lost({ attempts: 7, standing: true })).toMatchObject({
      state: 'QUEUED',
      attempts: 7,
      consecutiveFailures: 3,
    })
  })

  test.each([0, 7])(
    'runs a lost task again when it was recorded meanwhile, after %i retries',
    (attempts) => {
      expect(
        settleLostLease({
          task: { attempts, consecutiveFailures: 2, dirty: true, standing: false },
          now: NOW,
        }),
      ).toMatchObject({
        state: 'QUEUED',
        settledAt: null,
        runAt: NOW,
        dirty: false,
        consecutiveFailures: 3,
        code: 'LEASE_LOST',
      })
    },
  )
})

const eventOf = (outcome: TaskOutcome<any>, task = {}) =>
  settlementEvent({ outcome, next: settle(outcome, task) })

describe('the settlement event', () => {
  test('says when a wait ends and when a retry comes', () => {
    expect(eventOf(taskWait({ reason: 'QUOTA', until: LATER }))).toStrictEqual({
      name: 'wait',
      attributes: { 'task.wait_reason': 'QUOTA', 'task.run_at': LATER.toISOString() },
    })
    expect(eventOf(taskRetry({ code: 'DOWN' }))).toStrictEqual({
      name: 'retry.scheduled',
      attributes: {
        'task.code': 'DOWN',
        'task.run_at': at(MINUTE_MS).toISOString(),
        'task.retry_attempts': 1,
      },
    })
    expect(eventOf(taskFail({ code: 'DOWN' }), { dirty: true })?.attributes).not.toHaveProperty(
      'task.retry_attempts',
    )
  })

  test('is absent when nothing is scheduled by a problem', () => {
    expect(eventOf(taskDone())).toBeNull()
    expect(eventOf(taskAgain({ at: at(DAY_MS) }))).toBeNull()
    expect(eventOf(taskFail({ code: 'DOWN' }))).toBeNull()
  })
})
