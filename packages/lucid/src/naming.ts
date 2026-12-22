/**
 * How a property is written in the database: `runAt` is `run_at` in `snake_case`, the Lucid habit,
 * and stays `runAt` in `camelCase`.
 */
export type ColumnNaming = 'camelCase' | 'snake_case'

export const columnName = (property: string, naming: ColumnNaming = 'snake_case'): string =>
  naming === 'snake_case'
    ? property
        .replaceAll(/(?<before>[\da-z])(?<capital>[A-Z])/gu, '$<before>_$<capital>')
        .toLowerCase()
    : property

export type PropertyName<TName extends string> = TName extends `${infer THead}_${infer TTail}`
  ? `${THead}${Capitalize<PropertyName<TTail>>}`
  : TName

/** The property a column is read as: `account_id` and `accountId` are both `accountId`. */
export const propertyName = (column: string): string =>
  column.replaceAll(/_(?<next>[^_]?)/gu, (_match, next: string) => next.toUpperCase())
