import type { SqlFragment } from './sql.js'

/** The answer of the `pg` driver, as Knex hands it over. */
export interface QueryResult<TRow> {
  rows: TRow[]
  rowCount: number | null
}

/** Opens transactions typed `TTx`. Every Knex and Lucid client does. */
export interface TransactionSource<TTx> {
  transaction: <T>(run: (tx: TTx) => Promise<T>) => Promise<T>
}

/** The part of a `Knex` instance or a `Knex.Transaction` this package uses. */
export interface KnexLike extends TransactionSource<any> {
  raw: (statement: string, bindings: any) => PromiseLike<any>
  /** True on a `Knex.Transaction`, nested ones included. */
  isTransaction?: boolean
}

/** The part of a Lucid `QueryClientContract`: what `db.connection()` returns. */
export interface LucidQueryClientLike extends TransactionSource<any> {
  getWriteClient: () => KnexLike
}

/** The part of a Lucid `TransactionClientContract`: what `db.transaction()` gives. */
export interface LucidTransactionLike extends TransactionSource<any> {
  knexClient: KnexLike
}

/** The part of the Lucid `Database` service. */
export interface LucidDatabaseLike extends TransactionSource<any> {
  connection: () => LucidQueryClientLike | LucidTransactionLike
}

/** Anything a statement can run on, from Knex or from Lucid. */
export type LucidClient = KnexLike | LucidDatabaseLike | LucidQueryClientLike | LucidTransactionLike

/**
 * The transaction handle a client gives: a `Knex.Transaction` for Knex, a
 * `TransactionClientContract` for Lucid. Lucid declares the overload without a callback last, Knex
 * the one with it, and TypeScript only infers from the last.
 */
export type TransactionOf<TClient> = TClient extends {
  transaction: (options?: any) => Promise<infer TReturned>
}
  ? unknown extends TReturned
    ? TransactionOfCallback<TClient>
    : TReturned
  : TransactionOfCallback<TClient>

type TransactionOfCallback<TClient> = TClient extends {
  transaction: (run: (tx: infer TTx) => any) => any
}
  ? TTx
  : never

const isTransaction = (client: LucidClient): client is LucidTransactionLike =>
  'knexClient' in client

const isQueryClient = (client: LucidClient): client is LucidQueryClientLike =>
  'getWriteClient' in client

/** A Knex instance is a function, and a Lucid client never is. */
const isDatabase = (client: LucidClient): client is LucidDatabaseLike =>
  typeof client !== 'function' && 'connection' in client

/**
 * Whether the client is a transaction of Knex or Lucid. Both mark theirs with `isTransaction`. It
 * never asks a Lucid database for its connection, which would open one.
 */
export const isTransactionClient = (client: LucidClient): boolean =>
  ('isTransaction' in client && client.isTransaction === true) ||
  (isTransaction(client) && client.knexClient.isTransaction === true)

/** The Knex client that writes behind any client. Read each time, because Lucid connects lazily. */
export const knexOf = (client: LucidClient): KnexLike => {
  if (isTransaction(client)) {
    return client.knexClient
  }

  if (isQueryClient(client)) {
    return client.getWriteClient()
  }

  return isDatabase(client) ? knexOf(client.connection()) : client
}

export const runSql = async <TRow>(
  client: LucidClient,
  statement: SqlFragment,
): Promise<QueryResult<TRow>> =>
  // Knex hands over the driver's answer untouched, and the statement names the columns of `TRow`.
  await knexOf(client).raw(statement.text, statement.bindings)

/** Applications often replace the date parser of `pg`, which is global to the process. */
export const toDate = (value: Date | null): Date | null => (value === null ? null : new Date(value))
