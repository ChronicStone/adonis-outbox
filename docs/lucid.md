# Lucid

`adonis-outbox/lucid` works with `@adonisjs/lucid >= 22` on Postgres, and with a plain Knex instance.

## The migration

`node ace configure adonis-outbox --driver=lucid` writes it:

```ts
import { BaseSchema } from '@adonisjs/lucid/schema'
import { createOutboxTables, dropOutboxTables } from 'adonis-outbox/lucid'

export default class extends BaseSchema {
  async up() {
    await createOutboxTables(this.schema)
  }

  async down() {
    await dropOutboxTables(this.schema)
  }
}
```

With `this.schema`, the statements are queued with the rest of the migration and run in order. `dropOutboxTables` drops every task with the tables.

The fourth table, `outbox_inbox`, is only for [`OutboxInbox`](./inbox.md). An app whose migration ran before it existed works without it, until it [adds it](./inbox.md#add-it-to-an-app-that-already-has-the-outbox).

## Your own columns

The migration and the driver must agree on the names, so write the options once. `as const` keeps the types of the columns.

```ts
// database/outbox_options.ts
export const outboxOptions = {
  extraTaskColumns: [
    { name: 'account_id', sqlType: 'uuid references accounts (id) on delete set null' },
    { name: 'priority', sqlType: 'integer', nullable: false, defaultSql: '0' },
  ],
} as const
```

```ts
import { BaseSchema } from '@adonisjs/lucid/schema'
import { createOutboxTables, dropOutboxTables } from 'adonis-outbox/lucid'
import { outboxOptions } from '#database/outbox_options'

export default class extends BaseSchema {
  async up() {
    await createOutboxTables(this.schema, outboxOptions)
  }

  async down() {
    await dropOutboxTables(this.schema, outboxOptions)
  }
}
```

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox/types'
import { outboxOptions } from '#database/outbox_options'
import env from '#start/env'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.lucid({
    schema: outboxOptions,
    listenUrl: env.get('DATABASE_URL'),
    conflictMergeColumns: ['priority'],
    filterColumns: { accountIds: 'accountId' },
  }),
  tasks,
})

export default outboxConfig

declare module 'adonis-outbox/types' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

A column is `account_id` in the database and `accountId` in your code. `sqlType` and `defaultSql` are written in the migration as they are, so never build them from user input.

| Option             | Default                                                               | What it does                                                                               |
| ------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `schemaName`       | the `search_path` of the connection                                   | The Postgres schema the tables live in. It must exist.                                     |
| `tableNames`       | `outbox_task`, `outbox_task_attempt`, `outbox_worker`, `outbox_inbox` | Names the tables. Index names start with them.                                             |
| `enumNames`        | `outbox_task_state`, `outbox_task_attempt_outcome`                    | Names the enums.                                                                           |
| `idDefaultSql`     | `gen_random_uuid()`                                                   | Default of the ids. `uuidv7()` needs Postgres 18.                                          |
| `columnNaming`     | `snake_case`                                                          | `camelCase` keeps the property names as column names.                                      |
| `extraTaskColumns` | none                                                                  | Your own task columns. One that is not nullable needs a default if any kind has a `clock`. |

The driver also takes:

- `connectionName`: a connection of `config/database.ts`, when it is not the primary one.
- `conflictMergeColumns`: the extra columns that a record merged into a live task may change, when it gives them a value.
- `filterColumns`: more names for the filters of `outbox.release()`. Each extra column is already a filter under its own name.

`createOutboxTables` leaves an existing table as it is. A column added to `extraTaskColumns` later needs its own `alter table` migration.

## Record in a transaction

`db.transaction` gives a `TransactionClientContract`. Pass it to your models and to `recordIn`:

```ts
// app/services/create_invoice.ts
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import outbox from 'adonis-outbox/services/main'
import Invoice from '#models/invoice'

const recordSend = async (trx: TransactionClientContract, invoice: Invoice, userId: string) =>
  outbox.recordIn(trx, {
    kind: 'invoice.send',
    key: invoice.id,
    payload: { invoiceId: invoice.id },
    createdBy: `user:${userId}`,
    accountId: invoice.accountId,
  })

export const createInvoice = async (accountId: string, userId: string) =>
  db.transaction(async (trx) => {
    const invoice = await Invoice.create({ accountId }, { client: trx })

    await recordSend(trx, invoice, userId)

    return invoice
  })
```

The `requeue(task, tx)` of a handler receives a `TransactionClientContract` too.

## The SQL alone

`generateOutboxSql(options)` returns the statements without running them, for a migration tool of your own:

```ts
import { generateOutboxSql } from 'adonis-outbox/lucid'
import { outboxOptions } from '#database/outbox_options'

const { down, up } = generateOutboxSql(outboxOptions)

console.log([...up, ...down].join(';\n'))
```

## Without AdonisJS

`createLucidAdapter` takes one options object. `db` is a Knex instance, the Lucid `db` service, or one of its connections. The schema options go beside it.

```ts
import { defineTasks, OutboxService, OutboxWorker, taskDone } from 'adonis-outbox/core'
import { createLucidAdapter, createOutboxTables } from 'adonis-outbox/lucid'
import knex from 'knex'
import { outboxOptions } from '#database/outbox_options'

const db = knex({ client: 'pg', connection: process.env.DATABASE_URL })

await createOutboxTables(db, outboxOptions)

const registry = defineTasks()({
  'cache.clear': { internal: true, handler: async () => taskDone() },
})

const adapter = createLucidAdapter({ ...outboxOptions, db })

export const outbox = new OutboxService({ registry, adapter })
export const worker = new OutboxWorker({ registry, adapter })
```

## Deliveries

`createLucidDeliveryStore({ db, deliveries, recipients })` keeps the state of a [DeliveryRunner](./delivery-runner.md) in your own tables:

```ts
import { DeliveryRunner } from 'adonis-outbox'
import { createLucidDeliveryStore } from 'adonis-outbox/lucid'
import db from '@adonisjs/lucid/services/db'

export const invoiceEmails = new DeliveryRunner({
  name: 'invoice.send',
  store: createLucidDeliveryStore({
    db,
    deliveries: {
      table: 'invoice_emails',
      columns: { plannedAt: 'planned_at', skippedAt: 'skipped_at' },
    },
  }),
})
```

Column names follow `columnNaming`, `snake_case` by default. `columns` names the ones that do not. `planned_at` and `skipped_at` are optional, so the store only uses them when they are named. `statuses` maps the ones your table calls something else, and `SKIPPED: null` says it has no such status.
