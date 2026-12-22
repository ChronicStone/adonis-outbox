import { OutboxWorker } from '@adonis-outbox/core'
import type { WorkerStartOptions } from '@adonis-outbox/core'

/** The worker of an application, which remembers whether it was started. */
export class AppOutboxWorker extends OutboxWorker<any, any, any, any, any> {
  #started = false

  /** A worker that never started has nothing to stop. */
  get started(): boolean {
    return this.#started
  }

  override start(options?: WorkerStartOptions<any>): void {
    super.start(options)
    this.#started = true
  }
}
