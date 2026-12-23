# Inbox

Whoever sends you a webhook or a broker message sends some of them twice: your answer was lost, came too late, or an operator pressed "resend". `OutboxInbox` files the id of each message in a Postgres table, so your code runs once for each.

The outbox makes what you send commit with your data. The inbox does the same for what you receive.

## Handle a webhook once

```ts
// app/controllers/stripe_webhooks_controller.ts
import type { HttpContext } from '@adonisjs/core/http'
import { outbox, outboxInbox } from 'adonis-outbox/service'
import { eq } from 'drizzle-orm'
import { invoices } from '#database/schema'
import { db } from '#services/db'
import { stripe } from '#services/stripe'
import env from '#start/env'

export default class StripeWebhooksController {
  async handle({ request, response }: HttpContext) {
    // Throws when the signature is wrong. Check it before anything else.
    const event = stripe.webhooks.constructEvent(
      request.raw() ?? '',
      request.header('stripe-signature') ?? '',
      env.get('STRIPE_WEBHOOK_SECRET'),
    )

    if (event.type !== 'payment_intent.succeeded') {
      return response.noContent()
    }

    const paymentIntentId = event.data.object.id

    await db.transaction(async (tx) =>
      outboxInbox.processInTransaction(tx, {
        consumer: 'stripe',
        messageId: event.id,
        run: async () => {
          const [invoice] = await tx
            .update(invoices)
            .set({ status: 'paid' })
            .where(eq(invoices.paymentIntentId, paymentIntentId))
            .returning()

          if (!invoice) {
            throw new Error(`No invoice for ${paymentIntentId}`)
          }

          await outbox.recordIn(tx, {
            kind: 'receipt.send',
            key: invoice.id,
            payload: { invoiceId: invoice.id },
            createdBy: 'stripe',
          })
        },
      }),
    )

    // The same answer for a duplicate, so that Stripe stops sending it.
    return response.noContent()
  }
}
```

One transaction holds the id of the event, the paid invoice and the task that sends the receipt. All three commit, or none does.

| What happens                               | Result                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------- |
| The event arrives for the first time       | `run` is called, and the answer is `{ duplicate: false, value }`, with what it returned |
| It arrives again later                     | `run` is not called, and the answer is `{ duplicate: true }`                            |
| It arrives again while the first one runs  | The second waits for the first to commit, then answers `{ duplicate: true }`            |
| `run` throws, or the process dies half-way | Everything rolls back, and the next delivery runs                                       |

- `consumer` says who handles the message. Two consumers each handle the same message once.
- `messageId` is the id its sender gives it, the same at every delivery. An empty one throws `E_INBOX_INVALID_INPUT`, because it would make every later message a duplicate.
- `tx` is the transaction of your driver. `db`, `undefined` or `null` throws `E_OUTBOX_TRANSACTION_REQUIRED` before any SQL runs.

Two rules keep this true:

- **Let errors leave the transaction.** If you catch an error of `run` inside `db.transaction` and return, the transaction commits, the message counts as processed, and it never runs again.
- **Call nobody else in `run`.** A call to another service does not roll back, and a second delivery holds a connection of your pool while it waits for the first. Record a task instead, as above: a worker runs it, with its retries.

With Lucid, `trx` goes in the same places:

```ts
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { outboxInbox } from 'adonis-outbox/service'
import Invoice from '#models/invoice'

const markPaid = async (trx: TransactionClientContract, eventId: string, invoiceId: string) =>
  outboxInbox.processInTransaction(trx, {
    consumer: 'stripe',
    messageId: eventId,
    run: async () => {
      const invoice = await Invoice.findOrFail(invoiceId, { client: trx })

      await invoice.merge({ status: 'paid' }).save()
    },
  })

export const invoicePaid = async (eventId: string, invoiceId: string) =>
  db.transaction((trx) => markPaid(trx, eventId, invoiceId))
```

## Without a transaction

`process` is for work that writes nothing to Postgres, such as clearing a cache:

```ts
import { outboxInbox } from 'adonis-outbox/service'
import { cache } from '#services/cache'

export const pricesChanged = async (messageId: string) => {
  const { duplicate } = await outboxInbox.process({
    consumer: 'catalog.prices',
    messageId,
    run: () => cache.clear('prices'),
  })

  return duplicate ? 'already done' : 'done'
}
```

It files the message after `run` has succeeded, so this is at least once, not exactly once: `run` is called again if the process dies in between, and two deliveries that arrive together can both run. When the work must not be lost or doubled, use `processInTransaction` and record a task.

## Delete old messages

Nothing deletes them for you. Give it a kind with a `clock`:

```ts
// start/tasks.ts
import { defineTasks, lazyHandler } from 'adonis-outbox'

export const tasks = defineTasks()({
  'inbox.purge': {
    clock: { dailyAt: '03:00', timeZone: 'Europe/Paris' },
    handler: lazyHandler(() => import('#tasks/inbox/purge')),
  },
})
```

```ts
// app/tasks/inbox/purge.ts
import { taskDone } from 'adonis-outbox'
import { outboxInbox } from 'adonis-outbox/service'

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export default class PurgeInbox {
  async run() {
    await outboxInbox.purge({ processedBefore: new Date(Date.now() - RETENTION_MS) })

    return taskDone()
  }
}
```

A message delivered again after it was deleted runs again, so keep them longer than their sender can resend them. `purge` deletes 1,000 at a time, oldest first, each batch on its own, and returns how many it deleted. `batchSize`, or `options.purgeBatchSize` in `config/outbox.ts`, changes that.

## Add it to an app that already has the outbox

The inbox is one more table, `outbox_inbox`. An app that does not use it does not need it: everything else works without the table.

**Drizzle.** Export `inbox` with the other tables of `database/outbox_schema.ts`, then run `drizzle-kit generate` and `drizzle-kit migrate`. If you use `switches.database()`, keep its `switches` in the list.

```ts
// database/outbox_schema.ts
import { createOutboxSchema } from 'adonis-outbox/drizzle'

export const outboxSchema = createOutboxSchema()

export const { tasks, taskAttempts, taskWorkers, inbox, taskStateEnum, taskAttemptOutcomeEnum } =
  outboxSchema
```

**Lucid.** Call `createOutboxTables` in a new migration, with the options of the first one. It leaves the tables that exist as they are and adds the ones that are missing: this one, and `outbox_switch` if you do not have it, which stays empty until you use [`switches.database()`](./lucid.md#keep-the-switches-in-the-database). Do not call `dropOutboxTables` in its `down`: that would drop your tasks too.

```ts
import { BaseSchema } from '@adonisjs/lucid/schema'
import { createOutboxTables } from 'adonis-outbox/lucid'

export default class extends BaseSchema {
  async up() {
    await createOutboxTables(this.schema)
  }

  async down() {
    this.schema.dropTableIfExists('outbox_inbox')
  }
}
```

`tableNames: { inbox: '...' }` renames the table with both.

**A driver of your own.** Return an `inboxStore` next to the `adapter` in `drivers.custom`. Without one, the inbox throws `E_INBOX_NOT_CONFIGURED` when it is used, and nothing else changes.

## In your own classes

The container gives the inbox by its class, the same instance as `adonis-outbox/service`. `RegisteredOutboxInbox` knows the transaction of your config:

```ts
import { inject } from '@adonisjs/core'
import { OutboxInbox } from 'adonis-outbox'
import type { RegisteredTx } from 'adonis-outbox'

@inject()
export default class PaymentEvents {
  constructor(private readonly inbox: OutboxInbox<RegisteredTx>) {}

  async receive(tx: RegisteredTx, messageId: string, run: () => Promise<void>) {
    return this.inbox.processInTransaction(tx, { consumer: 'payments', messageId, run })
  }
}
```

## Without AdonisJS

Give `OutboxInbox` the store of your database library: `createDrizzleInboxStore({ db, schema })`, or `createLucidInboxStore({ db })` with the options of `createOutboxTables` beside `db`.

```ts
import { OutboxInbox } from 'adonis-outbox/core'
import { createDrizzleInboxStore } from 'adonis-outbox/drizzle'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'

export const inbox = new OutboxInbox({
  store: createDrizzleInboxStore({ db, schema: outboxSchema }),
})
```

## Testing

`drivers.memory()` has an inbox too, in the same memory as its tasks. Without AdonisJS, give both the same database:

```ts
import { createMemoryAdapter, createMemoryInboxStore, OutboxInbox } from 'adonis-outbox/core'

const adapter = createMemoryAdapter()
const store = createMemoryInboxStore(adapter.database)
const inbox = new OutboxInbox({ store })

const receive = async () =>
  adapter.transaction(async (tx) =>
    inbox.processInTransaction(tx, { consumer: 'stripe', messageId: 'evt_1', run: () => 'paid' }),
  )

console.log(await receive()) // { duplicate: false, value: 'paid' }
console.log(await receive()) // { duplicate: true }
console.log(store.messages()) // [{ consumer: 'stripe', messageId: 'evt_1', processedAt }]
```
