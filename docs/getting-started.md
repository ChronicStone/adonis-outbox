# Getting started

Save an invoice and queue its email in the same Postgres transaction. If the transaction rolls back, neither row survives. After commit, a worker can send the email even if the web server crashes.

Use an AdonisJS 7 app on Node.js 24 with Postgres and either Drizzle or Lucid. The examples assume your application provides an invoice model and a mailer.

## 1. Install

```sh
node ace add adonis-outbox
```

Choose your database driver when Ace prompts you, or pass `--driver=drizzle` or `--driver=lucid`. If the package is already installed, run `node ace configure adonis-outbox`.

The installer registers the provider and commands in `adonisrc.ts`, adds the `#tasks/*` alias and generates the following files.

| File                                         | Purpose                                                        |
| -------------------------------------------- | -------------------------------------------------------------- |
| `config/outbox.ts`                           | Connects the driver and task registry and sets worker options. |
| `start/tasks.ts`                             | Lists the tasks your app can run.                              |
| `database/outbox_schema.ts`                  | Exports the Drizzle tables and enums.                          |
| `database/migrations/…_create_outbox_tables` | Creates the tables for Lucid.                                  |

If the installer couldn’t register the alias, add `"#tasks/*": "./app/tasks/*.js"` to `imports` in `package.json`.

## 2. Create the tables

**Drizzle.** Include `database/outbox_schema.ts` in the `schema` list in `drizzle.config.ts`. Point the `db` import in `config/outbox.ts` at your client, then generate and apply the migration.

```sh
npx drizzle-kit generate
npx drizzle-kit migrate
```

**Lucid.** Apply the generated migration with Ace.

```sh
node ace migration:run
```

Both drivers create tables for tasks, attempts, worker presence, incoming message IDs and switches. See [Drizzle](./drizzle.md) or [Lucid](./lucid.md) to customize the schema before you migrate.

## 3. Declare a task

Register `invoice.send` as the task kind and describe its input, called the payload. This example passes the invoice ID so the worker can load the invoice later.

```ts
// start/tasks.ts
import { defineTasks, lazyHandler } from 'adonis-outbox'
import vine from '@vinejs/vine'

export const tasks = defineTasks()({
  'invoice.send': {
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
})
```

[`lazyHandler`](https://adonis-outbox.chronicstone.dev/core/tasks#lazyhandler) loads the class on demand and avoids a circular type dependency between the class and this registry.

## 4. Write its handler

```sh
node ace make:task invoice/send
```

```ts
// app/tasks/invoice/send.ts
import { inject } from '@adonisjs/core'
import { taskDone } from 'adonis-outbox'
import type { OutboxTaskOf, TaskHandlerOf, TaskRunContext } from 'adonis-outbox'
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

Check ownership with `fence()` immediately before sending. A crash after the provider accepts the email can still lead to a duplicate, so [plan for uncertain sends](./delivery-runner.md) before using this in production.

Return an outcome to tell the worker what to do next.

| Outcome                                | What happens next                                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| `taskDone(result?)`                    | The task ends as `DONE`. A kind with a clock is queued for its next run.                 |
| `taskAgain({ at, result? })`           | Saves progress and schedules another successful step at the specified time.              |
| `taskRetry({ code, error?, result? })` | Runs again at the next step of the retry ladder, or ends as `FAILED` after the last one. |
| `taskWait({ reason, until })`          | Waits for the deadline or an earlier `outbox.release()` without using a retry.           |
| `taskSkip(reason)`                     | Marks obsolete work as `SKIPPED`.                                                        |
| `taskFail({ code, error? })`           | Trying again would not help. The task ends as `FAILED`.                                  |

If the handler throws, the worker requests a retry with code `UNEXPECTED_ERROR`.

To spread out retries after an outage, set `retryJitter: 0.2` in `config/outbox.ts` under `options`. The worker randomly shortens each delay by up to 20%. The default of `0` keeps each delay fixed.

## 5. Record it

In Drizzle, pass the same `tx` to the invoice insert and `outbox.recordIn`.

```ts
// app/services/create_invoice.ts
import outbox from 'adonis-outbox/service'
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

In [Lucid](./lucid.md#record-in-a-transaction), pass the `TransactionClientContract` from `db.transaction` to the model and `recordIn`.

`recordIn` requires a transaction. Passing `db`, `undefined` or `null` raises `E_OUTBOX_TRANSACTION_REQUIRED` before the first query. Use `recordStandalone` for an independent task. Other methods such as `recordMany` and `release` accept an optional `tx`.

Using the invoice ID as `key` groups requests for the same invoice. Recording the same kind and key while a task is open replaces its payload and keeps the earlier `runAt`. A running handler finishes with its original input before the worker runs it again. Once the task closes, recording it again creates a new task.

To delay a task, set `runAt`. To look it up by invoice through `progress()` or `release()`, declare `subject: 'invoice'` on the task kind. If the task key differs from the invoice ID, pass `subject: { type, id }` when recording it.

## 6. Run a worker

```sh
node ace outbox:run
```

Start the worker alongside your web server and create an invoice. In another terminal, run `node ace outbox:status` to check worker presence and look for pending or failed email tasks.

Workers poll every second. Set the driver’s `listenUrl` to receive a notification on commit. Use a direct Postgres connection because a transaction-mode pooler can’t guarantee a persistent `LISTEN` session.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import env from '#start/env'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema, listenUrl: env.get('DATABASE_URL') }),
  tasks,
  options: { concurrency: 4 },
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

## Hold tasks with switches

When a provider is offline, disable its switch to pause new claims. Workers finish active attempts and leave the remaining tasks queued without using their retries.

Group related tasks under one switch so an operator can pause them together.

```ts
// start/switches.ts
import { defineSwitches } from 'adonis-outbox'

export const switches = defineSwitches({
  mailer: { description: 'All outgoing email' },
  crm: { default: 'disabled' },
})
```

A switch starts enabled unless you set `default: 'disabled'`.

Pass the catalog to `defineTasks`. TypeScript then requires a known switch name or `switch: false` on every task kind.

```ts
// start/tasks.ts
import { defineTasks, lazyHandler } from 'adonis-outbox'
import vine from '@vinejs/vine'
import { switches } from '#start/switches'

export const tasks = defineTasks(switches)({
  'invoice.send': {
    switch: 'mailer',
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
  'site.build': {
    switch: false,
    payload: vine.create({ siteId: vine.string().uuid() }),
    handler: lazyHandler(() => import('#tasks/site/build')),
  },
})
```

Select the backend in `config/outbox.ts`. The database backend uses the `outbox_switch` table from step 2.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import env from '#start/env'
import { switches } from '#start/switches'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema, listenUrl: env.get('DATABASE_URL') }),
  tasks,
  switches: switches.database(),
  options: { concurrency: 4 },
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

TypeScript checks that the backend in `defineConfig` includes every switch referenced by your tasks.

| Where the switches are kept            | Changed by                                                                                                                                                            |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `switches.database()`                  | Operators can change settings while workers run. Missing rows use the declared default.                                                                               |
| `switches.env({ mailer: env.get(…) })` | Restart after changing environment values. Accepted values are booleans or the strings `true`, `false`, `1` and `0`. Set `requireAll: true` to reject missing values. |
| `switches.static({ mailer: false })`   | Change the config and redeploy.                                                                                                                                       |
| `switches.memory()`                    | This process only, for tests.                                                                                                                                         |
| `switches.custom(…)`                   | Your own store, such as [the feature flags you already have](./existing-schema.md#keep-your-own-switches).                                                            |

### Turn one off

To pause the mailer for two hours, run the disable command below. You can also enable it early or restore its default.

```sh
node ace outbox:switches             # each switch, its state and the kinds it holds
node ace outbox:switch:disable mailer --reason="Provider outage" --for=2h
node ace outbox:switch:enable mailer --reason="Provider is back"
node ace outbox:switch:reset mailer --reason="Incident is over"   # back to its default
```

Include `--reason` with each change. Use `--actor` to identify the operator and `--for` to set a duration such as `90s` or `1h30m`. Overrides expire automatically. Ace requires a writable, shared backend.

In an admin controller, authorize the operator before changing a switch.

```ts
// app/services/mail_switch.ts
import { outboxSwitches } from 'adonis-outbox/service'

export const holdMails = async (actorId: string, seen: { revision: string | null }) =>
  outboxSwitches.disable('mailer', {
    reason: 'Provider outage',
    actorId,
    until: new Date(Date.now() + 2 * 3_600_000), // omit for an indefinite override
    ifRevision: seen.revision, // omit to allow the last write to win
  })
```

`disable`, `enable` and `reset` return the updated status. Pass the operator’s last known revision as `ifRevision` to detect a concurrent edit. On `E_SWITCH_CONFLICT`, reload the switch.

If you choose a backend based on the environment, check `writable` before enabling these controls.

```ts
import { outboxSwitches } from 'adonis-outbox/service'

// config/outbox.ts has `app.inProduction ? switches.database() : switches.env({ … })`
if (outboxSwitches.writable) {
  await outboxSwitches.reset('mailer', { reason: 'Incident is over' })
}
```

Listening workers receive a notification. Other workers refresh their cache after five seconds by default.

### When they cannot be read

If a read fails or exceeds two seconds, the default policy pauses affected tasks. Tasks marked `switch: false` remain eligible.

| Option                | Default   | What it does                                                                                           |
| --------------------- | --------- | ------------------------------------------------------------------------------------------------------ |
| `switchCacheMs`       | 5 seconds | Cache lifetime. Set to `0` to refresh before every claim.                                              |
| `switchReadTimeoutMs` | 2 seconds | How long it waits for the store.                                                                       |
| `switchOnError`       | `'hold'`  | Choose `'lastKnown'` to reuse the last known state. A worker with no cached state waits for the store. |

## Validating payloads

Use any [Standard Schema v1](https://standardschema.dev) validator for `payload` and `result`, including VineJS, Zod, Valibot or ArkType. Use `unchecked<T>()` only if you want TypeScript checks without runtime validation.

```ts
import { defineTasks, taskDone, unchecked } from 'adonis-outbox'
import vine from '@vinejs/vine'
import { z } from 'zod'

export const examples = defineTasks()({
  'report.vine': {
    payload: vine.create({ accountId: vine.string().uuid(), pages: vine.number().optional() }),
    handler: async (task) => taskDone({ account: task.payload.accountId }),
  },
  'report.zod': {
    payload: z.object({ accountId: z.uuid(), day: z.coerce.date() }),
    result: z.object({ rows: z.number() }),
    handler: async (task) => taskDone({ rows: task.payload.day.getDate() }),
  },
  'report.typed': {
    payload: unchecked<{ accountId: string }>(), // TypeScript only, no runtime validation
    handler: async (task) => taskDone({ account: task.payload.accountId }),
  },
})
```

- `recordIn` checks the payload before issuing SQL. An `OutboxValidationError` includes the schema’s `issues` and leaves your transaction usable.
- A worker validates the stored JSON again. Use `z.coerce.date()` for a date that will come back as an ISO string.
- Keep the schema compatible with queued payloads. An incompatible change can cause existing tasks to fail with `INVALID_PAYLOAD`.
- Recurring tasks start with an empty payload. Omit the schema or make sure it accepts `{}`.

## Testing

Call `processDue()` to run eligible tasks in sequence and get the number of attempts processed. The default limit is 100.

```ts
import { outboxWorker } from 'adonis-outbox/service'

const ran = await outboxWorker.processDue()
```

`processDue` reads switches directly and raises `E_SWITCH_UNAVAILABLE` if a required switch can’t be read. Use `outboxSwitches.fake()` to simulate an outage in memory, then call `restore()` during cleanup.

```ts
import { outboxSwitches, outboxWorker } from 'adonis-outbox/service'

outboxSwitches.fake({ mailer: false })

console.log(await outboxWorker.processDue()) // 0: the invoices are held

outboxSwitches.restore()
```

Use `drivers.memory()` to test without Postgres. The in-memory driver keeps tasks and database-backed switches in the same process.

## Next

- Customize the schema with [Drizzle](./drizzle.md) or [Lucid](./lucid.md).
- Use the [inbox](./inbox.md) to recognize duplicate webhooks.
- Track outgoing emails and webhooks with [DeliveryRunner](./delivery-runner.md).
- Assign work to [dedicated workers](./worker-lanes.md) or schedule recurring tasks.
- Connect [traces, logs and queue metrics](./observability.md) to your monitoring tools.
