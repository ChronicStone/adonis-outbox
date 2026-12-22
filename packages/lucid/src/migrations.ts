import type { KnexLike, LucidClient } from './client.js'
import { runSql } from './client.js'
import { generateOutboxSql } from './schema.js'
import type { LucidOutboxSchemaOptions } from './schema.js'
import { escapeForKnex, rawSql } from './sql.js'

/** The part of a `Knex.SchemaBuilder`: what `this.schema` is in a Lucid migration. */
export interface SchemaBuilderLike {
  createTable: (...args: any[]) => any
  raw: (statement: string) => any
}

/** Where a migration runs: a Knex or Lucid client, or the `this.schema` of a Lucid migration. */
export type MigrationTarget = LucidClient | SchemaBuilderLike

const isSchemaBuilder = (target: MigrationTarget): target is SchemaBuilderLike =>
  'createTable' in target

const migrate = async (target: MigrationTarget, statements: readonly string[]) => {
  if (isSchemaBuilder(target)) {
    // Queued, not run: Lucid runs `this.schema` itself once `up` returns, after what was queued
    // before, or only prints it for a dry run.
    for (const statement of statements) {
      target.raw(escapeForKnex(statement))
    }

    return
  }

  await target.transaction(async (tx: KnexLike) => {
    for (const statement of statements) {
      await runSql(tx, rawSql(statement))
    }
  })
}

/**
 * Creates the two enums, the four tables and their indexes, all or none. Running it again only adds
 * what is missing, such as the inbox of an application that had the first three tables.
 *
 * In a Lucid migration, pass `this.schema` or `this.db`. With `this.schema`, the statements run
 * with the rest of the migration, in order. A `knex.schema` builder is only filled too: await it
 * yourself, or pass the Knex instance.
 */
export const createOutboxTables = async (
  target: MigrationTarget,
  options: LucidOutboxSchemaOptions = {},
): Promise<void> => {
  await migrate(target, generateOutboxSql(options).up)
}

/** Drops what `createOutboxTables` created, with every task and every processed message in it. */
export const dropOutboxTables = async (
  target: MigrationTarget,
  options: LucidOutboxSchemaOptions = {},
): Promise<void> => {
  await migrate(target, generateOutboxSql(options).down)
}
