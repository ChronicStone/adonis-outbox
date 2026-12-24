# Inbox

A payment provider may resend a webhook if your server takes too long to respond. The invoice should still be marked paid once, and the customer should get one receipt.

The **inbox** records incoming event IDs. The **outbox** records the work those events trigger. Putting both in the payment transaction lets Postgres decide whether a retry should process the event or skip it.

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
    // Verify the signature before trusting the event ID.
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

    // Acknowledge duplicate deliveries so Stripe stops retrying.
    return response.noContent()
  }
}
```

Postgres commits the event ID, the invoice update and the receipt task together. If any write fails, a later delivery can safely try again.

| What happens                     | Result                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| First delivery                   | The inbox calls `run` and returns `{ duplicate: false, value }` with its result.              |
| Duplicate after commit           | The inbox skips `run` and returns `{ duplicate: true }`.                                      |
| Duplicate during processing      | The second transaction waits. If the first commits, the second returns `{ duplicate: true }`. |
| The first transaction rolls back | The next delivery can process the event.                                                      |

- Give each independent subscriber its own `consumer` name. A billing handler and an analytics handler can each process the same event.
- Use the same `messageId` for every delivery of that event. An empty ID raises `E_INBOX_INVALID_INPUT`.
- Pass the active transaction as `tx`. Passing `db`, `undefined` or `null` raises `E_OUTBOX_TRANSACTION_REQUIRED` before any SQL runs.

### Keep the transaction safe

- **Let errors propagate.** Catching an error inside `db.transaction` and returning normally can commit the event ID even though the work failed. The inbox would skip the next delivery.
- **Queue external calls.** Postgres can’t roll back an email or an HTTP request. A slow call also keeps a connection busy while duplicate deliveries wait. [Record a task](https://adonis-outbox.chronicstone.dev/core/recording) and let the worker handle [retries](https://adonis-outbox.chronicstone.dev/core/retries-and-waiting).

In Lucid, pass `trx` to the inbox and to each database operation.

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

For an operation that’s safe to repeat, such as clearing a cache, use `process` without a database transaction.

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

`process` saves the event ID after `run` succeeds. A crash between those steps can lead to another run, and concurrent deliveries can both start. Use `processInTransaction` and record a task if you need the writes and the event ID to commit together.

## Delete old messages

Keep inbox rows longer than the sender’s maximum redelivery window. After you delete an ID, the inbox treats a repeat delivery as a new event. Schedule cleanup with a [clock](https://adonis-outbox.chronicstone.dev/reliability/clocks).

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

`purge` deletes the oldest eligible rows first and returns the total deleted. Each batch commits separately. Change the default of 1,000 rows with `batchSize` or `options.purgeBatchSize` in `config/outbox.ts`.

## Add it to an app that already has the outbox

Check whether `outbox_inbox` already exists. Only the inbox needs this table, so older installations can add it when they start consuming messages.

**Drizzle.** Export `inbox` from `database/outbox_schema.ts` and apply a migration with `drizzle-kit generate` and `drizzle-kit migrate`.

```ts
// database/outbox_schema.ts
import { createOutboxSchema } from 'adonis-outbox/drizzle'

export const outboxSchema = createOutboxSchema()

export const { tasks, taskAttempts, taskWorkers, inbox, taskStateEnum, taskAttemptOutcomeEnum } =
  outboxSchema
```

**Lucid.** In a new migration, call `createOutboxTables` with your original options. It adds missing tables, including `outbox_switch`, and preserves existing ones. **Don’t call `dropOutboxTables` in `down`** because it would also delete the task tables.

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

Both drivers support `tableNames: { inbox: '...' }` for a custom table name.

**Custom drivers.** Return `inboxStore` alongside `adapter` in `drivers.custom`. Without it, calls to the inbox raise `E_INBOX_NOT_CONFIGURED`. Other outbox features still work.

## In your own classes

Inject `OutboxInbox` to use the same instance exported by `adonis-outbox/service`. The `RegisteredOutboxInbox` type includes your driver’s transaction type.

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

Create an inbox store with `createDrizzleInboxStore({ db, schema })` or `createLucidInboxStore({ db })`. For Lucid, include any options you passed to `createOutboxTables`.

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

With [`drivers.memory()`](https://adonis-outbox.chronicstone.dev/operations/testing), tasks and inbox entries share an in-memory database. Outside AdonisJS, pass both stores the same database so your test can roll back their changes together.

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
