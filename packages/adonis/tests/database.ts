import { randomUUID } from 'node:crypto'
import type { Knex } from 'knex'
import { Pool } from 'pg'
import { onTestFinished } from 'vite-plus/test'

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://outbox:outbox@localhost:5452/outbox_test'

/** A Postgres schema of its own, dropped with the test. */
export const createPool = async () => {
  const name = `adonis_test_${randomUUID().replaceAll('-', '')}`
  const pool = new Pool({ connectionString: DATABASE_URL, options: `-c search_path=${name}` })

  await pool.query(`create schema ${name}`)
  onTestFinished(async () => {
    await pool.query(`drop schema ${name} cascade`)
    await pool.end()
  })

  return { name, pool }
}

/** Answers like the `Database` service of `@adonisjs/lucid`, over one Knex client. */
export class FakeLucid {
  readonly connections: (string | undefined)[] = []

  constructor(private readonly client: Knex) {}

  connection(name?: string) {
    this.connections.push(name)

    const { client } = this

    return {
      getWriteClient: () => client,
      transaction: async <T>(run: (tx: { knexClient: Knex.Transaction }) => Promise<T>) =>
        client.transaction(async (trx) => run(Object.assign(trx, { knexClient: trx }))),
    }
  }
}
