# Lucid

Use `adonis-outbox/lucid` with Lucid 22 or later on Postgres. You can also [pass a Knex client directly](#without-adonisjs) outside AdonisJS.

## The migration

Run `node ace configure adonis-outbox --driver=lucid` to generate the migration below if the installer hasn’t already created it.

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

Pass `this.schema` to run the statements in order with the rest of the migration. **Rolling back with `dropOutboxTables` deletes the tables and their contents**, including queued tasks and message history.

The migration creates five tables. You only need `outbox_inbox` for the [inbox](./inbox.md) and `outbox_switch` for [database switches](#keep-the-switches-in-the-database).

## Your own columns

Share a single options object between the migration and driver so both use the same column names. Add `as const` to preserve literal types.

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
import type { InferOutboxConfig } from 'adonis-outbox'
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

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

In this example, `accountId` maps to `account_id`. The migration inserts `sqlType` and `defaultSql` directly into SQL. Use trusted configuration values only.

| Option             | Default                                                                                | What it does                                                         |
| ------------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `schemaName`       | the `search_path` of the connection                                                    | The Postgres schema the tables live in. It must exist.               |
| `tableNames`       | `outbox_task`, `outbox_task_attempt`, `outbox_worker`, `outbox_inbox`, `outbox_switch` | Names the tables. Index names start with them.                       |
| `enumNames`        | `outbox_task_state`, `outbox_task_attempt_outcome`                                     | Names the enums.                                                     |
| `idDefaultSql`     | `gen_random_uuid()`                                                                    | Generates row IDs. Postgres 18 also supports `uuidv7()`.             |
| `columnNaming`     | `snake_case`                                                                           | `camelCase` keeps the property names as column names.                |
| `extraTaskColumns` | none                                                                                   | Adds task fields. Required fields need defaults for recurring tasks. |

### Driver options

- Set `connectionName` to use a named connection from `config/database.ts` instead of the primary connection.
- Use `conflictMergeColumns` to choose which custom fields can change when a request merges into an open task.
- Use `filterColumns` to add aliases for `outbox.release()` filters. Custom columns are already available under their own names.

Adding a field to `extraTaskColumns` won’t modify an existing table. Write an `ALTER TABLE` migration for that change.

## Keep the switches in the database

Use `switches.database()` to store [switch overrides](./getting-started.md#hold-tasks-with-switches) in the same database as your tasks.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { switches } from '#start/switches'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.lucid(),
  tasks,
  switches: switches.database(),
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

If you’ve already migrated the queue, add just the switch table in a new migration.

```ts
import { BaseSchema } from '@adonisjs/lucid/schema'
import { createOutboxSwitchTable, dropOutboxSwitchTable } from 'adonis-outbox/lucid'

export default class extends BaseSchema {
  async up() {
    await createOutboxSwitchTable(this.schema)
  }

  async down() {
    await dropOutboxSwitchTable(this.schema)
  }
}
```

Pass the same `outboxOptions` you used for `createOutboxTables` so the schema, table and column names match. Dropping the switch table leaves tasks intact.

Run this migration before deploying workers that depend on the table. Otherwise the default policy pauses affected tasks until the store becomes available.

A switch uses its default until an operator creates an override. Each write updates `enabled` (`null` after a reset), `until`, `reason`, `actor_id`, `updated_at` and `revision`. Use [the switch service or Ace](./getting-started.md#turn-one-off) to notify workers automatically. After direct SQL changes, call `outboxSwitches.refresh()`.

## Record in a transaction

Pass the `TransactionClientContract` from `db.transaction` to both the model and `recordIn`. If recording fails, Lucid rolls back the model change too.

```ts
// app/services/create_invoice.ts
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import outbox from 'adonis-outbox/service'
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

A handler’s `requeue(task, tx)` method receives the same transaction type.

## The SQL alone

Use `generateOutboxSql(options)` to inspect the statements or hand them to another migration tool.

```ts
import { generateOutboxSql } from 'adonis-outbox/lucid'
import { outboxOptions } from '#database/outbox_options'

const { down, up } = generateOutboxSql(outboxOptions)

console.log([...up, ...down].join(';\n'))
```

Use `generateOutboxSwitchSql(options)` for just the switch table.

## Without AdonisJS

Pass a Knex instance, the Lucid `db` service or a specific connection as `db` in `createLucidAdapter`. Include your schema options in the same object.

```ts
import { defineTasks, OutboxService, OutboxWorker, taskDone } from 'adonis-outbox/core'
import { createLucidAdapter, createOutboxTables } from 'adonis-outbox/lucid'
import knex from 'knex'
import { outboxOptions } from '#database/outbox_options'

const db = knex({ client: 'pg', connection: process.env.DATABASE_URL })

await createOutboxTables(db, outboxOptions)

const registry = defineTasks()({
  'cache.clear': { handler: async () => taskDone() },
})

const adapter = createLucidAdapter({ ...outboxOptions, db })

export const outbox = new OutboxService({ registry, adapter })
export const worker = new OutboxWorker({ registry, adapter })
```

To share switch state between your service and worker, give both the same `OutboxSwitches` instance backed by `createLucidSwitchStore({ ...outboxOptions, db })`.

## Deliveries

Use a [delivery definition](./delivery-runner.md) to track outgoing messages in application tables. Add `recipients` only if each recipient has a separate row.

```ts
import outbox from 'adonis-outbox/service'

export const invoiceEmails = outbox.createDeliveryRunner({
  name: 'invoice.send',
  definition: {
    deliveries: {
      table: 'invoice_emails',
      columns: { plannedAt: 'planned_at', skippedAt: 'skipped_at' },
    },
  },
})
```

Lucid defaults to `snake_case`. Set `columnNaming` to override it, or use `columns` to map individual fields. Explicitly list `planned_at` and `skipped_at` if your table includes them. Both tables accept `schemaName`. Use `statuses` for custom status names and `SKIPPED: null` if your delivery table has no skipped state.
