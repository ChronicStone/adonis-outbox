import { OutboxError } from '@adonis-outbox/core'

/** Postgres cuts a longer name without an error, so two long names could silently become one. */
const MAX_IDENTIFIER_BYTES = 63

/** A value sent beside the statement, never inside it. An array is sent as a Postgres array. */
export type SqlBinding =
  | boolean
  | number
  | string
  | Date
  | null
  | readonly (boolean | number | string | Date | null)[]

/** Quotes a table, schema, type, index or column name. */
export const quoteIdentifier = (name: string): string => {
  const bytes = Buffer.byteLength(name)

  if (bytes === 0 || bytes > MAX_IDENTIFIER_BYTES || name.includes('\0')) {
    throw new OutboxError(
      `${JSON.stringify(name)} is not a Postgres name: it needs 1 to ${MAX_IDENTIFIER_BYTES} bytes and no null byte.`,
      { code: 'E_OUTBOX_IDENTIFIER' },
    )
  }

  return `"${name.replaceAll('"', '""')}"`
}

export const quoteLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`

/** Quotes a name inside its Postgres schema, or alone so that the `search_path` applies. */
export const quoteQualified = (schemaName: string | undefined, name: string): string =>
  schemaName === undefined
    ? quoteIdentifier(name)
    : `${quoteIdentifier(schemaName)}.${quoteIdentifier(name)}`

/** Knex reads every `?` as a binding, even one inside a quoted name. */
export const escapeForKnex = (statement: string): string =>
  statement.replaceAll('?', String.raw`\?`)

/** A piece of a statement with the values it binds, in order. Built with `sql`. */
export class SqlFragment {
  readonly text: string
  readonly bindings: readonly SqlBinding[]

  constructor(text: string, bindings: readonly SqlBinding[]) {
    this.text = text
    this.bindings = bindings
  }
}

/** Trusted SQL: a quoted name, or a keyword. */
export const rawSql = (text: string): SqlFragment => new SqlFragment(escapeForKnex(text), [])

/** Writes a statement for `knex.raw`. A fragment is inserted as is; any other value is bound. */
export const sql = (
  strings: TemplateStringsArray,
  ...values: readonly (SqlBinding | SqlFragment)[]
): SqlFragment => {
  const bindings: SqlBinding[] = []
  let text = strings[0] ?? ''

  for (const [index, value] of values.entries()) {
    if (value instanceof SqlFragment) {
      text += value.text
      bindings.push(...value.bindings)
    } else {
      text += '?'
      bindings.push(value)
    }

    text += strings[index + 1] ?? ''
  }

  return new SqlFragment(text, bindings)
}

export const joinSql = (fragments: readonly SqlFragment[], separator: string): SqlFragment =>
  new SqlFragment(
    fragments.map((fragment) => fragment.text).join(separator),
    fragments.flatMap((fragment) => fragment.bindings),
  )
