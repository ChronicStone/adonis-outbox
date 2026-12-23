const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export const TASK_STATES = {
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  DONE: 'DONE',
  SKIPPED: 'SKIPPED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
} as const

export const TASK_ATTEMPT_OUTCOMES = {
  DONE: 'DONE',
  AGAIN: 'AGAIN',
  RETRY: 'RETRY',
  WAIT: 'WAIT',
  SKIP: 'SKIP',
  FAIL: 'FAIL',
  LEASE_LOST: 'LEASE_LOST',
  REQUEUED: 'REQUEUED',
  CANCELLED: 'CANCELLED',
} as const

export const TASK_OPERATOR_CODES = {
  REQUEUE: 'OPERATOR_REQUEUE',
  RUN_NOW: 'OPERATOR_RUN_NOW',
  CANCEL: 'OPERATOR_CANCEL',
  IGNORE: 'OPERATOR_IGNORE',
} as const

export const TASK_PROGRESS_PHASES = {
  RUNNING: 'RUNNING',
  QUEUED: 'QUEUED',
  SCHEDULED: 'SCHEDULED',
  WAITING: 'WAITING',
} as const

/** Codes the engine itself writes on a task and its attempts. */
export const TASK_ENGINE_CODES = {
  /** The attempt stopped because another worker may already hold the task. */
  LEASE_LOST: 'LEASE_LOST',
  /** The handler threw instead of returning an outcome. */
  UNEXPECTED_ERROR: 'UNEXPECTED_ERROR',
  /** The persisted payload no longer matches the kind's schema, so the handler never ran. */
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  /** The handler returned a result its schema refuses. Its side effects already happened. */
  INVALID_RESULT: 'INVALID_RESULT',
} as const

/** Attempt outcomes that count as a success in the overview. */
export const TASK_SUCCEEDED_OUTCOMES = [
  TASK_ATTEMPT_OUTCOMES.DONE,
  TASK_ATTEMPT_OUTCOMES.AGAIN,
] as const

/** Attempt outcomes that count as a failure in the overview. */
export const TASK_FAILED_OUTCOMES = [
  TASK_ATTEMPT_OUTCOMES.RETRY,
  TASK_ATTEMPT_OUTCOMES.FAIL,
  TASK_ATTEMPT_OUTCOMES.LEASE_LOST,
] as const

export const DELIVERY_STATUSES = {
  PLANNED: 'PLANNED',
  PROCESSING: 'PROCESSING',
  SENT: 'SENT',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
} as const

export const DELIVERY_RECIPIENT_STATUSES = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  SENT: 'SENT',
  FAILED: 'FAILED',
  SKIPPED: 'SKIPPED',
} as const

/** Marks a message that may have left: it is never sent again unless an operator resets it. */
export const DELIVERY_UNCERTAIN = 'DELIVERY_UNCERTAIN'

/** What a notification on `notifyChannel` carries when the switches changed, and not a task. */
export const SWITCHES_NOTIFY_PAYLOAD = 'outbox:switches:v1'

/** Payload markers that outlive a merged request. An application adds its own with an option. */
export const DEFAULT_STICKY_PAYLOAD_KEYS = ['accepted', 'refused'] as const

/** Payload markers `accept()` and `refuse()` write. They are hidden from payload schemas. */
export const COORDINATION_PAYLOAD_KEYS = ['accepted', 'refused'] as const

export const DEFAULT_RETRY_LADDER_MS = [
  60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 43_200_000, 86_400_000,
] as const

export interface OutboxOptions {
  pollIntervalMs: number
  /** Postgres channel a recorded task notifies, so a worker claims it before its next poll. */
  notifyChannel: string
  /** Names the LISTEN connection of a worker in `pg_stat_activity`. */
  listenApplicationName: string
  /** A LISTEN connection that has not answered by then is dropped and retried. */
  listenConnectTimeoutMs: number
  /** How long `stop()` waits for a LISTEN connection to close before it cuts the socket. */
  listenCloseWaitMs: number
  listenRetryInitialMs: number
  listenRetryMaxMs: number
  concurrency: number
  leaseMs: number
  heartbeatMs: number
  /** Lease time that must be left for `fence()` to let a provider write through. */
  fenceMarginMs: number
  /**
   * How long a polling worker trusts the switches and the online lanes it last read. With 0, it
   * reads the switches again before each claim.
   */
  switchCacheMs: number
  /** A switch store that has not answered by then counts as unavailable. */
  switchReadTimeoutMs: number
  /**
   * What a polling worker does with the kinds that have a switch while the switches cannot be read:
   * `hold` keeps their tasks queued, `lastKnown` goes on with what it last read, and holds what it
   * never read. A kind without a switch runs either way.
   */
  switchOnError: 'hold' | 'lastKnown'
  workerPresenceMs: number
  backlogSampleMs: number
  workerStaleMs: number
  workerRetentionMs: number
  retryLadderMs: readonly number[]
  standingRetryCapMs: number
  /**
   * The share of a retry delay that is random, from 0 to below 1: with 0.2, a retry comes after 80%
   * to 100% of its delay, so tasks that failed together do not all come back at once.
   */
  retryJitter: number
  settledRetentionMs: number
  failedRetentionMs: number
  purgeBatchSize: number
  errorMaxLength: number
  reconcileBatchSize: number
  recordBatchSize: number
  /** Lost tasks taken back in one transaction. */
  reclaimBatchSize: number
  lateAfterMs: number
  historyLimit: number
  /**
   * Payload markers a merged record keeps from the live task. Your own replace the default ones, so
   * list `accepted` and `refused` too if you call `accept()` and `refuse()`.
   */
  stickyPayloadKeys: readonly string[]
  overviewFailureLimit: number
  overviewHoursWindowMs: number
  overviewDaysWindowMs: number
  /** IANA time zone the overview groups its days in. */
  overviewTimeZone: string
  /**
   * How long a delivery run holds its delivery. Past it, the run starts no new message and another
   * run may take the delivery over. Longer than the slowest send, so nothing is sent twice at once.
   */
  deliveryClaimLeaseMs: number
  /** Messages a delivery sends at once, when it keeps a row for each person. */
  deliveryConcurrency: number
}

export const DEFAULT_OUTBOX_OPTIONS = {
  pollIntervalMs: SECOND_MS,
  notifyChannel: 'adonis_outbox_tasks',
  listenApplicationName: 'adonis-outbox-listen',
  listenConnectTimeoutMs: 5 * SECOND_MS,
  listenCloseWaitMs: SECOND_MS,
  listenRetryInitialMs: 500,
  listenRetryMaxMs: 10 * SECOND_MS,
  concurrency: 4,
  leaseMs: 2 * MINUTE_MS,
  heartbeatMs: 30 * SECOND_MS,
  fenceMarginMs: 5 * SECOND_MS,
  switchCacheMs: 5 * SECOND_MS,
  switchReadTimeoutMs: 2 * SECOND_MS,
  switchOnError: 'hold',
  workerPresenceMs: 15 * SECOND_MS,
  backlogSampleMs: 30 * SECOND_MS,
  workerStaleMs: MINUTE_MS,
  workerRetentionMs: DAY_MS,
  retryLadderMs: DEFAULT_RETRY_LADDER_MS,
  standingRetryCapMs: HOUR_MS,
  retryJitter: 0,
  settledRetentionMs: 30 * DAY_MS,
  failedRetentionMs: 180 * DAY_MS,
  purgeBatchSize: 1000,
  errorMaxLength: 500,
  reconcileBatchSize: 500,
  recordBatchSize: 500,
  reclaimBatchSize: 500,
  lateAfterMs: 5 * MINUTE_MS,
  historyLimit: 50,
  stickyPayloadKeys: DEFAULT_STICKY_PAYLOAD_KEYS,
  overviewFailureLimit: 100,
  overviewHoursWindowMs: DAY_MS,
  overviewDaysWindowMs: 14 * DAY_MS,
  overviewTimeZone: 'UTC',
  deliveryClaimLeaseMs: 2 * MINUTE_MS,
  deliveryConcurrency: 4,
} as const satisfies OutboxOptions

/** The defaults with the given overrides. An override set to `undefined` keeps its default. */
export const resolveOutboxOptions = (
  overrides: Partial<OutboxOptions> = {},
  defaults: OutboxOptions = DEFAULT_OUTBOX_OPTIONS,
): OutboxOptions => {
  const given = Object.fromEntries(
    Object.entries(overrides).filter(([, value]) => value !== undefined),
  )

  return { ...defaults, ...given }
}
