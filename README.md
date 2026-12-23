<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/assets/banner-dark.png" />
    <img alt="adonis-outbox: jobs that commit with your data. A transactional outbox and background worker for AdonisJS, in the Postgres you already run." src="./.github/assets/banner-light.png" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="https://npmjs.com/package/adonis-outbox"><img alt="npm version" src="https://img.shields.io/npm/v/adonis-outbox?style=flat&colorA=09090b&colorB=52525b" /></a>
  <img alt="AdonisJS 7" src="https://img.shields.io/badge/AdonisJS-7-52525b?style=flat&colorA=09090b" />
  <img alt="Postgres, tested on 18" src="https://img.shields.io/badge/Postgres-tested%20on%2018-52525b?style=flat&colorA=09090b" />
  <a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-52525b?style=flat&colorA=09090b" /></a>
</p>

<p align="center">
  <a href="https://adonis-outbox.chronicstone.dev"><b>Documentation</b></a>
  &nbsp;·&nbsp;
  <a href="https://adonis-outbox.chronicstone.dev/getting-started/introduction">Getting started</a>
  &nbsp;·&nbsp;
  <a href="https://adonis-outbox.chronicstone.dev/database/drizzle">Drizzle</a>
  &nbsp;·&nbsp;
  <a href="https://adonis-outbox.chronicstone.dev/database/lucid">Lucid</a>
  &nbsp;·&nbsp;
  <a href="https://adonis-outbox.chronicstone.dev/reliability/inbox">Inbox</a>
  &nbsp;·&nbsp;
  <a href="https://adonis-outbox.chronicstone.dev/reliability/delivery-runner">DeliveryRunner</a>
  &nbsp;·&nbsp;
  <a href="https://adonis-outbox.chronicstone.dev/changelog">Changelog</a>
</p>

<br />

adonis-outbox runs the background work of an AdonisJS app from the Postgres database it already uses. A task is a row, written in the same transaction as the invoice or the order it belongs to. If the transaction rolls back, the task was never recorded. If it commits, there is no second system the task can fail to reach. Payloads are checked before any SQL runs, with VineJS, Zod or any other Standard Schema v1 validator, and the kinds, payloads, results, transaction and your own columns are all typed from your config.

Any number of workers claim tasks with `FOR UPDATE SKIP LOCKED`. Each claim has its own token and lease, so a worker that stalled cannot settle a task another one took over. A kind can name a switch that holds its queue while a provider is down, and a kind with a clock re-arms itself without cron. For e-mails and webhooks, `DeliveryRunner` marks each message before it leaves, so one whose answer was lost is never sent again by itself. For the ones you receive, `OutboxInbox` files each id in your transaction, so a webhook delivered twice is handled once.

```sh
node ace add adonis-outbox      # installs the package, then configures it
```

Or `bun add adonis-outbox`, then `node ace configure adonis-outbox`. Requires AdonisJS 7, Node.js 24, and either `drizzle-orm >= 1.0.0-rc.5` or `@adonisjs/lucid >= 22`.

## Define your tasks

```ts
// start/tasks.ts
import { defineTasks, lazyHandler } from 'adonis-outbox'
import vine from '@vinejs/vine'
import { z } from 'zod'

export const tasks = defineTasks()({
  'invoice.send': {
    payload: vine.create({ invoiceId: vine.string().uuid() }),
    result: z.object({ messageId: z.string() }),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
  'site.build': {
    payload: z.object({ siteId: z.uuid() }),
    handler: lazyHandler(() => import('#tasks/site/build')),
  },
  'invoice.remind': {
    clock: { dailyAt: '09:00', timeZone: 'Europe/Paris' },
    handler: lazyHandler(() => import('#tasks/invoice/remind')),
  },
})
```

## Configure it

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import env from '#start/env'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  // With Lucid: drivers.lucid({ listenUrl: env.get('DATABASE_URL') })
  driver: drivers.drizzle({ db, schema: outboxSchema, listenUrl: env.get('DATABASE_URL') }),
  tasks,
  lanes: { sites: { kinds: ['site.build'], concurrency: 1 } },
})

export default outboxConfig

// Types the services, the events and the handlers from the config above.
declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

The schema creates five tables, and takes your own columns:

```ts
// database/outbox_schema.ts
import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { uuid } from 'drizzle-orm/pg-core'
import { accounts } from '#database/schema'

export const outboxSchema = createOutboxSchema({
  extraTaskColumns: { accountId: uuid().references(() => accounts.id, { onDelete: 'set null' }) },
})

// drizzle-kit only creates what a schema file exports.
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

It also runs on task tables you already have, with their names, enums and foreign keys: see [Use an existing task table](./docs/existing-schema.md).

With a `listenUrl`, each worker holds one `LISTEN` connection, named `adonis-outbox-listen` in `pg_stat_activity`. `options.listenApplicationName` renames it.

## Hold tasks while a provider is down

A switch that is off keeps the tasks of its kinds in the queue, and they run once it is back on. The tasks above have none, so there is nothing to declare. Once `defineTasks` is given some, every kind names the one that can hold it, or says `switch: false`: leaving it out is a compile error.

```ts
// start/switches.ts
import { defineSwitches } from 'adonis-outbox'

export const switches = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled' },
})
```

```ts
// start/tasks.ts
export const tasks = defineTasks(switches)({
  'invoice.send': { switch: 'mailer', handler: lazyHandler(() => import('#tasks/invoice/send')) },
  'site.build': { switch: false, handler: lazyHandler(() => import('#tasks/site/build')) },
})
```

```ts
// config/outbox.ts
const outboxConfig = defineConfig({ driver, tasks, switches: switches.database() })
```

`defineConfig` refuses tasks that name a switch its `switches` do not define.

| Where the switches are kept              | Changed by                                                                                |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `switches.database()`                    | Operators, while the workers run. In the `outbox_switch` table of the driver's database.  |
| `switches.env({ mailer: env.get(...) })` | The environment, with a restart. `{ requireAll: true }` refuses a switch without a value. |
| `switches.static({ mailer: false })`     | The code.                                                                                 |
| `switches.memory()`                      | This process only, for tests.                                                             |
| `switches.custom(() => import('...'))`   | Your own store: a class the container builds, or a function that returns one.             |

A custom store is read-only unless you add `{ writable: true }` after it, and then needs a `write` method. It must not import `adonis-outbox/service`, which waits for the store. See [Use an existing task table](./docs/existing-schema.md#keep-your-own-switches).

```ts
import { outboxSwitches } from 'adonis-outbox/service'

await outboxSwitches.disable('mailer', {
  reason: 'Provider outage',
  actorId: user.id,
  until: new Date(Date.now() + 2 * 3_600_000), // left out, until someone enables it
})

await outboxSwitches.enable('mailer', { reason: 'Provider is back', actorId: user.id })
await outboxSwitches.reset('mailer', { reason: 'Incident is over' }) // back to its default

console.log(await outboxSwitches.list()) // [{ key: 'mailer', state: 'enabled', kinds: ['invoice.send'], ... }, ...]
```

`enable`, `disable` and `reset` only exist where the switches can be written. When that depends on the environment, as with `app.inProduction ? switches.database() : switches.env({ ... })`, check `if (outboxSwitches.writable)` first. Each change runs the `onSwitchChanged` hook, emits `outbox:switch:changed` and wakes the workers.

When the switches cannot be read, the kinds that have one are held, and the others go on. See [Hold tasks with switches](./docs/getting-started.md#hold-tasks-with-switches).

## Record a task in your transaction

```ts
// app/services/create_invoice.ts
import outbox from 'adonis-outbox/service'
import { invoices } from '#database/schema'
import { db } from '#services/db'

export const createInvoice = async (draft: typeof invoices.$inferInsert, user: { id: string }) =>
  db.transaction(async (tx) => {
    const [invoice] = await tx.insert(invoices).values(draft).returning()

    await outbox.recordIn(tx, {
      kind: 'invoice.send', // one of the kinds in start/tasks.ts
      key: invoice.id, // one live task per kind and key
      payload: { invoiceId: invoice.id }, // the input of that kind's schema
      createdBy: `user:${user.id}`,
      accountId: invoice.accountId, // your own column
    })

    return invoice
  })
```

`tx` is the transaction of your own driver: Drizzle's here, a `TransactionClientContract` with Lucid. Recording the same kind and key while a task is still live merges into it instead of adding a second one.

TypeScript refuses `db` in place of `tx`. If a cast lets it through, `recordIn`, and `record`, `recordMany` or `release` with a `tx`, throw `E_OUTBOX_TRANSACTION_REQUIRED` before any SQL runs.

`OutboxRecordInput<'invoice.send'>`, from `adonis-outbox`, is the type of what `record` takes for a kind, for a function of yours that builds one.

The container also gives the outbox by its class, the same instance as `adonis-outbox/service`.

```ts
import { inject } from '@adonisjs/core'
import { OutboxService } from 'adonis-outbox'

@inject()
export default class TaskOperations {
  constructor(private readonly outbox: OutboxService) {}

  async retry(taskId: string, actorId: string) {
    return this.outbox.requeue({ taskId, actorId, reason: 'Asked by support' })
  }
}
```

`OutboxWorker`, `OutboxFence`, `OutboxOverview`, `OutboxInbox` and `OutboxSwitches` work the same way. A class written alone does not know your kinds: to record with it, write `OutboxService<RegisteredTasks, RegisteredTaskRow, RegisteredTx, RegisteredExtraInput>`, all from `adonis-outbox`.

## Test what was recorded

`outbox.fake()` keeps the tasks in memory until `outbox.restore()`, for the code that imports `adonis-outbox/service` and the code that injects `OutboxService` alike. That code may go on opening transactions on your own database.

```ts
import { outbox, outboxWorker } from 'adonis-outbox/service'

const fake = outbox.fake()

await createInvoice(draft, user)

console.log(fake.tasks()) // [{ kind: 'invoice.send', state: 'QUEUED', ... }]

// Runs them, without the task tables either.
await outboxWorker.with({ adapter: fake }).processDue()

outbox.restore()
```

`outbox.with({ ... })` and `outboxWorker.with({ ... })` give another one that shares everything but what you replace, such as the registry, the options or the telemetry.

## Handle a webhook once

```ts
// app/services/stripe_events.ts
import { outbox, outboxInbox } from 'adonis-outbox/service'
import { eq } from 'drizzle-orm'
import { invoices } from '#database/schema'
import { db } from '#services/db'

export const invoicePaid = async (event: { id: string }, invoiceId: string) =>
  db.transaction(async (tx) =>
    outboxInbox.processInTransaction(tx, {
      consumer: 'stripe',
      messageId: event.id, // the same at every delivery
      run: async () => {
        await tx.update(invoices).set({ status: 'paid' }).where(eq(invoices.id, invoiceId))
        await outbox.recordIn(tx, {
          kind: 'invoice.send',
          key: invoiceId,
          payload: { invoiceId },
          createdBy: 'stripe',
        })
      },
    }),
  )
```

The id of the event commits with the invoice and the task. A second delivery waits for the first, then gets `{ duplicate: true }` and `run` is not called. If `run` throws, all of it rolls back and the next delivery runs. See [Inbox](./docs/inbox.md).

## Write the handler

`node ace make:task invoice/send` creates the file. Handlers are built by the AdonisJS container, so `@inject()` works.

```ts
// app/tasks/invoice/send.ts
import { inject } from '@adonisjs/core'
import { taskDone } from 'adonis-outbox'
import type { OutboxTaskOf, RegisteredTx, TaskHandlerOf, TaskRunContext } from 'adonis-outbox'
import { eq } from 'drizzle-orm'
import { invoices } from '#database/schema'
import { db } from '#services/db'
import InvoiceMailer from '#services/invoice_mailer'

type Task = OutboxTaskOf<'invoice.send'>

@inject()
export default class SendInvoice implements TaskHandlerOf<'invoice.send'> {
  constructor(private readonly mailer: InvoiceMailer) {}

  async run(task: Task, { fence, signal }: TaskRunContext) {
    const { invoiceId } = task.payload
    const pdf = await this.mailer.render(invoiceId, { signal })

    // Throws if another worker took the task over. Call it right before each external write.
    await fence()

    return taskDone({ messageId: await this.mailer.send(invoiceId, pdf) })
  }

  /** An operator runs the task again: this commits with the requeue, or not at all. */
  async requeue(task: Task, tx: RegisteredTx) {
    await tx
      .update(invoices)
      .set({ status: 'sending' })
      .where(eq(invoices.id, task.payload.invoiceId))
  }

  /** The task ended as failed or cancelled. Runs after commit. */
  async abandon(task: Task) {
    await db
      .update(invoices)
      .set({ status: 'not_sent' })
      .where(eq(invoices.id, task.payload.invoiceId))
  }
}
```

Besides `taskDone`, a handler can return `taskAgain`, `taskRetry`, `taskWait`, `taskSkip` or `taskFail`. An error it throws is a retry.

## Run the workers

```sh
node ace outbox:run                  # every kind
node ace outbox:run --lane=sites     # only the kinds of that lane
node ace outbox:status               # due, running, waiting, held and failed tasks per kind
node ace outbox:reclaim              # take back tasks whose worker died, without waiting
node ace outbox:switches             # each switch, its state and the kinds it holds
node ace outbox:switch:disable mailer --reason="Provider outage" --for=2h
node ace outbox:switch:enable mailer --reason="Provider is back"
node ace outbox:switch:reset mailer --reason="Incident is over"   # back to its default
```

Run as many as you like. A worker stops claiming on `SIGTERM`, finishes what it is running, then exits.

The `outbox:switch:*` commands need switches that are writable and shared between processes, such as `switches.database()`.

## What a task goes through

1. **Record**: the payload is checked, then the row is written in your transaction. Workers are notified when it commits.
2. **Claim**: one worker takes the oldest due task, with a new `claimToken` and a two-minute lease. Kinds whose switch is off, and tasks whose `serialKey` is already running, are left in the queue.
3. **Run**: the payload is checked again and the handler runs. A heartbeat extends the lease. If the lease is lost, `signal` aborts and `fence()` throws.
4. **Settle**: the outcome, the attempt and your `onSettledInTx` hook are written in one transaction, only if the claim is still the current one.
5. **Come back**: a retry follows the ladder (1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h). `options.retryJitter: 0.2` runs each one up to 20% sooner, so tasks that failed together do not all come back at once. A wait spends no retry. A task recorded again while it was running runs once more.
6. **Reclaim**: when a worker dies, its lease runs out and another worker puts the task back in the queue. That counts as a retry.
7. **End**: `DONE`, `SKIPPED`, `FAILED` or `CANCELLED`. A failed task stays visible until an operator requeues or ignores it, or a newer task for the same work replaces it.

A handler can run more than once, for example when a worker dies after its work and before its settlement. Make external writes idempotent, or send them through [`DeliveryRunner`](./docs/delivery-runner.md). `outbox.createDeliveryRunner({ definition })` keeps its state in a table of yours, in the database of the outbox. It sends one message for each delivery, or one for each row of a recipient table. With `sequentialMessages: true`, it sends several in turn for a row that keeps track of them itself.

## Features

- One live task per kind and key, with later records merged into it
- Batches, and a loop that records work nobody recorded (`recordMany`, `recordMissing`)
- [Switches](./docs/getting-started.md#hold-tasks-with-switches) that hold a kind's queue without dropping anything, changed from the code or with Ace
- Standing clocks, at an interval or at a local time that follows daylight saving
- `serialKey`, so two tasks on the same resource never run at once
- [Worker lanes](./docs/worker-lanes.md), with failover while a dedicated worker is offline
- Operator actions with an audit trail: requeue, cancel, ignore, run now
- [An inbox](./docs/inbox.md) that handles each webhook or broker message once
- Hooks in the settling transaction and after commit, and AdonisJS events
- [OpenTelemetry spans, diagnostics channels and backlog gauges](./docs/observability.md)
- `outbox.fake()` and an in-memory driver for tests

## Entry points

| Import                    | What it holds                                                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `adonis-outbox`           | `defineConfig`, `defineSwitches`, `drivers`, `lazyHandler`, `OutboxRegistry`, `TaskHandlerOf`, `OutboxTaskOf`, `OutboxRecordInput`, and everything in `core`               |
| `adonis-outbox/core`      | The engine, without AdonisJS or a database library                                                                                                                         |
| `adonis-outbox/constants` | States, outcomes, codes and default options. Imports nothing: safe in a browser                                                                                            |
| `adonis-outbox/drizzle`   | `createOutboxSchema`, `createDrizzleAdapter`, `createDrizzleDeliveryStore`, `createDrizzleInboxStore`, `createDrizzleSwitchStore`                                          |
| `adonis-outbox/lucid`     | `createOutboxTables`, `createLucidAdapter`, `createLucidDeliveryStore`, `createLucidInboxStore`, `createLucidSwitchStore`                                                  |
| `adonis-outbox/service`   | `outbox` (the default export), `outboxWorker`, `outboxFence`, `outboxOverview`, `outboxInbox`, `outboxSwitches`                                                            |
| `adonis-outbox/provider`  | The service provider, for `adonisrc.ts`                                                                                                                                    |
| `adonis-outbox/commands`  | `outbox:run`, `outbox:status`, `outbox:reclaim`, `outbox:switches`, `outbox:switch:disable`, `outbox:switch:enable`, `outbox:switch:reset`, `make:task`, for `adonisrc.ts` |
| `adonis-outbox/otel`      | `OutboxInstrumentation`, for the OpenTelemetry SDK                                                                                                                         |

They all come with `adonis-outbox`: there is nothing else to install. Without AdonisJS, import from `adonis-outbox/core` and `adonis-outbox/drizzle` or `adonis-outbox/lucid`.

## Methods

| Method                                      | Use it when                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| `outbox.recordIn(tx, task)`                 | You record a task in your transaction.                                                |
| `outbox.recordStandalone(task)`             | There is no transaction to join.                                                      |
| `outbox.recordMany(tasks, { tx })`          | You record a batch, all or none.                                                      |
| `outbox.recordMissing(find)`                | A query can find work whose task was never recorded.                                  |
| `outbox.release({ kind, ... }, { tx })`     | What waiting tasks waited for has happened.                                           |
| `outbox.progress(...)`                      | You show how far the work on some subjects has got.                                   |
| `outbox.accept(id)`, `outbox.refuse(...)`   | A request answers "accepted" while the task may still be refused.                     |
| `outbox.requeue(...)`                       | A failed, cancelled or skipped task should run again.                                 |
| `outbox.cancel(...)`                        | A queued task should not run.                                                         |
| `outbox.ignore(...)`                        | A failure needs no more attention.                                                    |
| `outbox.runNow(...)`                        | A queued task should not wait for its time.                                           |
| `outbox.getTask(id)`, `getAttempts(id)`     | You need one task, or its history.                                                    |
| `outbox.workerOnline({ lane })`             | A health check asks whether a worker is up.                                           |
| `outbox.createDeliveryRunner({ store })`    | You send e-mails or webhooks with the options and telemetry of your config.           |
| `outbox.purgeSettled()`                     | Old tasks should be deleted. Nothing calls it for you: give it a kind with a `clock`. |
| `outboxInbox.processInTransaction(tx, ...)` | You handle a message from outside, and write to Postgres.                             |
| `outboxInbox.process(...)`                  | The same, when nothing is written to Postgres.                                        |
| `outboxInbox.purge({ processedBefore })`    | Old message ids should be deleted. Give it a `clock` too.                             |
| `outboxSwitches.disable(key, { reason })`   | A provider is down, and its tasks should wait.                                        |
| `outboxSwitches.enable(key, { reason })`    | It is back, and the tasks it held should run.                                         |
| `outboxSwitches.reset(key, { reason })`     | The switch should follow its default again.                                           |
| `outboxSwitches.list()`                     | You show the switches, and what each one holds.                                       |
| `outboxOverview.overview()`                 | You build a dashboard: counts, failures, clocks, history.                             |

## Contributing

```sh
bun install
bun run db:up && bun run ci      # Postgres 18, then format, lint, types, build and tests
```

Releases use Changesets: add a note with `bun run changeset`. The architecture is in [RFC 0001](./rfcs/0001-architecture.md).

## License

MIT
