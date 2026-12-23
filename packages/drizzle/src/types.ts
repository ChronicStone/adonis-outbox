import type {
  DELIVERY_RECIPIENT_STATUSES,
  DELIVERY_STATUSES,
  InboxMessage,
  JsonRecord,
  OutboxTask,
  OutboxTaskColumns,
  TaskExtraColumns,
} from '@adonis-outbox/core'

/*
 * What the adapter infers from a database and a schema, without a type of `drizzle-orm`: a package
 * that offers this adapter among others can then be type-checked where Drizzle is not installed.
 */

/** Any Drizzle database, by the methods the adapter calls. */
export interface DrizzleDatabaseLike {
  select: (...args: any[]) => any
  insert: (...args: any[]) => any
  update: (...args: any[]) => any
  delete: (...args: any[]) => any
  execute: (...args: any[]) => any
  transaction: (run: (tx: any) => Promise<any>, ...rest: any[]) => Promise<any>
}

/** A Drizzle table, by the rows it reads and writes. */
export interface DrizzleTableLike<TRow extends object = object> {
  readonly $inferSelect: TRow
  readonly $inferInsert: object
}

/** What an operator last said of a switch, as the table holds it. */
interface SwitchRow {
  key: string
  enabled: boolean | null
  until: Date | null
  reason: string
  actorId: string | null
  updatedAt: Date
  revision: string
}

/** Any schema `createOutboxSchema` returned, by its rows. */
export interface OutboxSchemaLike {
  readonly tasks: DrizzleTableLike<OutboxTaskColumns>
  readonly taskAttempts: DrizzleTableLike
  readonly taskWorkers: DrizzleTableLike
  readonly inbox?: DrizzleTableLike<InboxMessage & { processedAt: Date }>
  readonly switches?: DrizzleTableLike<SwitchRow>
  readonly actorColumn: string
}

/** The transaction `db.transaction` hands to its callback. */
export type InferDrizzleTransaction<TDb extends DrizzleDatabaseLike> = Parameters<
  Parameters<TDb['transaction']>[0]
>[0]

type Flatten<T> = { [K in keyof T]: T[K] }

/** The application's own columns, as a row holds them. */
type ExtraRow<TSchema extends OutboxSchemaLike> = Flatten<
  Omit<TSchema['tasks']['$inferSelect'], keyof OutboxTaskColumns>
>

/** A task row: the engine's columns, then the application's own with their exact types. */
export type InferOutboxTaskRow<TSchema extends OutboxSchemaLike> = OutboxTask<
  JsonRecord,
  JsonRecord,
  ExtraRow<TSchema>
>

/** The application's own columns as a handler reads them: the `TExtra` of `defineTasks`. */
export type InferOutboxExtraColumns<TSchema extends OutboxSchemaLike> = TaskExtraColumns<
  InferOutboxTaskRow<TSchema>
>

/**
 * The application's columns `record` accepts. A column is required only when the table refuses a row
 * without it (`notNull()` and no default).
 */
export type InferOutboxExtraInput<TSchema extends OutboxSchemaLike> = Flatten<
  Omit<TSchema['tasks']['$inferInsert'], keyof OutboxTaskColumns>
>

/**
 * What `release({ extraFilters })` accepts: one value or several for each application column. Null,
 * for a column that can be null, matches the tasks without a value.
 */
export type InferOutboxExtraFilters<TSchema extends OutboxSchemaLike> = {
  [K in keyof ExtraRow<TSchema>]?:
    | ExtraRow<TSchema>[K]
    | readonly NonNullable<ExtraRow<TSchema>[K]>[]
}

type AttemptColumn<TSchema extends OutboxSchemaLike> =
  keyof TSchema['taskAttempts']['$inferSelect'] & string

export interface DrizzleAdapterOptions<
  TDb extends DrizzleDatabaseLike,
  TSchema extends OutboxSchemaLike,
> {
  db: TDb
  /** What `createOutboxSchema` returned. */
  schema: TSchema
  /**
   * The application columns a merged record updates when it gives them a value. The others keep what
   * the live task has.
   */
  conflictMergeColumns?: readonly (keyof InferOutboxExtraInput<TSchema> & string)[]
  /** The column of `taskAttempts` that holds the operator. Defaults to `schema.actorColumn`. */
  actorColumn?: AttemptColumn<TSchema>
  /** A direct Postgres URL, kept on the adapter for the worker's `listenUrl`. */
  listenUrl?: string
}

/** A column of a Drizzle table, by the values it holds. */
interface DrizzleColumnLike {
  readonly _: { readonly data: unknown }
}

/**
 * Every `DrizzleDeliveryDefinition`, whatever its tables are. To check the status names against a
 * table, write the definition with `satisfies DrizzleDeliveryDefinition<typeof table>`.
 */
export interface DrizzleDeliveryDefinitionLike {
  /** The task kind that sends these deliveries. */
  taskKind: string
  table: Readonly<
    Record<
      | 'attemptCount'
      | 'claimExpiresAt'
      | 'claimToken'
      | 'claimedAt'
      | 'id'
      | 'lastError'
      | 'sentAt'
      | 'status'
      | 'updatedAt',
      DrizzleColumnLike
    >
  >
  /** Without `SKIPPED`, a delivery that reaches nobody ends as sent, or failed when it is refused. */
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- the names of a table nobody typed: `satisfies` checks them.
  statuses: Record<Exclude<keyof typeof DELIVERY_STATUSES, 'SKIPPED'>, unknown> & {
    SKIPPED?: unknown
  }
  recipients?: {
    table: Readonly<
      Record<
        'attemptCount' | 'deliveryId' | 'id' | 'lastError' | 'sentAt' | 'status' | 'updatedAt',
        DrizzleColumnLike
      >
    >
    // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- the names of a table nobody typed: `satisfies` checks them.
    statuses: Record<keyof typeof DELIVERY_RECIPIENT_STATUSES, unknown>
  }
  /** For the application: what its messages are filed under. The store does not read it. */
  subjectType?: string
}
