import { describe, expect, test } from 'vite-plus/test'
import {
  createMemoryAdapter,
  distinctTaskRecords,
  isUniqueViolation,
  moreActiveProgress,
  OutboxError,
  OutboxService,
  OutboxTransactionRequiredError,
  OutboxValidationError,
  OutboxWorker,
  resolveWorkerKinds,
  summarizeKinds,
  taskAgain,
  taskBacklogPoints,
  taskDone,
  taskEventOutcome,
  taskFail,
  TaskLeaseLostError,
  TaskLiveDuplicateError,
  TaskNotFoundError,
  taskProgress,
  taskRetry,
  taskSkip,
  TaskStandingCancelError,
  TaskStateConflictError,
  taskWait,
  toError,
} from '../src/index.js'
import type { AnyTaskRegistry, TaskProgress } from '../src/index.js'

const NOW = new Date('2026-11-29T10:00:00.000Z')
const LATER = new Date('2026-11-29T12:00:00.000Z')
const EARLIER = new Date('2026-11-29T08:00:00.000Z')

test('sorts outcomes into succeeded, skipped and failed', () => {
  const outcomes = [
    taskDone(),
    taskAgain({ at: LATER }),
    taskWait({ reason: 'QUOTA', until: LATER }),
    taskSkip('GONE'),
    taskRetry({ code: 'DOWN' }),
    taskFail({ code: 'REFUSED' }),
  ]

  expect(outcomes.map((outcome) => [outcome.type, taskEventOutcome(outcome)])).toStrictEqual([
    ['DONE', 'succeeded'],
    ['AGAIN', 'succeeded'],
    ['WAIT', 'skipped'],
    ['SKIP', 'skipped'],
    ['RETRY', 'failed'],
    ['FAIL', 'failed'],
  ])
  expect(taskDone()).not.toHaveProperty('result')
})

const withJitter = (retryJitter: number) => ({
  registry: {},
  adapter: createMemoryAdapter(),
  options: { retryJitter },
})

describe('the `retryJitter` option', () => {
  test.each([-0.1, 1, Number.NaN, Number.POSITIVE_INFINITY])('refuses %d', (retryJitter) => {
    const refusal = expect.objectContaining({
      name: 'OutboxError',
      code: 'E_OUTBOX_OPTIONS',
      message: expect.stringContaining('retryJitter'),
    })

    expect(() => new OutboxService(withJitter(retryJitter))).toThrow(refusal)
    expect(() => new OutboxWorker(withJitter(retryJitter))).toThrow(refusal)
  })

  test.each([0, 0.2, 0.99])('takes %d', (retryJitter) => {
    expect(() => new OutboxWorker(withJitter(retryJitter))).not.toThrow()
  })
})

describe('errors', () => {
  test.each([
    [new TaskNotFoundError(), 'E_TASK_NOT_FOUND', 404],
    [new TaskStateConflictError('RUNNING'), 'E_TASK_STATE_CONFLICT', 409],
    [new TaskStandingCancelError(), 'E_TASK_STANDING_CANCEL', 409],
    [new TaskLiveDuplicateError(), 'E_TASK_LIVE_DUPLICATE', 409],
    [new TaskLeaseLostError(), 'E_TASK_LEASE_LOST', 409],
    [new OutboxTransactionRequiredError(), 'E_OUTBOX_TRANSACTION_REQUIRED', 500],
    [
      new OutboxValidationError({ kind: 'a', phase: 'payload', issues: [] }),
      'E_OUTBOX_VALIDATION',
      422,
    ],
  ])('%s carries its code and status', (refusal, code, status) => {
    expect(refusal).toBeInstanceOf(OutboxError)
    expect(refusal).toMatchObject({ code, status, name: refusal.constructor.name })
  })

  test('a state conflict says the state', () => {
    const error = new TaskStateConflictError('RUNNING')

    expect(error.state).toBe('RUNNING')
    expect(error.message).toContain('RUNNING')
  })

  test('a validation error names the fields that failed', () => {
    const error = new OutboxValidationError({
      kind: 'mail.send',
      phase: 'payload',
      issues: [
        { message: 'is required', path: ['to', { key: 0 }] },
        { message: 'is not an object' },
      ],
    })

    expect(error.message).toBe(
      'The payload of mail.send is invalid: to.0: is required; is not an object',
    )
  })

  test('a unique violation is found however deep it is wrapped', () => {
    const violation = Object.assign(new Error('duplicate key'), { code: '23505' })
    const looped = new Error('loop')

    looped.cause = looped

    expect(isUniqueViolation(violation)).toBeTruthy()
    expect(isUniqueViolation(new Error('query', { cause: violation }))).toBeTruthy()
    expect(
      isUniqueViolation(new Error('a', { cause: new Error('b', { cause: violation }) })),
    ).toBeTruthy()
    expect(isUniqueViolation(Object.assign(new Error('fk'), { code: '23503' }))).toBeFalsy()
    expect(isUniqueViolation(looped)).toBeFalsy()
    expect(isUniqueViolation('23505')).toBeFalsy()
    expect(isUniqueViolation(null)).toBeFalsy()
  })

  test('whatever is thrown becomes an error', () => {
    const error = new Error('kept')

    expect(toError(error)).toBe(error)
    expect(toError('boom')).toMatchObject({ message: 'boom', cause: 'boom' })
  })
})

const progressOf = (
  state: 'QUEUED' | 'RUNNING' | 'DONE',
  runAt = NOW,
  waitReason: string | null = null,
) => taskProgress({ task: { state, runAt, waitReason }, now: NOW })

describe('progress', () => {
  test('names the phase of an open task', () => {
    expect(progressOf('RUNNING')).toStrictEqual({ phase: 'RUNNING', at: null, reason: null })
    expect(progressOf('QUEUED')).toStrictEqual({ phase: 'QUEUED', at: null, reason: null })
    expect(progressOf('QUEUED', LATER)).toStrictEqual({
      phase: 'SCHEDULED',
      at: LATER,
      reason: null,
    })
    expect(progressOf('QUEUED', LATER, 'QUOTA')).toStrictEqual({
      phase: 'WAITING',
      at: LATER,
      reason: 'QUOTA',
    })
    expect(progressOf('DONE')).toBeNull()
  })

  test('keeps the most active phase, and the current one on a tie', () => {
    const phases = ['SCHEDULED', 'QUEUED', 'RUNNING'] as const
    let less: TaskProgress = { phase: 'WAITING', at: null, reason: null }

    expect(moreActiveProgress(undefined, less)).toBe(less)

    for (const phase of phases) {
      const more: TaskProgress = { phase, at: null, reason: null }

      expect(moreActiveProgress(less, more)).toBe(more)
      expect(moreActiveProgress(more, less)).toBe(more)
      expect(moreActiveProgress(more, { ...more })).toBe(more)

      less = more
    }
  })
})

describe('distinct records', () => {
  const base = { kind: 'a', key: '1', createdBy: 'test' }

  test('keeps the latest payload, the earliest time and the columns left empty', () => {
    expect(
      distinctTaskRecords(
        [
          { ...base, payload: { v: 1 }, runAt: LATER, notifyUserId: 'u1', accountId: 'a1' },
          { ...base, key: '2' },
          { ...base, payload: { v: 2 }, runAt: EARLIER, notifyUserId: null, accountId: 'a2' },
          { ...base, payload: { v: 3 }, runAt: NOW, notifyUserId: undefined },
        ],
        { now: NOW },
      ),
    ).toStrictEqual([
      {
        ...base,
        payload: { v: 3 },
        subject: undefined,
        runAt: EARLIER,
        notifyUserId: 'u1',
        accountId: 'a2',
      },
      { ...base, key: '2' },
    ])
  })

  test('counts a record without a time as due now', () => {
    const [merged] = distinctTaskRecords([{ ...base, runAt: LATER }, base], { now: NOW })

    expect(merged).toMatchObject({ runAt: NOW })
  })

  test('never confuses two works whose kind and key join the same way', () => {
    expect(
      distinctTaskRecords([
        { ...base, kind: 'a', key: 'b:c' },
        { ...base, kind: 'a:b', key: 'c' },
      ]),
    ).toHaveLength(2)
  })

  test('lets the application merge its own columns', () => {
    const [merged] = distinctTaskRecords(
      [
        { ...base, count: 1 },
        { ...base, count: 2 },
      ],
      { mergeExtra: (previous, next) => ({ count: previous.count + next.count }) },
    )

    expect(merged?.count).toBe(3)
  })
})

const finish = async () => taskDone()

const registry = {
  mail: { handler: finish },
  'site.publish': { handler: finish },
  'site.photos': { handler: finish },
} satisfies AnyTaskRegistry

describe('worker kinds', () => {
  test('claims everything by default', () => {
    expect(resolveWorkerKinds(registry)).toStrictEqual({ kinds: registry, deferWhenOnline: [] })
  })

  test('narrows with only and exclude, and cuts the deferrals to what is claimed', () => {
    const { kinds, deferWhenOnline } = resolveWorkerKinds(registry, {
      exclude: ['site.photos'],
      deferWhenOnline: [
        { lane: 'sites', kinds: ['site.publish', 'site.photos'] },
        { lane: 'photos', kinds: ['site.photos'] },
      ],
    })

    expect(Object.keys(kinds)).toStrictEqual(['mail', 'site.publish'])
    expect(deferWhenOnline).toStrictEqual([{ lane: 'sites', kinds: ['site.publish'] }])
    expect(Object.keys(resolveWorkerKinds(registry, { only: ['mail'] }).kinds)).toStrictEqual([
      'mail',
    ])
  })

  test('refuses a mistyped kind instead of leaving the worker idle', () => {
    // @ts-expect-error `mial` is not a kind of the registry
    expect(() => resolveWorkerKinds(registry, { only: ['mial'] })).toThrow('mial')
  })
})

test('summarizes kinds, holding those whose switch is off', () => {
  const row = { standing: false, total: 1, due: 0, oldestDueAt: null }

  const summary = summarizeKinds({
    registry: {
      open: { switch: 'on', handler: finish },
      held: { switch: 'off', handler: finish },
      unread: { switch: 'unread', handler: finish },
      free: { switch: false, handler: finish },
      clocked: { clock: { every: 1000 }, handler: finish },
    },
    switchStates: new Map([
      ['on', 'enabled'],
      ['off', 'disabled'],
    ]),
    rows: [
      { ...row, kind: 'open', state: 'QUEUED', total: 5, due: 2, oldestDueAt: EARLIER },
      { ...row, kind: 'open', state: 'RUNNING', total: 3 },
      { ...row, kind: 'held', state: 'QUEUED', total: 4, due: 4, oldestDueAt: EARLIER },
      { ...row, kind: 'unread', state: 'QUEUED', total: 2, due: 1, oldestDueAt: EARLIER },
      { ...row, kind: 'free', state: 'QUEUED', due: 1, oldestDueAt: NOW },
      { ...row, kind: 'clocked', state: 'QUEUED', standing: true },
      { ...row, kind: 'unknown', state: 'QUEUED', due: 1, oldestDueAt: NOW },
    ],
    failures: [{ kind: 'open' }, { kind: 'gone' }],
    lastRuns: [
      { kind: 'open', lastAt: EARLIER },
      { kind: 'open', lastAt: NOW },
    ],
    now: NOW,
  })

  const of = (kind: string) => summary.find((each) => each.kind === kind)

  expect(summary.map((each) => each.kind)).toStrictEqual([
    'clocked',
    'free',
    'gone',
    'held',
    'open',
    'unknown',
    'unread',
  ])
  expect(of('open')).toStrictEqual({
    kind: 'open',
    registered: true,
    switch: 'on',
    switchEnabled: true,
    switchState: 'enabled',
    clock: false,
    running: 3,
    queued: 2,
    waiting: 3,
    held: 0,
    failed: 1,
    lastRunAt: NOW,
    oldestDueAt: EARLIER,
    late: true,
  })
  expect(of('held')).toMatchObject({ held: 4, queued: 0, switchEnabled: false, late: false })
  expect(of('unread')).toMatchObject({ held: 2, switchEnabled: false, switchState: 'unavailable' })
  expect(of('free')).toMatchObject({ queued: 1, held: 0, switch: null, switchState: null })
  expect(of('clocked')).toMatchObject({ clock: true, waiting: 0, switchEnabled: null })
  expect(of('unknown')).toMatchObject({ registered: false, queued: 1, late: false })
  expect(taskBacklogPoints(summary, NOW).find((point) => point.kind === 'open')).toStrictEqual({
    kind: 'open',
    due: 2,
    scheduled: 3,
    running: 3,
    held: 0,
    oldestDueSeconds: 7200,
  })
})
