import {
  createStaticSwitchStore,
  OutboxFence,
  OutboxInbox,
  OutboxOverview,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  resolveOutboxOptions,
  SWITCHES_NOTIFY_PAYLOAD,
} from '@adonis-outbox/core'
import type {
  InboxStore,
  OutboxConfig as EngineConfig,
  OutboxLifecycleHooks,
  OutboxTelemetry,
} from '@adonis-outbox/core'
import { configProvider } from '@adonisjs/core'
import { RuntimeException } from '@adonisjs/core/exceptions'
import type { ApplicationService, EmitterService, LoggerService } from '@adonisjs/core/types'
import type { AppOutboxWorker } from './app_outbox_worker.js'
import { fromApp } from './from_app.js'
import { noInboxStore } from './no_inbox_store.js'
import type { OutboxConfig, OutboxDriver } from './types.js'

type AnyOutboxConfig = OutboxConfig<any, any, any, any, any>

type AnyHooks = OutboxLifecycleHooks<any, any, any, any>

/** What the services share: one adapter, one set of hooks, one inbox, one set of switches. */
interface ResolvedOutbox {
  engine: EngineConfig<any, any, any, any, any>
  inboxStore: InboxStore<any>
  /** Also there without any switch, unlike the ones of `engine`: it then has none to list. */
  switches: OutboxSwitches<any, any>
  listenUrl: OutboxDriver['listenUrl']
}

/**
 * Registers `outbox`, `outbox.worker`, `outbox.fence`, `outbox.overview`, `outbox.inbox` and
 * `outbox.switches`. Each is the alias of its class, which `@inject()` reads: both give the same
 * instance, and swapping the class in a test swaps both.
 */
export default class OutboxProvider {
  #resolved: Promise<ResolvedOutbox> | null = null
  readonly #running = new Set<AppOutboxWorker>()

  constructor(protected app: ApplicationService) {}

  register(): void {
    this.#singleton(OutboxService, async () => {
      const [{ AppOutboxService }, { engine }, emitter, logger] = await Promise.all([
        import('./app_outbox_service.js'),
        this.#resolve(),
        this.app.container.make('emitter'),
        this.app.container.make('logger'),
      ])

      return new AppOutboxService(engine, async (event) => {
        try {
          await emitter.emit('outbox:recorded', event)
        } catch (error) {
          // The tasks are recorded: a listener that fails must not make the caller record them again.
          logger.error({ err: error }, 'A listener of outbox:recorded failed.')
        }
      })
    })

    this.#singleton(OutboxWorker, async () => {
      const [{ AppOutboxWorker: Worker }, { engine, listenUrl }] = await Promise.all([
        import('./app_outbox_worker.js'),
        this.#resolve(),
      ])

      return new Worker(
        { ...engine, getListenUrl: isUrl(listenUrl) ? () => listenUrl : listenUrl },
        this.#running,
      )
    })

    this.#singleton(OutboxFence, async () => {
      const { engine } = await this.#resolve()

      return new OutboxFence(engine)
    })

    this.#singleton(OutboxOverview, async () => {
      const { engine } = await this.#resolve()

      return new OutboxOverview(engine)
    })

    this.#singleton(OutboxInbox, async () => {
      const { engine, inboxStore } = await this.#resolve()

      return new OutboxInbox({ store: inboxStore, options: engine.options })
    })

    this.#singleton(OutboxSwitches, async () => {
      const { switches } = await this.#resolve()

      return switches
    })

    this.app.container.alias('outbox', OutboxService)
    this.app.container.alias('outbox.worker', OutboxWorker)
    this.app.container.alias('outbox.fence', OutboxFence)
    this.app.container.alias('outbox.overview', OutboxOverview)
    this.app.container.alias('outbox.inbox', OutboxInbox)
    this.app.container.alias('outbox.switches', OutboxSwitches)
  }

  /** Stops the workers this process runs. An application that only records has none. */
  async shutdown(): Promise<void> {
    await Promise.all([...this.#running].map((worker) => worker.stop()))
  }

  /**
   * A singleton that can be asked for again after it failed. The container keeps the error of a
   * singleton for good, so a database that was not up yet would break it until the next restart.
   */
  #singleton<TService extends abstract new (...args: any[]) => any>(
    service: TService,
    build: () => Promise<InstanceType<TService>>,
  ) {
    this.app.container.singleton(service, async () => {
      try {
        return await build()
      } catch (error) {
        this.#singleton(service, build)

        throw error
      }
    })
  }

  /** Built once, whichever service is asked for first, and again after a failure. */
  async #resolve(): Promise<ResolvedOutbox> {
    this.#resolved ??= this.#build()

    const resolving = this.#resolved

    try {
      return await resolving
    } catch (error) {
      // Several services may have waited for it: only the attempt that failed is forgotten.
      if (this.#resolved === resolving) {
        this.#resolved = null
      }

      throw error
    }
  }

  async #build(): Promise<ResolvedOutbox> {
    const config = this.app.config.get<AnyOutboxConfig | undefined>('outbox')

    if (!config) {
      throw new RuntimeException(
        'Missing "config/outbox.ts". Run "node ace configure adonis-outbox" to create it.',
      )
    }

    const shared = {
      registry: config.tasks,
      options: config.options,
      resolveHandler: (handler: new (...args: any[]) => any) => this.app.container.make(handler),
    }

    if (this.#isWarmingUp()) {
      const {
        createMemoryAdapter,
        createMemoryDeliveryStore,
        createMemoryInboxStore,
        createMemorySwitchStore,
      } = await import('@adonis-outbox/core')

      const adapter = createMemoryAdapter()

      const switches = new OutboxSwitches<any, any>({
        definitions: config.switches?.definitions ?? {},
        store: createMemorySwitchStore(),
        registry: config.tasks,
        options: config.options,
      })

      return {
        engine: {
          ...shared,
          adapter,
          switches: config.switches && switches,
          createDeliveryStore: () => createMemoryDeliveryStore({ database: adapter.database }),
        },
        inboxStore: createMemoryInboxStore(adapter.database),
        switches,
        listenUrl: undefined,
      }
    }

    const driver = await configProvider.resolve<OutboxDriver<any, any, any, any>>(
      this.app,
      config.driver,
    )

    if (!driver) {
      throw new RuntimeException(
        'Invalid "driver" in "config/outbox.ts". Use one of the "drivers" of "adonis-outbox".',
      )
    }

    const [emitter, logger, switchStore, hooks, configuredTelemetry, delivery] = await Promise.all([
      this.app.container.make('emitter'),
      this.app.container.make('logger'),
      config.switches?.resolve(this.app, driver),
      fromApp(this.app, config.hooks),
      fromApp(this.app, config.telemetry),
      fromApp(this.app, config.delivery),
    ])

    const telemetry = configuredTelemetry ?? logTo(logger)
    const { notifyChannel } = resolveOutboxOptions(config.options)

    const switches = new OutboxSwitches<any, any>({
      definitions: config.switches?.definitions ?? {},
      // Without a switch, there is nothing to read, and nothing to change either.
      store: switchStore ?? createStaticSwitchStore(),
      registry: config.tasks,
      options: config.options,
      telemetry,
      notify: () => driver.adapter.notify(notifyChannel, undefined, SWITCHES_NOTIFY_PAYLOAD),
      onChanged: (context) =>
        both(
          () => hooks?.onSwitchChanged?.(context),
          () => emitter.emit('outbox:switch:changed', context),
        ),
    })

    return {
      engine: {
        ...shared,
        adapter: driver.adapter,
        // Left out, the engine refuses a task that names a switch.
        switches: config.switches && switches,
        telemetry,
        hooks: withEvents(hooks ?? {}, emitter),
        createDeliveryStore: driver.createDeliveryStore?.bind(driver),
        delivery,
      },
      inboxStore: driver.inboxStore ?? noInboxStore,
      switches,
      listenUrl: driver.listenUrl,
    }
  }

  /**
   * An application that warms up (`node ace codegen`) boots without ever starting, and its
   * providers are never shut down. Its preload files may still record a task, which then goes to
   * memory: no database is opened.
   */
  #isWarmingUp() {
    // The first releases of AdonisJS v7 have no mode.
    return this.app.getMode?.() === 'warmup'
  }
}

const isUrl = (listenUrl: OutboxDriver['listenUrl']): listenUrl is string =>
  typeof listenUrl === 'string'

const logTo = (logger: LoggerService): Partial<OutboxTelemetry> => ({
  log: ({ level, message, error, fields }) => {
    logger[level]({ ...fields, err: error }, message)
  },
})

/** A hook that fails neither keeps the event from being emitted, nor its error from the engine. */
const both = async (hook: () => void | Promise<void>, event: () => Promise<void>) => {
  try {
    await hook()
  } finally {
    await event()
  }
}

/** The application's hooks, each followed by the event of the same name. */
const withEvents = (hooks: AnyHooks, emitter: EmitterService): AnyHooks => ({
  onSettledInTx: hooks.onSettledInTx?.bind(hooks),
  onReclaimedInTx: hooks.onReclaimedInTx?.bind(hooks),
  // `OutboxSwitches` runs it, then emits its event.
  onSwitchChanged: hooks.onSwitchChanged?.bind(hooks),
  onSettled: async (context) => {
    const { txResult: _, ...event } = context

    await both(
      () => hooks.onSettled?.(context),
      () => emitter.emit('outbox:settled', event),
    )
  },
  onReclaimed: async (context) => {
    const { txResult: _, ...event } = context

    await both(
      () => hooks.onReclaimed?.(context),
      () => emitter.emit('outbox:reclaimed', event),
    )
  },
  onExhausted: async (context) => {
    await both(
      () => hooks.onExhausted?.(context),
      () => emitter.emit('outbox:exhausted', context),
    )
  },
  onCancelled: async (context) => {
    await both(
      () => hooks.onCancelled?.(context),
      () => emitter.emit('outbox:cancelled', context),
    )
  },
})
