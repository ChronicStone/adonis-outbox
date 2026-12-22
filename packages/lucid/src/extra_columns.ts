import type { PropertyName } from './naming.js'

/** A column the application adds to the task table. */
export interface ExtraTaskColumn {
  /** `accountId` or `account_id`: the property is `accountId` and the column follows `columnNaming`. */
  name: string
  /**
   * The Postgres type, with anything `create table` accepts after it:
   * `uuid references account (id) on delete set null`. Written as is in the migration.
   */
  sqlType: string
  /** Defaults to true. A clock's own task sets no extra column, so it needs a default otherwise. */
  nullable?: boolean
  /** An SQL expression, written as is in the migration. */
  defaultSql?: string
}

type FirstWord<TType extends string> = TType extends `${infer TWord} ${string}` ? TWord : TType

type WithoutLength<TType extends string> = TType extends `${infer TWord}(${string}` ? TWord : TType

/** What the `pg` driver reads by default. `bigint` and `numeric` stay strings, to lose no digit. */
interface SqlTypeValues {
  bigint: string
  bool: boolean
  boolean: boolean
  char: string
  character: string
  citext: string
  date: Date
  decimal: string
  double: number
  float4: number
  float8: number
  int: number
  int2: number
  int4: number
  int8: string
  integer: number
  numeric: string
  real: number
  smallint: number
  text: string
  timestamp: Date
  timestamptz: Date
  uuid: string
  varchar: string
}

type ScalarValue<TWord extends string> = TWord extends keyof SqlTypeValues
  ? SqlTypeValues[TWord]
  : unknown

/** The JavaScript value of a Postgres type. `unknown` for a type this package does not know. */
export type SqlTypeValue<TType extends string> =
  Lowercase<TType> extends `${infer TItem}[]${string}`
    ? SqlTypeValue<TItem>[]
    : ScalarValue<WithoutLength<FirstWord<Lowercase<TType>>>>

type ColumnValue<TColumn extends ExtraTaskColumn> = TColumn extends { nullable: false }
  ? SqlTypeValue<TColumn['sqlType']>
  : SqlTypeValue<TColumn['sqlType']> | null

/** The extra columns as a task holds them. */
export type ExtraTaskRow<TColumns extends readonly ExtraTaskColumn[]> = {
  [C in TColumns[number] as PropertyName<C['name']>]: ColumnValue<C>
}

type RequiredColumn<TColumn extends ExtraTaskColumn> = TColumn extends { nullable: false }
  ? TColumn extends { defaultSql: string }
    ? never
    : TColumn
  : never

/** The extra columns as `record` takes them: only one with neither null nor default is required. */
export type ExtraTaskInput<TColumns extends readonly ExtraTaskColumn[]> = {
  [C in RequiredColumn<TColumns[number]> as PropertyName<C['name']>]: ColumnValue<C>
} & {
  [
    C in Exclude<TColumns[number], RequiredColumn<TColumns[number]>> as PropertyName<C['name']>
  ]?: ColumnValue<C>
}

/** One value or several. Null, for a column that can be null, matches the tasks without a value. */
type FilterValue<TValue> = TValue | readonly NonNullable<TValue>[]

/** The filters of `release`: one for each extra column, and one for each other name given to it. */
export type ExtraTaskFilters<TRow, TFilterColumns> = {
  [K in keyof TRow]?: FilterValue<TRow[K]>
} & {
  [K in keyof TFilterColumns]?: FilterValue<TRow[TFilterColumns[K] & keyof TRow]>
}

/** The row behind a hand-written input type: a column that may be left out may be null. */
export type RowOfInput<TInput> = {
  [K in keyof TInput]-?: undefined extends TInput[K]
    ? Exclude<TInput[K], undefined> | null
    : TInput[K]
}
