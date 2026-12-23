import { is, SQL, sql } from 'drizzle-orm'
import {
  getTableConfig,
  PgDialect,
  PgEnumColumn,
  PgEnumObjectColumn,
  uniqueKeyName,
} from 'drizzle-orm/pg-core'
import type { AnyPgColumn, Index, IndexedColumn, PgTable } from 'drizzle-orm/pg-core'
import type { OutboxSchema } from './schema.js'

const dialect = new PgDialect()

/** Writes the values into the statement and leaves the table out of column names, as DDL needs. */
const inline = (query: SQL) => dialect.sqlToQuery(query.inlineParams(), 'indexes').sql

const nameOf = (name: string) => dialect.escapeName(name)

const namesOf = (columns: readonly { name: string }[]) =>
  columns.map((column) => nameOf(column.name)).join(', ')

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`

/** The text Postgres reads as an array: `{"a","b"}`. */
const arrayText = (values: readonly any[]): string => {
  const items = values.map((value) => {
    if (Array.isArray(value)) {
      return arrayText(value)
    }

    return value === null ? 'null' : `"${String(value).replaceAll(/["\\]/gu, String.raw`\$&`)}"`
  })

  return `{${items.join(',')}}`
}

const typeOf = (column: AnyPgColumn) => {
  // Drizzle leaves the name of an enum unquoted.
  const type =
    is(column, PgEnumColumn) || is(column, PgEnumObjectColumn)
      ? nameOf(column.enum.enumName)
      : column.getSQLType()

  return `${type}${'[]'.repeat(column.dimensions)}`
}

const defaultOf = (column: AnyPgColumn) => {
  if (is(column.default, SQL)) {
    return inline(column.default)
  }

  if (column.dimensions === 0 && /^jsonb?$/u.test(column.getSQLType())) {
    return literal(JSON.stringify(column.default))
  }

  const value: any = column.mapToDriverValue(column.default)

  return literal(Array.isArray(value) ? arrayText(value) : String(value))
}

const isLazy = <T>(value: T | (() => T)): value is () => T => typeof value === 'function'

const generatedOf = ({ generated, generatedIdentity }: AnyPgColumn) => {
  if (generatedIdentity) {
    return [
      `generated ${generatedIdentity.type === 'always' ? 'always' : 'by default'} as identity`,
    ]
  }

  if (!generated) {
    return []
  }

  const expression = isLazy(generated.as) ? generated.as() : generated.as

  return [`generated always as (${inline(sql`${expression}`)}) stored`]
}

const uniqueOf = (column: AnyPgColumn, table: PgTable) => {
  if (!column.isUnique) {
    return []
  }

  const name = column.uniqueName ?? uniqueKeyName(table, [column.name])
  const nulls = column.uniqueType === 'not distinct' ? ' nulls not distinct' : ''

  return [`constraint ${nameOf(name)} unique${nulls}`]
}

const columnDefinition = (column: AnyPgColumn, table: PgTable) =>
  [
    nameOf(column.name),
    typeOf(column),
    ...(column.default === undefined ? [] : [`default ${defaultOf(column)}`]),
    ...generatedOf(column),
    ...(column.notNull ? ['not null'] : []),
    ...(column.primary ? ['primary key'] : []),
    ...uniqueOf(column, table),
  ].join(' ')

const indexedColumn = (column: Partial<IndexedColumn | SQL>, method: string) => {
  if (is(column, SQL)) {
    return inline(column)
  }

  // SAFETY: a column that is no expression is an `IndexedColumn`: drizzle builds nothing else.
  const { indexConfig, name } = column as IndexedColumn
  const { nulls, opClass, order } = indexConfig
  const ordering = [...(order ? [order] : []), ...(nulls ? [`nulls ${nulls}`] : [])]

  return [
    nameOf(name ?? ''),
    ...(opClass ? [opClass] : []),
    // Drizzle gives every column an order, and Postgres refuses one on any other kind of index.
    ...(method === 'btree' ? ordering : []),
  ].join(' ')
}

const indexStatement = ({ config }: Index, table: PgTable) => {
  if (!config.name) {
    throw new Error('Every outbox index needs a name.')
  }

  const method = config.method ?? 'btree'
  const columns = config.columns.map((column) => indexedColumn(column, method))
  const parameters = Object.entries(config.with ?? {}).map(([name, value]) => `${name}=${value}`)

  return [
    config.unique ? 'create unique index' : 'create index',
    nameOf(config.name),
    `on ${inline(sql`${table}`)}`,
    `using ${method} (${columns.join(', ')})`,
    ...(parameters.length > 0 ? [`with (${parameters.join(', ')})`] : []),
    ...(config.where ? [`where ${inline(config.where)}`] : []),
  ].join(' ')
}

const tableStatements = (table: PgTable) => {
  const config = getTableConfig(table)
  const name = inline(sql`${table}`)

  const definitions = [
    ...config.columns.map((column) => columnDefinition(column, table)),
    ...config.primaryKeys.map(({ columns }) => `primary key (${namesOf(columns)})`),
    ...config.checks.map(
      (check) => `constraint ${nameOf(check.name)} check (${inline(check.value)})`,
    ),
    ...config.uniqueConstraints.map(
      (constraint) =>
        `constraint ${nameOf(constraint.getName() ?? '')} unique${
          constraint.nullsNotDistinct ? ' nulls not distinct' : ''
        } (${namesOf(constraint.columns)})`,
    ),
  ]

  const foreignKeys = config.foreignKeys.map((foreignKey) => {
    const { columns, foreignColumns, foreignTable } = foreignKey.reference()

    return [
      `alter table ${name} add constraint ${nameOf(foreignKey.getName())}`,
      `foreign key (${namesOf(columns)})`,
      `references ${inline(sql`${foreignTable}`)} (${namesOf(foreignColumns)})`,
      `on delete ${foreignKey.onDelete ?? 'no action'}`,
      `on update ${foreignKey.onUpdate ?? 'no action'}`,
    ].join(' ')
  })

  return {
    create: `create table ${name} (\n  ${definitions.join(',\n  ')}\n)`,
    foreignKeys,
    indexes: config.indexes.map((index) => indexStatement(index, table)),
  }
}

/**
 * The statements that create the enums, tables, foreign keys and indexes of a schema, for a test
 * database or a hand-written migration. drizzle-kit writes the same from the tables themselves.
 *
 * What the application's own columns need (the tables they reference, their enum types) must exist
 * already.
 */
export const generateDrizzleOutboxSql = (schema: OutboxSchema): string => {
  const tables = [
    schema.tasks,
    schema.taskAttempts,
    schema.taskWorkers,
    ...(schema.inbox ? [schema.inbox] : []),
    ...(schema.switches ? [schema.switches] : []),
  ].map((table) => tableStatements(table))

  const enums = [schema.taskStateEnum, schema.taskAttemptOutcomeEnum].map(
    ({ enumName, enumValues }) =>
      `create type ${nameOf(enumName)} as enum (${enumValues.map(literal).join(', ')})`,
  )

  const statements = [
    ...enums,
    ...tables.map((table) => table.create),
    ...tables.flatMap((table) => table.foreignKeys),
    ...tables.flatMap((table) => table.indexes),
  ]

  return `${statements.join(';\n')};\n`
}
