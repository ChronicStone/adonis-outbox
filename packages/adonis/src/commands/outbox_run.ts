import { OutboxError, resolveWorkerKinds } from '@adonis-outbox/core'
import type { AnyTaskRegistry, LaneDeferral } from '@adonis-outbox/core'
import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import type { OutboxConfig } from '../types.js'

/** `--only=a,b --only=c` is `['a', 'b', 'c']`. */
const splitKinds = (values: readonly string[]) =>
  values.flatMap((value) => value.split(',')).flatMap((kind) => kind.trim() || [])

/** `sites:site.build,site.check` leaves two kinds to the `sites` lane. */
const parseDeferral = (value: string): LaneDeferral => {
  const [lane = '', ...rest] = value.split(':')
  const kinds = splitKinds([rest.join(':')])

  if (!lane.trim() || kinds.length === 0) {
    throw new OutboxError(`--defer expects "lane:kind,kind", not "${value}".`, {
      code: 'E_OUTBOX_RUN_FLAGS',
    })
  }

  return { lane: lane.trim(), kinds }
}

export default class OutboxRun extends BaseCommand {
  static override commandName = 'outbox:run'
  static override description = 'Run the background tasks recorded in the outbox'
  static override help = [
    'Run every task kind:',
    '  {{ binaryName }} outbox:run',
    '',
    'Run the "sites" lane of config/outbox.ts:',
    '  {{ binaryName }} outbox:run --lane=sites',
    '',
    'Leave two kinds to the workers of the "sites" lane while one is online:',
    '  {{ binaryName }} outbox:run --defer=sites:site.build,site.check',
  ]

  static override options: CommandOptions = { startApp: true, staysAlive: true }

  @flags.number({ alias: 'c', description: 'Tasks to run at the same time' })
  declare concurrency?: number

  @flags.string({ alias: 'l', description: 'Name of a lane of config/outbox.ts to run' })
  declare lane?: string

  @flags.array({ description: 'The only kinds to run. Replaces those of the lane' })
  declare only?: string[]

  @flags.array({ description: 'Kinds never to run. Replaces those of the lane' })
  declare exclude?: string[]

  @flags.array({ description: 'Kinds left to a lane while it is online, as "lane:kind,kind"' })
  declare defer?: string[]

  /** The command stays alive, so it always ends the application itself, whatever happened. */
  override async run(): Promise<void> {
    let interrupt: (() => Promise<void>) | undefined

    try {
      const start = this.#plan()
      const worker = await this.app.container.make('outbox.worker')

      if (this.app.container.hasBinding('router')) {
        // Handlers may build URLs, which needs the routes.
        const router = await this.app.container.make('router')

        router.commit()
      }

      // Before the provider shuts down, so running tasks still have their database.
      const stopped = new Promise<void>((resolve) => {
        this.app.terminating(async () => {
          const stopping = worker.stop()

          resolve(stopping)
          await stopping
        })
      })

      // AdonisJS only handles SIGTERM. A second Ctrl+C does not wait for the running tasks.
      interrupt = async () => {
        await this.app.terminate()
      }

      process.once('SIGINT', interrupt)

      worker.start(start)
      this.logger.info(
        `Worker ${worker.workerId} runs ${Object.keys(start.kinds).length} task kind(s)${
          this.lane ? ` as the "${this.lane}" lane` : ''
        }`,
      )
      await stopped
    } catch (error) {
      this.exitCode = 1

      throw error
    } finally {
      if (interrupt) {
        process.off('SIGINT', interrupt)
      }

      await this.terminate()
    }
  }

  /** The lane of the configuration, overridden by the flags. */
  #plan() {
    const config = this.app.config.get<OutboxConfig>('outbox')
    const lane = this.#lane(config)
    const { concurrency = lane?.concurrency } = this

    if (concurrency !== undefined && (!Number.isInteger(concurrency) || concurrency < 1)) {
      throw new OutboxError('--concurrency must be a positive integer.', {
        code: 'E_OUTBOX_RUN_FLAGS',
      })
    }

    const only = this.only ? splitKinds(this.only) : lane?.kinds
    const exclude = this.exclude ? splitKinds(this.exclude) : lane?.exclude
    const deferWhenOnline = this.defer?.map(parseDeferral) ?? lane?.deferWhenOnline

    assertKnown(config.tasks, [
      ...(only ?? []),
      ...(exclude ?? []),
      ...(deferWhenOnline ?? []).flatMap((deferral) => deferral.kinds),
    ])

    const claimed = resolveWorkerKinds(config.tasks, { only, exclude, deferWhenOnline })

    if (Object.keys(claimed.kinds).length === 0) {
      throw new OutboxError('This worker would run no task kind.', { code: 'E_OUTBOX_RUN_FLAGS' })
    }

    return { ...claimed, concurrency, lanes: this.lane ? [this.lane] : [] }
  }

  #lane(config: OutboxConfig) {
    if (this.lane === undefined) {
      return
    }

    const lanes = config.lanes ?? {}

    if (!Object.hasOwn(lanes, this.lane)) {
      const known = Object.keys(lanes).join(', ') || 'none'

      throw new OutboxError(
        `No lane is named "${this.lane}" in config/outbox.ts. Lanes: ${known}.`,
        { code: 'E_OUTBOX_LANE_UNKNOWN' },
      )
    }

    return lanes[this.lane]
  }
}

/** A mistyped kind would otherwise be run, or never run, without a word. */
const assertKnown = (registry: AnyTaskRegistry, kinds: readonly string[]) => {
  const unknown = kinds.filter((kind) => !Object.hasOwn(registry, kind))

  if (unknown.length > 0) {
    throw new OutboxError(`No task kind is registered as ${unknown.join(', ')}.`, {
      code: 'E_TASK_KIND_UNKNOWN',
    })
  }
}
