import diagnosticsChannel from 'node:diagnostics_channel'
import type { JsonRecord } from './json.js'
import type { SwitchChangeAction, SwitchStatus } from './outbox_switches.js'
import type { TaskSettlement } from './settlement.js'
import type { OutboxTask, RecordedTask, TaskOutcome, TaskRecordInput } from './types.js'

export interface TaskRecordMessage {
  records: readonly TaskRecordInput[]
  /** Whether the caller's own transaction decides if the tasks exist. */
  transactional: boolean
  /** Set once recorded. */
  recorded?: readonly RecordedTask[]
}

export interface TaskExecuteMessage {
  task: OutboxTask
  workerId: string
  /** Set once the handler answered. */
  outcome?: TaskOutcome
}

export interface TaskSettleMessage {
  task: OutboxTask
  workerId: string
  outcome: TaskOutcome
  /** Set once settled. Null when the attempt had lost its claim, so nothing was written. */
  next?: TaskSettlement | null
}

export interface TaskReclaimMessage {
  workerId: string
  /** Set once done: the tasks as they were when their lease ran out. */
  expired?: readonly OutboxTask[]
}

export interface DeliveryRunMessage {
  id: string
  /** The name given to the runner, such as its task kind. */
  name: string
  /** Set once the run ended. */
  run?: JsonRecord
}

export interface InboxProcessMessage {
  consumer: string
  messageId: string
  /** Whether the message is filed in the caller's own transaction. */
  transactional: boolean
  /** Set once processed, or found to be already. */
  duplicate?: boolean
}

export interface SwitchChangeMessage {
  key: string
  action: SwitchChangeAction
  actorId: string | null
  reason: string
  /** Set once stored: the switch as it is from now on. */
  status?: SwitchStatus
}

/**
 * Tracing channels of `node:diagnostics_channel`. Each one publishes `start`, `end`, `asyncStart`,
 * `asyncEnd` and `error` around its operation, and costs nothing without a subscriber:
 *
 * ```ts
 * taskExecuteChannel.subscribe({ asyncEnd: ({ task, outcome }) => ... })
 * ```
 */
export const taskRecordChannel = diagnosticsChannel.tracingChannel<TaskRecordMessage>(
  'adonis_outbox.task.record',
)

export const taskExecuteChannel = diagnosticsChannel.tracingChannel<TaskExecuteMessage>(
  'adonis_outbox.task.execute',
)

export const taskSettleChannel = diagnosticsChannel.tracingChannel<TaskSettleMessage>(
  'adonis_outbox.task.settle',
)

export const taskReclaimChannel = diagnosticsChannel.tracingChannel<TaskReclaimMessage>(
  'adonis_outbox.task.reclaim',
)

export const deliveryRunChannel = diagnosticsChannel.tracingChannel<DeliveryRunMessage>(
  'adonis_outbox.delivery.run',
)

export const inboxProcessChannel = diagnosticsChannel.tracingChannel<InboxProcessMessage>(
  'adonis_outbox.inbox.process',
)

export const switchChangeChannel = diagnosticsChannel.tracingChannel<SwitchChangeMessage>(
  'adonis_outbox.switch.change',
)
