import type { OutboxAdapter } from './adapter.js'
import { resolveOutboxOptions } from './constants.js'
import type { OutboxOptions } from './constants.js'
import { TaskLeaseLostError } from './errors.js'
import type { OutboxTask } from './types.js'

/**
 * The lock of a piece of work: an attempt holds it while its claim token is still the task's, the
 * task still runs, and its lease has more than a few seconds left. A replaced worker fails this
 * check, so it cannot overlap the attempt that replaced it.
 */
export class OutboxFence {
  private readonly adapter: Pick<OutboxAdapter, 'holdsLease'>
  private readonly marginMs: number

  constructor(input: {
    adapter: Pick<OutboxAdapter<any, any, any, any>, 'holdsLease'>
    options?: Partial<OutboxOptions>
  }) {
    this.adapter = input.adapter
    this.marginMs = resolveOutboxOptions(input.options).fenceMarginMs
  }

  /** Throws `TaskLeaseLostError` unless the attempt still holds the task. */
  async assertHeld(task: Pick<OutboxTask, 'claimToken' | 'id'>): Promise<void> {
    const held =
      task.claimToken !== null &&
      (await this.adapter.holdsLease({
        taskId: task.id,
        claimToken: task.claimToken,
        leaseAfter: new Date(Date.now() + this.marginMs),
      }))

    if (!held) {
      throw new TaskLeaseLostError()
    }
  }
}
