import { OutboxService } from '@adonis-outbox/core'
import type {
  OutboxConfig as EngineConfig,
  RecordedTask,
  TaskRecordInputFor,
} from '@adonis-outbox/core'

type RecordedListener = (event: {
  tasks: readonly RecordedTask<any>[]
  transactional: boolean
}) => void

/** The outbox of an application, which also says what it recorded. */
export class AppOutboxService extends OutboxService<any, any, any, any, any> {
  readonly #onRecorded: RecordedListener

  constructor(config: EngineConfig<any, any, any, any, any>, onRecorded: RecordedListener) {
    super(config)
    this.#onRecorded = onRecorded
  }

  protected override derive(config: EngineConfig<any, any, any, any, any>): AppOutboxService {
    return new AppOutboxService(config, this.#onRecorded)
  }

  override async record<TKind extends string>(
    input: TaskRecordInputFor<any, any, TKind>,
    options: { tx?: any; now?: Date } = {},
  ): Promise<RecordedTask<TKind>> {
    const task = await super.record(input, options)

    this.#onRecorded({ tasks: [task], transactional: options.tx !== undefined })

    return task
  }

  override async recordMany(
    inputs: readonly TaskRecordInputFor<any, any>[],
    options: { tx?: any; now?: Date } = {},
  ): Promise<RecordedTask<any>[]> {
    const tasks = await super.recordMany(inputs, options)

    if (tasks.length > 0) {
      this.#onRecorded({ tasks, transactional: options.tx !== undefined })
    }

    return tasks
  }
}
