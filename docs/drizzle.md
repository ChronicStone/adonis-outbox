# Drizzle

`adonis-outbox/drizzle` works with any Postgres driver of `drizzle-orm >= 1.0.0-rc.5`.

## The schema

`createOutboxSchema()` builds the four tables and the two enums. Export each of them, because drizzle-kit only creates what a schema file exports.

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

export const { tasks, taskAttempts, taskWorkers, inbox, taskStateEnum, taskAttemptOutcomeEnum } =
  outboxSchema
```

Every option can be left out:

| Option                                       | Default                                                               | What it does                                       |
| -------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------- |
| `tableNames`                                 | `outbox_task`, `outbox_task_attempt`, `outbox_worker`, `outbox_inbox` | Names the tables. Index names start with them.     |
| `enumNames`                                  | `outbox_task_state`, `outbox_task_attempt_outcome`                    | Names the enums.                                   |
| `idDefault`                                  | `gen_random_uuid()`                                                   | Default of the ids. `uuidv7()` needs Postgres 18.  |
| `extraTaskColumns`, `extraTaskIndexes`       | none                                                                  | Your own task columns and indexes.                 |
| `extraAttemptColumns`, `extraAttemptIndexes` | none                                                                  | The same on attempts. The engine never fills them. |
| `extraWorkerColumns`                         | none                                                                  | The same on workers.                               |
| `actorColumnName`                            | `actorId`                                                             | Names the attempt column that holds the operator.  |

An extra column cannot take the name of an engine column. A column that is `notNull()` needs a default if any kind has a `clock`, because the worker records those tasks itself.

To give the operator column a foreign key, name it and declare it again among the extra columns:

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

`inbox` is only for [`OutboxInbox`](./inbox.md). Leave it out of the exports if you do not use it.

If you already have such tables, see [Use an existing task table](./existing-schema.md).

Three types read the extra columns of a schema: `InferOutboxExtraColumns<typeof outboxSchema>` as a handler sees them, for the third parameter of `defineTasks`, `InferOutboxExtraInput` as `record` takes them, and `InferOutboxTaskRow` for the whole row.

## The driver

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox/types'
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

declare module 'adonis-outbox/types' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

`db` also takes a function, for an instance the container builds: `db: (app) => app.container.make(...)`.

`conflictMergeColumns` lists the extra columns that a record merged into a live task may change, when it gives them a value. The others keep what the live task has.

## Use your columns

Extra columns are typed everywhere: `recordIn` accepts them, handlers read them on `task`, and `release` filters on them.

```ts
import outbox from 'adonis-outbox/services/main'
import { db } from '#services/db'

export const creditAdded = async (accountId: string, userId: string) =>
  db.transaction(async (tx) => {
    // Tasks that answered `taskWait` for this account run now.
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

A filter takes one value or a list. `release` needs at least one filter besides `kind`. An empty list matches nothing.

`tasks` and `taskAttempts` are ordinary Drizzle tables, so you can select from them and join them.

## Find work nobody recorded

Work can exist without its task: rows imported by hand, or written before the task kind existed. `withoutOpenTask` is a condition that is true when a kind and key has no queued, running or failed task, and none an operator ignored. Give it to a query, and the query to `recordMissing`:

```ts
import { withoutOpenTask } from 'adonis-outbox/drizzle'
import outbox from 'adonis-outbox/services/main'
import { and, eq, sql } from 'drizzle-orm'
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
          withoutOpenTask({ tasks, kind: 'invoice.send', key: sql`${invoices.id}::text` }),
        ),
      )
      .limit(limit)

    return missing.map(({ accountId, id }) => ({
      kind: 'invoice.send' as const,
      key: id,
      payload: { invoiceId: id },
      createdBy: 'reconcile',
      accountId,
    }))
  })
```

`recordMissing` asks for batches of 500 until one comes back short, and returns how many tasks it recorded. Run it from a kind with a `clock`.

`untaskedDelivery({ tasks, definition })` is the same condition for a delivery table: planned or processing deliveries whose task is missing. See [DeliveryRunner](./delivery-runner.md#find-deliveries-without-a-task).

## Without AdonisJS

`createDrizzleAdapter` is what the driver uses. Give it to the engine's own classes:

```ts
import { defineTasks, OutboxService, OutboxWorker, taskDone } from 'adonis-outbox/core'
import { createDrizzleAdapter } from 'adonis-outbox/drizzle'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'

const registry = defineTasks()({
  'cache.clear': { internal: true, handler: async () => taskDone() },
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

`generateDrizzleOutboxSql(schema)` returns the statements that create the tables, for tests or for another migration tool.
