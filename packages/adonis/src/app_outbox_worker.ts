import { OutboxWorker } from '@adonis-outbox/core'
import type { OutboxWorkerConfig, WorkerStartOptions } from '@adonis-outbox/core'

type AnyWorkerConfig = OutboxWorkerConfig<any, any, any, any, any>

/** The worker of an application, which knows the ones to stop with it. */
export class AppOutboxWorker extends OutboxWorker<any, any, any, any, any> {
  /** The workers that started and did not stop, this one and those made from it. */
  readonly #running: Set<AppOutboxWorker>

  constructor(config: AnyWorkerConfig, running: Set<AppOutboxWorker>) {
    super(config)
    this.#running = running
  }

  protected override derive(config: AnyWorkerConfig): AppOutboxWorker {
    return new AppOutboxWorker(config, this.#running)
  }

  override start(options?: WorkerStartOptions<any>): void {
    super.start(options)
    this.#running.add(this)
  }

  override async stop(): Promise<void> {
    await super.stop()
    this.#running.delete(this)
  }
}
