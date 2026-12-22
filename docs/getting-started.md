# Getting started

This guide takes an AdonisJS 7 app from nothing to a task recorded in a transaction and run by a worker. It needs Node.js 24 and a Postgres database reached through Drizzle or Lucid.

## 1. Install

```sh
node ace add adonis-outbox
```

It installs the package and asks which database library you use. `--driver=drizzle` or `--driver=lucid` answers in advance. With the package already installed, run `node ace configure adonis-outbox` instead.

It registers the provider and the commands in `adonisrc.ts`, adds the `#tasks/*` import alias, and creates:

| File                                         | What it is                                       |
| -------------------------------------------- | ------------------------------------------------ |
| `config/outbox.ts`                           | The driver, the tasks, the options and the types |
| `start/tasks.ts`                             | Every kind of task                               |
| `database/outbox_schema.ts`                  | Drizzle only: the tables                         |
| `database/migrations/…_create_outbox_tables` | Lucid only: the migration that creates them      |

If your AdonisJS version cannot add an alias, add `"#tasks/*": "./app/tasks/*.js"` to the `imports` of `package.json`.

## 2. Create the tables

**Drizzle.** Add `database/outbox_schema.ts` to the `schema` of `drizzle.config.ts`, then generate and run a migration. Change the `db` import in `config/outbox.ts` to where your Drizzle instance lives.

```sh
npx drizzle-kit generate
npx drizzle-kit migrate
```

**Lucid.** The migration is ready:

```sh
node ace migration:run
```

Both create `outbox_task`, `outbox_task_attempt`, `outbox_worker` and `outbox_inbox`. [Drizzle](./drizzle.md) and [Lucid](./lucid.md) explain how to rename them and add your own columns.

## 3. Declare a task

```ts
// start/tasks.ts
import { defineTasks, lazyHandler } from 'adonis-outbox'
import vine from '@vinejs/vine'

export const tasks = defineTasks<'mailer'>()({
  'invoice.send': {
    switch: 'mailer',
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})
```

`defineTasks<'mailer'>()` lists the switches that exist. A kind that calls the outside world names one of them, and the others say `internal: true`.

`lazyHandler` is needed because the handler is typed from this registry. Without it, TypeScript refuses the two as circular.

## 4. Write its handler

```sh
node ace make:task invoice/send
```

```ts
// app/tasks/invoice/send.ts
import { inject } from '@adonisjs/core'
import { taskDone } from 'adonis-outbox'
import type { OutboxTaskOf, TaskHandlerOf, TaskRunContext } from 'adonis-outbox/types'
import InvoiceMailer from '#services/invoice_mailer'

@inject()
export default class SendInvoice implements TaskHandlerOf<'invoice.send'> {
  constructor(private readonly mailer: InvoiceMailer) {}

  async run(task: OutboxTaskOf<'invoice.send'>, { fence, signal }: TaskRunContext) {
    const pdf = await this.mailer.render(task.payload.invoiceId, { signal })

    await fence()
    await this.mailer.send(task.payload.invoiceId, pdf)

    return taskDone()
  }
}
```

A handler answers with one of these:

| Outcome                                | What happens next                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| `taskDone(result?)`                    | The task ends as `DONE`. A kind with a clock is queued for its next run.                 |
| `taskAgain({ at, result? })`           | This run went well, and there is more to do at `at`.                                     |
| `taskRetry({ code, error?, result? })` | Runs again at the next step of the retry ladder, or ends as `FAILED` after the last one. |
| `taskWait({ reason, until })`          | Runs again at `until`, or as soon as `outbox.release()` matches it. Spends no retry.     |
| `taskSkip(reason)`                     | There is nothing to do anymore. The task ends as `SKIPPED`.                              |
| `taskFail({ code, error? })`           | Trying again would not help. The task ends as `FAILED`.                                  |

An error the handler throws counts as `taskRetry` with the code `UNEXPECTED_ERROR`.

In production, set `retryJitter: 0.2` in the `options` of `config/outbox.ts`: each retry then runs up to 20% sooner than its step, at random, so tasks that failed in the same outage do not all come back at once. It is `0` by default.

## 5. Record it

With Drizzle:

```ts
// app/services/create_invoice.ts
import outbox from 'adonis-outbox/services/main'
import { invoices } from '#database/schema'
import { db } from '#services/db'

export const createInvoice = async (draft: typeof invoices.$inferInsert, userId: string) =>
  db.transaction(async (tx) => {
    const [invoice] = await tx.insert(invoices).values(draft).returning()

    await outbox.recordIn(tx, {
      kind: 'invoice.send',
      key: invoice.id,
      payload: { invoiceId: invoice.id },
      createdBy: `user:${userId}`,
    })

    return invoice
  })
```

With Lucid, the callback of `db.transaction` gives a `TransactionClientContract`, and it is passed the same way. See [Lucid](./lucid.md#record-in-a-transaction).

Passing `db`, `undefined` or `null` instead of the transaction throws `E_OUTBOX_TRANSACTION_REQUIRED` before any SQL runs. Without a transaction to join, call `outbox.recordStandalone(task)`. The `tx` option of `record`, `recordMany` and `release` is checked the same way: leave it out when there is none.

`key` names the piece of work. While a task of that kind and key is queued or running, recording it again updates its payload, keeps the earlier `runAt`, and makes a running task run once more. Once it has ended, recording it again creates a new task.

`runAt` delays a task. `subject: { type, id }` files it under one of your records, for `outbox.progress()` and `outbox.release()`.

## 6. Run a worker

```sh
node ace outbox:run
```

Run it as its own process, next to the web server. In another terminal, `node ace outbox:status` shows what is due, running, waiting, held by a switch or failed.

A worker looks for new tasks once a second. To start them as soon as the transaction commits, give the driver a `listenUrl`. It must be a direct connection to Postgres, because `LISTEN` does not work through a transaction-mode pooler.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox/types'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import { features } from '#services/features'
import env from '#start/env'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema, listenUrl: env.get('DATABASE_URL') }),
  tasks,
  switches: { enabledKeys: () => features.enabledKeys() },
  options: { concurrency: 4 },
})

export default outboxConfig

declare module 'adonis-outbox/types' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

`switches.enabledKeys()` returns the names of the switches that are on. Left out, they all are. A worker trusts the answer for five seconds. Turning a switch off stops new claims, not a handler that is already running.

## Validating payloads

`payload` and `result` take any [Standard Schema v1](https://standardschema.dev) validator. Here is the same payload with VineJS and with Zod:

```ts
import { defineTasks, taskDone, unchecked } from 'adonis-outbox'
import vine from '@vinejs/vine'
import { z } from 'zod'

export const examples = defineTasks()({
  'report.vine': {
    internal: true,
    payload: vine.create({ accountId: vine.string().uuid(), pages: vine.number().optional() }),
    handler: async (task) => taskDone({ account: task.payload.accountId }),
  },
  'report.zod': {
    internal: true,
    payload: z.object({ accountId: z.uuid(), day: z.coerce.date() }),
    result: z.object({ rows: z.number() }),
    handler: async (task) => taskDone({ rows: task.payload.day.getDate() }),
  },
  'report.typed': {
    internal: true,
    payload: unchecked<{ accountId: string }>(), // typed, never checked
    handler: async (task) => taskDone({ account: task.payload.accountId }),
  },
})
```

- A refused payload throws `OutboxValidationError` from `recordIn`, with its `issues`, before any query. Your transaction is not aborted by it.
- What the schema returns is stored as JSON and goes through the schema again when the task runs, so a schema must accept its own output. For a date in Zod, use `z.coerce.date()`, not `z.date()`.
- A stored payload that no longer matches its schema ends the task as `FAILED` with the code `INVALID_PAYLOAD`. Keep the schema compatible with what is already queued.
- A kind with a `clock` is recorded by the worker without a payload, so its schema must accept `{}` or be left out.

## Testing

`processDue()` runs the due tasks one after the other and returns how many ran, without starting a worker:

```ts
import { outboxWorker } from 'adonis-outbox/services/main'

const ran = await outboxWorker.processDue()
```

`drivers.memory()` keeps tasks in memory, for a test that needs no database.

## Next

- [Drizzle](./drizzle.md) or [Lucid](./lucid.md): your own columns, foreign keys and indexes
- [Inbox](./inbox.md): webhooks and broker messages handled once, however often they arrive
- [DeliveryRunner](./delivery-runner.md): e-mails and webhooks that must not leave twice
- [Worker lanes](./worker-lanes.md): dedicated workers, serial keys and clocks
- [Observability](./observability.md): traces, events, logs and gauges
