import type {
  DeliveryStore,
  InboxStore,
  MemoryAdapterOptions,
  MemoryTransaction,
  OutboxAdapter,
  OutboxTask,
  WritableSwitchStore,
} from '@adonis-outbox/core'
import type {
  DrizzleDatabase,
  DrizzleInboxStoreOptions,
  DrizzleSwitchStoreOptions,
} from '@adonis-outbox/drizzle'
import type {
  DrizzleAdapterOptions,
  DrizzleDatabaseLike,
  DrizzleDeliveryDefinitionLike,
  InferDrizzleTransaction,
  InferOutboxExtraFilters,
  InferOutboxExtraInput,
  InferOutboxTaskRow,
  OutboxSchemaLike,
  // Not the index, whose types need `drizzle-orm`: an application on Lucid does not have it.
} from '@adonis-outbox/drizzle/types'
import type {
  ExtraTaskColumn,
  ExtraTaskFilters,
  ExtraTaskInput,
  ExtraTaskRow,
  LucidDatabaseLike,
  LucidDeliveryDefinition,
  LucidOutboxSchemaOptions,
  LucidTransactionLike,
  TransactionOf,
} from '@adonis-outbox/lucid'
import { configProvider } from '@adonisjs/core'
import type { ApplicationService, ContainerBindings } from '@adonisjs/core/types'
import { fromApp } from './from_app.js'
import type { FromApp, NoDeliveryDefinition, OutboxDriver, OutboxDriverProvider } from './types.js'

export interface DrizzleDriverOptions<
  TDb extends DrizzleDatabaseLike,
  TSchema extends OutboxSchemaLike,
> extends Omit<DrizzleAdapterOptions<TDb, TSchema>, 'db' | 'listenUrl'> {
  /** The Drizzle instance, or a function that gives it once the application has booted. */
  db: FromApp<TDb>
  listenUrl?: OutboxDriver['listenUrl']
}

/** The transaction of the application's own Lucid, which `lucid.db` in the container types. */
export type AppLucidTransaction = ContainerBindings extends { 'lucid.db': infer TDatabase }
  ? TransactionOf<TDatabase>
  : LucidTransactionLike

/** A Lucid database that also opens its connections by name, as the `db` service does. */
interface LucidDatabaseService {
  connection: (name?: string) => ReturnType<LucidDatabaseLike['connection']>
}

type FilterColumns<TColumns extends readonly ExtraTaskColumn[]> = Record<
  string,
  keyof ExtraTaskRow<TColumns> & string
>

export interface LucidDriverOptions<
  TColumns extends readonly ExtraTaskColumn[] = readonly [],
  TFilterColumns extends FilterColumns<TColumns> = Record<never, never>,
> {
  /** A connection of `config/database.ts`. Defaults to its primary one. */
  connectionName?: string
  /** The options given to `createOutboxTables` in the migration, when it was given any. */
  schema?: LucidOutboxSchemaOptions<TColumns>
  /** The extra columns a merged record updates when it gives them a value. */
  conflictMergeColumns?: readonly (keyof ExtraTaskRow<TColumns> & string)[]
  /** More names for the `extraFilters` of `release`: `{ accountIds: 'accountId' }`. */
  filterColumns?: TFilterColumns
  listenUrl?: OutboxDriver['listenUrl']
}

const lucidDatabase = async (app: ApplicationService): Promise<LucidDatabaseService> => {
  // SAFETY: `@adonisjs/lucid` is an optional peer: only the application types its binding.
  const database: LucidDatabaseService = await app.container.make('lucid.db' as any)

  return database
}

/** Asked at each use: Lucid answers with another client while a test has a global transaction. */
const lucidConnection = (
  database: LucidDatabaseService,
  connectionName?: string,
): LucidDatabaseLike => ({
  connection: () => database.connection(connectionName),
  transaction: async (run) => {
    const result = await database.connection(connectionName).transaction(run)

    return result
  },
})

/**
 * Where the outbox keeps its tasks. A driver is only resolved when the application first uses the
 * outbox, so its database library is not even loaded before.
 */
export const drivers = {
  /** A Drizzle database, with the schema `createOutboxSchema` returned. */
  drizzle<TDb extends DrizzleDatabaseLike, TSchema extends OutboxSchemaLike>(
    options: DrizzleDriverOptions<TDb, TSchema>,
  ): OutboxDriverProvider<
    InferOutboxTaskRow<TSchema>,
    InferDrizzleTransaction<TDb>,
    InferOutboxExtraInput<TSchema>,
    InferOutboxExtraFilters<TSchema>,
    DrizzleDeliveryDefinitionLike
  > {
    const { db, listenUrl, ...adapterOptions } = options

    return configProvider.create(async (app) => {
      const {
        createDrizzleAdapter,
        createDrizzleDeliveryStore,
        createDrizzleInboxStore,
        createDrizzleSwitchStore,
      } = await import('@adonis-outbox/drizzle')

      const connection: any = await fromApp(app, db)

      // The adapter reads the same columns and transaction from its options as this driver does.
      const adapter: OutboxAdapter<any, any, any, any> = createDrizzleAdapter<DrizzleDatabase, any>(
        {
          ...adapterOptions,
          db: connection,
        },
      )

      // SAFETY: `OutboxSchemaLike` is any schema of `createOutboxSchema`, without its Drizzle types.
      const { inbox, switches } = options.schema as Partial<
        DrizzleInboxStoreOptions['schema'] & DrizzleSwitchStoreOptions['schema']
      >

      // A schema written before the inbox existed has none.
      const inboxStore: InboxStore<any> | undefined =
        inbox && createDrizzleInboxStore<DrizzleDatabase>({ db: connection, schema: { inbox } })

      // Nor one written before the switches did.
      const switchStore: WritableSwitchStore<any> | undefined =
        switches && createDrizzleSwitchStore({ db: connection, schema: { switches } })

      const createDeliveryStore = (definition: DrizzleDeliveryDefinitionLike): DeliveryStore<any> =>
        createDrizzleDeliveryStore<DrizzleDatabase, any, any>({
          db: connection,
          // SAFETY: the same tables, without their Drizzle types.
          definition: definition as any,
        })

      return { adapter, inboxStore, switchStore, createDeliveryStore, listenUrl }
    })
  },

  /** A connection of `@adonisjs/lucid`. */
  lucid<
    const TColumns extends readonly ExtraTaskColumn[] = readonly [],
    const TFilterColumns extends FilterColumns<TColumns> = Record<never, never>,
  >(
    options: LucidDriverOptions<TColumns, TFilterColumns> = {},
  ): OutboxDriverProvider<
    OutboxTask & ExtraTaskRow<TColumns>,
    AppLucidTransaction,
    ExtraTaskInput<TColumns>,
    ExtraTaskFilters<ExtraTaskRow<TColumns>, TFilterColumns>,
    LucidDeliveryDefinition
  > {
    const { conflictMergeColumns, connectionName, filterColumns, listenUrl, schema } = options

    return configProvider.create(async (app) => {
      const [
        {
          createLucidAdapter,
          createLucidDeliveryStore,
          createLucidInboxStore,
          createLucidSwitchStore,
        },
        database,
      ] = await Promise.all([import('@adonis-outbox/lucid'), lucidDatabase(app)])

      const db = lucidConnection(database, connectionName)

      const adapter: OutboxAdapter<any, any, any, any> = createLucidAdapter({
        ...schema,
        db,
        conflictMergeColumns,
        filterColumns,
      })

      const inboxStore: InboxStore<any> = createLucidInboxStore({ ...schema, db })
      const switchStore: WritableSwitchStore<any> = createLucidSwitchStore({ ...schema, db })

      const createDeliveryStore = (definition: LucidDeliveryDefinition): DeliveryStore<any> =>
        createLucidDeliveryStore({
          ...definition,
          columnNaming: definition.columnNaming ?? schema?.columnNaming,
          db,
        })

      return { adapter, inboxStore, switchStore, createDeliveryStore, listenUrl }
    })
  },

  /** Keeps the tasks in memory, for tests. Nothing outlives the process. */
  memory<
    TExtra extends object = Record<never, never>,
    TExtraFilters extends object = Record<never, never>,
  >(
    options?: MemoryAdapterOptions<TExtra, TExtraFilters>,
  ): OutboxDriverProvider<
    OutboxTask & TExtra,
    MemoryTransaction,
    Partial<TExtra>,
    TExtraFilters,
    NoDeliveryDefinition
  > {
    return configProvider.create(async () => {
      const { createMemoryAdapter, createMemoryInboxStore, createMemorySwitchStore } =
        await import('@adonis-outbox/core')

      const adapter = createMemoryAdapter(options)

      return {
        adapter,
        inboxStore: createMemoryInboxStore(adapter.database),
        switchStore: createMemorySwitchStore(),
      }
    })
  },

  /** An adapter of your own. */
  custom<
    TTask extends OutboxTask,
    TTx,
    TExtraInput extends object,
    TExtraFilters extends object,
    TDelivery = NoDeliveryDefinition,
  >(
    resolver: (
      app: ApplicationService,
    ) =>
      | OutboxDriver<TTask, TTx, TExtraInput, TExtraFilters, TDelivery>
      | Promise<OutboxDriver<TTask, TTx, TExtraInput, TExtraFilters, TDelivery>>,
  ): OutboxDriverProvider<TTask, TTx, TExtraInput, TExtraFilters, TDelivery> {
    return configProvider.create(async (app) => {
      const driver = await resolver(app)

      return driver
    })
  },
}
