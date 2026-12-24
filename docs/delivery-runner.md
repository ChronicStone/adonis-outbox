# DeliveryRunner

Your email provider accepts an invoice, but the connection drops before you get a response. Retrying could send a second copy. Treating every timeout as success could leave the customer without an invoice.

`DeliveryRunner` records the status of each message in your database. Before contacting the provider, it writes `DELIVERY_UNCERTAIN`. It clears that marker when it saves proof of success. If the worker crashes between those writes, the next attempt can see that the message needs review.

## What one run does

1. **Claim the delivery.** Lock the row, set it to `PROCESSING` and assign a token with an expiry time.
2. **Plan the messages.** Determine who still needs a message outside the claim transaction.
3. **Mark the next message** as `DELIVERY_UNCERTAIN` before making the request.
4. **Send the message** without holding a database transaction open.
5. **Record success.** Save the sent status and your `sent(tx)` writes in one transaction.
6. **Close the delivery** as `SENT`, `SKIPPED` or `FAILED` if the claim still belongs to this run. For a single message, the runner closes the delivery in step 5 so a crash can’t separate the two updates.

If `send` throws, `mayHaveLeft(error)` defaults to `true`. Return `false` **only when you know the provider rejected the request**. That makes the message eligible for a retry. A timeout alone isn’t proof of rejection.

## The table

Store deliveries in an application table with the columns below. You can omit `skippedAt` and `plannedAt` and add any fields your app needs.

```ts
// database/invoice_emails.ts
import { DELIVERY_STATUSES } from 'adonis-outbox'
import { integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { invoices } from '#database/schema'

const timestamptz = () => timestamp({ withTimezone: true })

export const deliveryStatusEnum = pgEnum('delivery_status', DELIVERY_STATUSES)

export const invoiceEmails = pgTable('invoice_email', {
  id: uuid().defaultRandom().primaryKey(),
  invoiceId: uuid()
    .notNull()
    .references(() => invoices.id),
  recipient: text().notNull(),

  status: deliveryStatusEnum().notNull().default('PLANNED'),
  attemptCount: integer().notNull().default(0),
  claimToken: uuid(),
  claimedAt: timestamptz(),
  claimExpiresAt: timestamptz(),
  lastError: text(),
  sentAt: timestamptz(),
  skippedAt: timestamptz(),
  updatedAt: timestamptz().notNull().defaultNow(),
})
```

If you include `plannedAt`, the runner waits until that timestamp. A row with `plannedAt: null` remains unscheduled.

## The runner

```ts
// app/services/invoice_emails.ts
import { DELIVERY_STATUSES } from 'adonis-outbox'
import type { DrizzleDeliveryDefinition } from 'adonis-outbox/drizzle'
import outbox from 'adonis-outbox/service'
import { invoiceEmails } from '#database/invoice_emails'
import { MailRefusedError } from '#services/mail_provider'

export const invoiceEmailDefinition = {
  taskKind: 'invoice.send',
  table: invoiceEmails,
  statuses: DELIVERY_STATUSES,
} satisfies DrizzleDeliveryDefinition<typeof invoiceEmails>

export const invoiceEmailRunner = outbox.createDeliveryRunner({
  name: 'invoice.send',
  definition: invoiceEmailDefinition,
  // The provider explicitly rejected the request.
  mayHaveLeft: (error) => !(error instanceof MailRefusedError),
})
```

The configured driver stores delivery state alongside your tasks. Map the values in your status column with `statuses` and use `satisfies` to check them. If `status` has another purpose, name the delivery column `deliveryStatus`. See the [Lucid example](./lucid.md#deliveries) for string-based mappings.

Import the runner from a handler or controller after the app boots. The `outbox` service isn’t available during provider registration.

## The handler

This version of `invoice.send` expects `{ deliveryId }`. Create the delivery row alongside the invoice and use that delivery ID as the task key. See the [complete recording transaction](https://adonis-outbox.chronicstone.dev/reliability/delivery-runner#queue-the-delivery).

```ts
// app/tasks/invoice/send.ts
import { deliveryTaskOutcome } from 'adonis-outbox'
import type { OutboxTaskOf, RegisteredTx, TaskHandlerOf, TaskRunContext } from 'adonis-outbox'
import { eq } from 'drizzle-orm'
import { invoiceEmails } from '#database/invoice_emails'
import { invoices } from '#database/schema'
import { db } from '#services/db'
import { invoiceEmailRunner } from '#services/invoice_emails'
import { sendMail } from '#services/mail_provider'

type Task = OutboxTaskOf<'invoice.send'>

export default class SendInvoice implements TaskHandlerOf<'invoice.send'> {
  async run(task: Task, { signal }: TaskRunContext) {
    const { deliveryId } = task.payload

    const run = await invoiceEmailRunner.run({
      id: deliveryId,
      signal,
      plan: async () => {
        const [email] = await db
          .select()
          .from(invoiceEmails)
          .where(eq(invoiceEmails.id, deliveryId))

        if (!email) {
          return { skipped: 1, reason: 'NO_EMAIL' }
        }

        return {
          messages: [
            {
              recipient: email.recipient,
              prepare: async () => ({
                send: () => sendMail({ to: email.recipient, subject: 'Your invoice' }),
                // Commit this update with the sent status.
                sent: (tx) =>
                  tx
                    .update(invoices)
                    .set({ status: 'sent', sentAt: new Date() })
                    .where(eq(invoices.id, email.invoiceId)),
              }),
            },
          ],
        }
      },
    })

    return deliveryTaskOutcome(run)
  }

  /** Reset the delivery to PLANNED when an operator requeues its task. */
  async requeue(task: Task, tx: RegisteredTx) {
    await invoiceEmailRunner.reset({ id: task.payload.deliveryId, tx })
  }
}
```

By default, a delivery without a [recipient table](#one-delivery-many-people) can send one message. A plan with more messages raises `E_DELIVERY_INVALID_PLAN` before the first send. If you already store progress in a JSON column, see [several messages in one row](#several-messages-in-one-row).

`prepare` runs before the runner marks a message as uncertain. Return `null` if the recipient should no longer receive it. Otherwise return `send` and `sent`, plus an optional `refused` callback to undo preparation if the provider rejects the message.

## How delivery status affects retries

Use `deliveryTaskOutcome(run)` to translate the delivery result into a worker outcome.

| What happened                              | Delivery                       | Task                                         |
| ------------------------------------------ | ------------------------------ | -------------------------------------------- |
| Sent                                       | `SENT`                         | `DONE`                                       |
| The run stopped after partial progress     | `PLANNED`                      | Runs again immediately without using a retry |
| The plan skipped it                        | `SKIPPED`                      | `DONE`                                       |
| Preparing failed, or the provider refused  | `FAILED`                       | Retried, code `DELIVERY_FAILED`              |
| The provider may have accepted the message | `FAILED`, `DELIVERY_UNCERTAIN` | `FAILED`, code `DELIVERY_UNCERTAIN`          |
| The worker died after the mark             | `FAILED`, `DELIVERY_UNCERTAIN` | `FAILED` once the claim has expired          |
| Planned for later, or held by another run  | unchanged                      | Waits, reason `DELIVERY_HELD`                |
| Already sent                               | unchanged                      | `SKIPPED`, reason `NOT_PENDING`              |

If the claim expires or the task stops, `run.remaining` counts messages the runner hasn’t attempted. If the run made no progress, it uses a retry. This prevents a slow plan from restarting forever without surfacing a failure.

During an outage, pause new sends with the provider’s [switch](./getting-started.md#hold-tasks-with-switches). A switch controls worker claims. Calling the runner directly bypasses it.

**Check the provider’s records before requeueing an uncertain delivery.** If the provider accepted the message, reconcile your records and skip the resend. If it confirms it never received the request, an operator can safely requeue the task.

```ts
import outbox from 'adonis-outbox/service'

export const sendAgain = async (taskId: string, operatorId: string) =>
  outbox.requeue({ taskId, actorId: operatorId, reason: 'The provider never received it' })
```

[`outbox.requeue`](https://adonis-outbox.chronicstone.dev/operations/operator-actions) calls the handler’s `requeue` method, which calls `reset` in the same transaction. `reset` preserves sent and skipped messages and any delivery another run is still processing.

## One delivery, many people

For a mailing list, store one row per recipient. The runner can retry confirmed failures without resending successful messages or retrying uncertain ones.

```ts
import { DELIVERY_RECIPIENT_STATUSES, DELIVERY_STATUSES } from 'adonis-outbox'
import outbox from 'adonis-outbox/service'
import { surveys, surveyPeople } from '#database/surveys'

export const surveyRunner = outbox.createDeliveryRunner({
  name: 'survey.send',
  options: { deliveryClaimLeaseMs: 300_000, deliveryConcurrency: 5 },
  definition: {
    taskKind: 'survey.send',
    table: surveys,
    statuses: DELIVERY_STATUSES,
    recipients: { table: surveyPeople, statuses: DELIVERY_RECIPIENT_STATUSES },
  },
})
```

Include `id`, `deliveryId`, `status`, `attemptCount`, `lastError`, `sentAt` and `updatedAt` on the recipient table. `plan` receives the outstanding recipient IDs. Every message must include a `recipientId` or the runner raises `E_DELIVERY_INVALID_PLAN` before sending anything.

Skipping a delivery doesn’t resolve earlier uncertainty. If a recipient is still marked uncertain, the delivery closes as `FAILED` with `DELIVERY_UNCERTAIN`.

## Several messages in one row

If you store a small list of recipients on the delivery itself, set `sequentialMessages: true`. The runner sends one message at a time and your code tracks progress on the delivery row.

```ts
// app/services/follow_up_emails.ts
import { DELIVERY_STATUSES } from 'adonis-outbox'
import outbox from 'adonis-outbox/service'
import { eq, sql } from 'drizzle-orm'
import { followUpEmails } from '#database/follow_up_emails'
import { db } from '#services/db'
import { sendMail } from '#services/mail_provider'

export const followUpRunner = outbox.createDeliveryRunner({
  name: 'follow-up.send',
  sequentialMessages: true,
  definition: { taskKind: 'follow-up.send', table: followUpEmails, statuses: DELIVERY_STATUSES },
})

export const sendFollowUp = async (id: string, signal: AbortSignal) =>
  followUpRunner.run({
    id,
    signal,
    plan: async () => {
      const [email] = await db.select().from(followUpEmails).where(eq(followUpEmails.id, id))

      if (!email) {
        return { skipped: 1, reason: 'NO_EMAIL' }
      }

      return {
        messages: email.recipients
          // Skip recipients recorded by a previous run.
          .filter((address) => !email.reached.includes(address))
          .map((address) => ({
            recipient: address,
            prepare: async () => ({
              send: () => sendMail({ to: address, subject: 'Following up' }),
              // Save this recipient in the same transaction as the sent status.
              sent: (tx) =>
                tx
                  .update(followUpEmails)
                  .set({
                    reached: sql`${followUpEmails.reached} || ${JSON.stringify([address])}::jsonb`,
                  })
                  .where(eq(followUpEmails.id, id)),
            }),
          })),
      }
    },
  })
```

**Save each success in `sent` and exclude it from the next `plan`.** The runner has no individual recipient IDs to compare. Append to the column in SQL as shown above. A list in memory can retain an update even if its transaction rolls back.

- The messages share one lease and run in sequence regardless of `deliveryConcurrency`. If the lease expires, the next attempt can resume from saved progress.
- The delivery stays `PROCESSING` until the last message completes.
- A confirmed rejection lets the remaining sends continue. The run ends as `FAILED` and the retry picks up the missing messages.
- An uncertain send also lets the current run continue, but the delivery closes with `DELIVERY_UNCERTAIN`. Automatic retries stop. A manual requeue includes every unrecorded message, including the uncertain one.

Use a recipient table if you need to retry confirmed failures while someone investigates an uncertain send.

## Options

| Option                 | Default   | What it does                                                                         |
| ---------------------- | --------- | ------------------------------------------------------------------------------------ |
| `deliveryClaimLeaseMs` | 2 minutes | Time a run can hold a delivery. Allow enough time for your slowest send.             |
| `deliveryConcurrency`  | 4         | Concurrent sends per run with a recipient table. Other deliveries send sequentially. |

Each runner inherits `options` and `telemetry` from your outbox config. Values you pass to `outbox.createDeliveryRunner` override those defaults.

## What every runner shares

Set `delivery` in `config/outbox.ts` to share the same callbacks across runners. You can supply an object or a function that receives the application.

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import { MailRefusedError } from '#services/mail_provider'
import { tasks } from '#start/tasks'

export const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema }),
  tasks,
  delivery: {
    mayHaveLeft: (error) => !(error instanceof MailRefusedError),
    onMessageSent: ({ definition, name, receipt, recipient }) => {
      console.log(name, definition?.subjectType, recipient, receipt)
    },
  },
})
```

To distinguish runners in a shared `onMessageSent` callback, inspect `name` or `definition`. A Drizzle definition can include a `subjectType` for your callback to read. The runner itself ignores that field.

## A store of your own

If deliveries live in another database, pass a `store` instead of a `definition`. Use `createDrizzleDeliveryStore` or `createLucidDeliveryStore` with that database client. The callback then receives no `definition`. Constructing `new DeliveryRunner({ store })` directly also bypasses the app’s configured defaults.

For `drivers.custom`, implement `createDeliveryStore(definition)` if you want to pass definitions. Otherwise the runner raises `E_DELIVERY_STORE_NOT_CONFIGURED`.

## Find deliveries without a task

Use the Drizzle condition `untaskedDelivery` to find pending deliveries with no matching task, such as rows imported from another system.

```ts
import { untaskedDelivery } from 'adonis-outbox/drizzle'
import outbox from 'adonis-outbox/service'
import { invoiceEmails } from '#database/invoice_emails'
import { tasks } from '#database/outbox_schema'
import { db } from '#services/db'
import { invoiceEmailDefinition } from '#services/invoice_emails'

export const recordMissingEmails = async () =>
  outbox.recordMissing(async (limit) => {
    const missing = await db
      .select({ id: invoiceEmails.id })
      .from(invoiceEmails)
      .where(untaskedDelivery({ tasks, definition: invoiceEmailDefinition }))
      .limit(limit)

    return missing.map(({ id }) => ({
      kind: 'invoice.send' as const,
      key: id,
      payload: { deliveryId: id },
    }))
  })
```

The helper looks for a task whose `key` matches the delivery ID. Failed deliveries stay out of the results so an operator can review them.
