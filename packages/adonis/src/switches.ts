import {
  createEnvSwitchStore,
  createMemorySwitchStore,
  createStaticSwitchStore,
  isWritableSwitchStore,
  OutboxError,
} from '@adonis-outbox/core'
import type {
  SwitchCatalog,
  SwitchDefinitions,
  SwitchReadOptions,
  SwitchReadValue,
  SwitchStore,
  WritableSwitchStore,
} from '@adonis-outbox/core'
import type { ApplicationService } from '@adonisjs/core/types'
import type { OutboxSwitchProvider } from './types.js'

/** A module whose default export is a store class, which the container builds. */
export interface SwitchStoreModule {
  default: new (...args: any[]) => any
}

/** A `SwitchStore` for these keys, or one written for any key, which may answer for more of them. */
export interface CustomSwitchStore<TKey extends string = string> extends Pick<
  SwitchStore,
  'source'
> {
  read: (
    keys: readonly TKey[],
    options: SwitchReadOptions,
  ) => Promise<ReadonlyMap<string, SwitchReadValue>>
}

export type CustomWritableSwitchStore<TKey extends string = string> = CustomSwitchStore<TKey> &
  Pick<WritableSwitchStore<TKey>, 'write'>

/** Gives a store from the booted application, or loads the class of one. */
export type SwitchStoreSource<TStore> = (
  app: ApplicationService,
) => TStore | Promise<TStore | SwitchStoreModule>

/** The switches of an application, and where their state may be kept. */
export interface AdonisSwitchCatalog<
  TDefs extends SwitchDefinitions = SwitchDefinitions,
> extends SwitchCatalog<TDefs> {
  /** A table in the database of the driver, which operators change while the application runs. */
  database: () => OutboxSwitchProvider<keyof TDefs & string, true>

  /**
   * Values of the environment: `true`, `false`, `1` or `0`. A value given as `undefined` follows the
   * default of its switch, and so does a switch left out. With `requireAll`, both are refused.
   */
  env: (
    values: Partial<Record<keyof TDefs & string, boolean | string | undefined>>,
    options?: { requireAll?: boolean },
  ) => OutboxSwitchProvider<keyof TDefs & string, false>

  /** Values fixed in the code. A switch left out follows its default. */
  static: (
    values?: Partial<Record<keyof TDefs & string, boolean>>,
  ) => OutboxSwitchProvider<keyof TDefs & string, false>

  /** The memory of this process, for tests: another process does not see its changes. */
  memory: (
    initial?: Partial<Record<keyof TDefs & string, boolean>>,
  ) => OutboxSwitchProvider<keyof TDefs & string, true>

  /**
   * A store of your own: a function that builds it, or one that loads its class, which the container
   * then builds.
   *
   * ```ts
   * switches.custom(() => import('#services/outbox_switch_store'), { writable: true })
   * switches.custom((app) => createFlagStore(app.config.get('flags')))
   * ```
   *
   * Operators can only change it with `writable: true`, whatever its methods are.
   *
   * Load a class rather than ask the container for it here: TypeScript refuses as circular a
   * configuration that reads types made from itself. For the same reason the loaded class is not
   * checked here, so have it implement `SwitchStore` or `WritableSwitchStore`. It must not import
   * `adonis-outbox/service`, which waits for the store.
   */
  custom: ProvideCustomStore<keyof TDefs & string>
}

interface ProvideCustomStore<TKey extends string> {
  (
    source: SwitchStoreSource<CustomSwitchStore<TKey>>,
    options?: { writable?: false },
  ): OutboxSwitchProvider<TKey, false>
  (
    source: SwitchStoreSource<CustomWritableSwitchStore<TKey>>,
    options: { writable: true },
  ): OutboxSwitchProvider<TKey, true>
}

// Loose on purpose: the class of a module is not checked before it runs.
const isModule = (value: unknown): value is SwitchStoreModule =>
  typeof value === 'object' &&
  value !== null &&
  !('read' in value) &&
  'default' in value &&
  typeof value.default === 'function'

const isStore = (value: unknown): value is SwitchStore<any> =>
  typeof value === 'object' && value !== null && 'read' in value && typeof value.read === 'function'

const resolveCustomStore = async (
  app: ApplicationService,
  source: SwitchStoreSource<SwitchStore<any>>,
): Promise<SwitchStore<any>> => {
  const given = await source(app)
  const store: unknown = isModule(given) ? await app.container.make(given.default) : given

  if (!isStore(store)) {
    throw new OutboxError(
      '`switches.custom` needs a store with a `read` method, or a module whose default export is the class of one.',
      { code: 'E_OUTBOX_OPTIONS' },
    )
  }

  return store
}

/** The store as `writable` declares it, so running never contradicts the types. */
const asDeclared = (store: SwitchStore<any>, writable: boolean): SwitchStore<any> => {
  if (writable && !isWritableSwitchStore(store)) {
    throw new OutboxError(
      '`switches.custom` was given `writable: true`, but its store has no `write` method.',
      { code: 'E_SWITCH_READ_ONLY' },
    )
  }

  if (!writable && isWritableSwitchStore(store)) {
    return { source: store.source, read: (keys, options) => store.read(keys, options) }
  }

  return store
}

/**
 * Declares the switches that can hold task kinds, then says where their state is kept:
 *
 * ```ts
 * // start/switches.ts
 * export const switches = defineSwitches({
 *   mailer: { description: 'Every e-mail' },
 *   crm: { default: 'disabled' },
 * })
 *
 * // start/tasks.ts
 * export const tasks = defineTasks(switches)({ ... })
 *
 * // config/outbox.ts
 * defineConfig({ driver, tasks, switches: switches.database() })
 * ```
 */
export const defineSwitches = <const TDefs extends SwitchDefinitions>(
  definitions: TDefs,
): AdonisSwitchCatalog<TDefs> => {
  type Key = keyof TDefs & string

  const provide = <TWritable extends boolean>(
    resolve: OutboxSwitchProvider<Key, TWritable>['resolve'],
  ): OutboxSwitchProvider<Key, TWritable> => ({ definitions, resolve })

  return {
    definitions,

    database: () =>
      provide<true>((_app, driver) => {
        if (!driver.switchStore) {
          throw new OutboxError(
            'The outbox driver has no switch store for `switches.database()`. Give `drivers.drizzle` a schema with a `switches` table, or return a `switchStore` from `drivers.custom`.',
            { code: 'E_SWITCHES_NOT_CONFIGURED' },
          )
        }

        return driver.switchStore
      }),

    // Built now, so a wrong value stops the application while it loads its configuration.
    env: (values, options = {}) => {
      const missing = options.requireAll
        ? Object.fromEntries(Object.keys(definitions).map((key) => [key, undefined]))
        : {}

      const store = createEnvSwitchStore({ ...missing, ...values }, options)

      return provide<false>(() => store)
    },

    static: (values) => {
      const store = createStaticSwitchStore(values)

      return provide<false>(() => store)
    },

    memory: (initial) => provide<true>(() => createMemorySwitchStore(initial)),

    custom: (
      source: SwitchStoreSource<SwitchStore<any>>,
      { writable = false }: { writable?: boolean } = {},
    ) => provide<any>(async (app) => asDeclared(await resolveCustomStore(app, source), writable)),
  }
}
