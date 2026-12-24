# Drizzle

Use `adonis-outbox/drizzle` with a Postgres driver for `drizzle-orm >= 1.0.0-rc.5`. If you ran the [installer](https://adonis-outbox.chronicstone.dev/getting-started/installation), start with the generated `database/outbox_schema.ts`.

## The schema

`createOutboxSchema()` defines five tables and two enums. Export each object you want Drizzle Kit to include in migrations.

```ts
// database/outbox_schema.ts
import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { sql } from 'drizzle-orm'
import { index, text, uuid } from 'drizzle-orm/pg-core'
import { accounts, users } from '#database/schema'

export const outboxSchema = createOutboxSchema({
  tableNames: {
    tasks: 'task',
    attempts: 'task_attempt',
    workers: 'task_worker',
    inbox: 'message_inbox',
    switches: 'task_switch',
  },
  enumNames: { state: 'task_state', outcome: 'task_attempt_outcome' },
  idDefault: sql`uuidv7()`,
  extraTaskColumns: {
    accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }),
    notifyUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
  extraTaskIndexes: (table) => [
    index('task_account_created_idx').on(table.accountId, table.createdAt),
  ],
})

export const {
  tasks,
  taskAttempts,
  taskWorkers,
  inbox,
  switches,
  taskStateEnum,
  taskAttemptOutcomeEnum,
} = outboxSchema
```

The following options customize the generated schema. Omit any you don’t need.

| Option                                       | Default                                                                                | What it does                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `tableNames`                                 | `outbox_task`, `outbox_task_attempt`, `outbox_worker`, `outbox_inbox`, `outbox_switch` | Names the tables. Index names start with them.                      |
| `enumNames`                                  | `outbox_task_state`, `outbox_task_attempt_outcome`                                     | Names the enums.                                                    |
| `idDefault`                                  | `gen_random_uuid()`                                                                    | Generates row IDs. Postgres 18 also supports `uuidv7()`.            |
| `extraTaskColumns`, `extraTaskIndexes`       | none                                                                                   | Your own task columns and indexes.                                  |
| `extraAttemptColumns`, `extraAttemptIndexes` | none                                                                                   | Adds columns and indexes to attempts. Your app supplies the values. |
| `extraWorkerColumns`                         | none                                                                                   | Adds fields to worker presence rows.                                |
| `actorColumnName`                            | `actorId`                                                                              | Names the attempt column that holds the operator.                   |

Choose names that don’t collide with built-in columns. If you use [clocks](https://adonis-outbox.chronicstone.dev/reliability/clocks), give every required custom task column a default because workers create standing tasks without application data.

To link each operator action to a user, configure the actor column name and declare its foreign key in `extraAttemptColumns`.

```ts
import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { text } from 'drizzle-orm/pg-core'
import { users } from '#database/schema'

export const auditedSchema = createOutboxSchema({
  actorColumnName: 'actorUserId',
  extraAttemptColumns: {
    actorUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
})
```

Export `inbox` when you need the [transactional inbox](./inbox.md) and `switches` for database-backed switches. You can omit either export from a new schema and add it later with a migration.

If you have an existing queue, [map your current tables](./existing-schema.md) before generating a migration.

Use `InferOutboxExtraColumns<typeof outboxSchema>` as the [third type argument](https://adonis-outbox.chronicstone.dev/core/tasks#type-parameters) to `defineTasks` so handlers can read your custom columns. `InferOutboxExtraInput` describes the fields you can supply when recording, and `InferOutboxTaskRow` describes the full database row.

## The driver

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import env from '#start/env'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({
    db,
    schema: outboxSchema,
    listenUrl: env.get('DATABASE_URL'),
    conflictMergeColumns: ['notifyUserId'],
  }),
  tasks,
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

If the container builds your Drizzle client, supply a factory such as `db: (app) => app.container.make(...)`.

When a request [merges into an open task](https://adonis-outbox.chronicstone.dev/core/recording#deduplication-and-merging), only custom columns listed in `conflictMergeColumns` can receive new values. The rest keep their original values.

## Keep the switches in the database

Choose `switches.database()` to store [switch overrides](./getting-started.md#hold-tasks-with-switches) in `outbox_switch`. A switch uses its declared default until an operator changes it.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import { switches } from '#start/switches'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema }),
  tasks,
  switches: switches.database(),
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

For an existing installation, export `switches` from `database/outbox_schema.ts` and migrate before starting workers that read the table.

| Column              | Meaning                                                                   |
| ------------------- | ------------------------------------------------------------------------- |
| `key`               | Name from `defineSwitches`. A switch with no override needs no row.       |
| `enabled`           | Operator override. A reset stores `null` to restore the declared default. |
| `until`             | Override expiry, or `null` for an indefinite override.                    |
| `reason`, `actorId` | Explanation and operator ID for the last change.                          |
| `updatedAt`         | Timestamp of that change.                                                 |
| `revision`          | Changes on each write. Supply `ifRevision` to detect a concurrent edit.   |

Change settings through [`outboxSwitches` or Ace](./getting-started.md#turn-one-off) so listening workers receive a notification. After a direct SQL update, call `refresh()` or wait for the worker cache to expire.

## Use your columns

Once you add `accountId` to your schema, TypeScript checks it when you record a task, read it inside a handler or filter tasks with `release`.

```ts
import outbox from 'adonis-outbox/service'
import { db } from '#services/db'

export const creditAdded = async (accountId: string, userId: string) =>
  db.transaction(async (tx) => {
    // Make waiting tasks for this account due now.
    await outbox.release({ kind: 'invoice.send', extraFilters: { accountId } }, { tx })

    await outbox.recordIn(tx, {
      kind: 'account.sync',
      key: accountId,
      createdBy: `user:${userId}`,
      accountId,
      notifyUserId: userId,
    })
  })
```

Pass one value or a list per filter. `release` needs at least one filter in addition to `kind`. An empty list matches nothing.

You can also join `tasks` and `taskAttempts` to application tables in a regular Drizzle query.

## Find missing tasks

After an import, some invoices may need an email but have no send task. Combine the invoice status with `withoutOpenTask` to exclude matching tasks that are queued, running, failed or explicitly ignored. Pass that query to `recordMissing`.

```ts
import { withoutOpenTask } from 'adonis-outbox/drizzle'
import outbox from 'adonis-outbox/service'
import { and, eq } from 'drizzle-orm'
import { tasks } from '#database/outbox_schema'
import { invoices } from '#database/schema'
import { db } from '#services/db'

export const recordMissingInvoices = async () =>
  outbox.recordMissing(async (limit) => {
    const missing = await db
      .select({ id: invoices.id, accountId: invoices.accountId })
      .from(invoices)
      .where(
        and(
          eq(invoices.status, 'sending'),
          withoutOpenTask({ tasks, kind: 'invoice.send', key: invoices.id }),
        ),
      )
      .limit(limit)

    return missing.map(({ accountId, id }) => ({
      kind: 'invoice.send' as const,
      key: id,
      payload: { invoiceId: id },
      accountId,
    }))
  })
```

`recordMissing` requests batches of 500 by default until the query returns a smaller batch. It returns the number of tasks recorded. Schedule a [recurring check](https://adonis-outbox.chronicstone.dev/reliability/clocks) for regular imports.

For a delivery table, use `untaskedDelivery({ tasks, definition })` to find planned or processing deliveries with missing tasks. See [DeliveryRunner](https://adonis-outbox.chronicstone.dev/reliability/delivery-runner#find-deliveries-without-a-task).

## Without AdonisJS

To use the outbox in a standalone Node.js process, pass the adapter returned by `createDrizzleAdapter` directly to the core classes.

```ts
import { defineTasks, OutboxService, OutboxWorker, taskDone } from 'adonis-outbox/core'
import { createDrizzleAdapter } from 'adonis-outbox/drizzle'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'

const registry = defineTasks()({
  'cache.clear': { handler: async () => taskDone() },
})

const adapter = createDrizzleAdapter({ db, schema: outboxSchema })

export const outbox = new OutboxService({ registry, adapter })
export const worker = new OutboxWorker({
  registry,
  adapter,
  listenUrl: process.env.DATABASE_URL,
})

worker.start()
process.once('SIGTERM', async () => {
  await worker.stop() // waits for the running handlers
  process.exit()
})
```

For database switches, share one `OutboxSwitches` instance between the service and worker. Use `createDrizzleSwitchStore` with the same database and schema.

```ts
import {
  DEFAULT_OUTBOX_OPTIONS,
  defineSwitches,
  defineTasks,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
} from 'adonis-outbox/core'
import { createDrizzleAdapter, createDrizzleSwitchStore } from 'adonis-outbox/drizzle'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'

const catalog = defineSwitches({ mailer: { description: 'All outgoing email' } })

const registry = defineTasks(catalog)({
  'mail.send': { switch: 'mailer', handler: async () => taskDone() },
  'cache.clear': { switch: false, handler: async () => taskDone() },
})

const adapter = createDrizzleAdapter({ db, schema: outboxSchema })

export const switches = new OutboxSwitches({
  ...catalog,
  registry,
  store: createDrizzleSwitchStore({ db, schema: outboxSchema }),
  // Notify listening workers about changes.
  notify: () =>
    adapter.notify(DEFAULT_OUTBOX_OPTIONS.notifyChannel, undefined, SWITCHES_NOTIFY_PAYLOAD),
})

export const outbox = new OutboxService({ registry, adapter, switches })
export const worker = new OutboxWorker({ registry, adapter, switches })
```

For tests or other migration tools, `generateDrizzleOutboxSql(schema)` returns the SQL statements without executing them.
