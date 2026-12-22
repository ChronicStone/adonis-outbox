import { generateDrizzleOutboxSql } from 'adonis-outbox/drizzle'
import type { InferDrizzleTransaction } from 'adonis-outbox/drizzle'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { outboxSchema } from './schema.js'

export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://outbox:outbox@localhost:5452/outbox_test'

/** Everything the example creates lives in this Postgres schema. */
export const DEMO_SCHEMA = 'playground_basic'

export type Database = NodePgDatabase

export type Transaction = InferDrizzleTransaction<Database>

const ORDERS_SQL = `
  create table orders (
    "id" uuid primary key default gen_random_uuid(),
    "orgId" text not null,
    "email" text not null,
    "totalCents" integer not null,
    "status" text not null default 'PENDING',
    "createdAt" timestamptz not null default now()
  )
`

/** Connects, and starts from an empty schema even when an earlier run was interrupted. */
export const openDatabase = async () => {
  const pool = new Pool({
    connectionString: DATABASE_URL,
    // Table names are not qualified: every connection of the pool finds them in the demo schema only.
    options: `-c search_path=${DEMO_SCHEMA}`,
  })

  const close = async () => {
    try {
      await pool.query(`drop schema if exists ${DEMO_SCHEMA} cascade`)
    } finally {
      await pool.end()
    }
  }

  try {
    await pool.query(`drop schema if exists ${DEMO_SCHEMA} cascade`)
    await pool.query(`create schema ${DEMO_SCHEMA}`)
    await pool.query(ORDERS_SQL)
    // An application lets drizzle-kit write this migration from the exported tables.
    await pool.query(generateDrizzleOutboxSql(outboxSchema))
  } catch (error) {
    await pool.end()

    throw error
  }

  return { db: drizzle({ client: pool }), pool, close }
}
