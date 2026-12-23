# DeliveryRunner

A task can run more than once. For most work that is fine, but an e-mail or a webhook that left cannot be taken back. `DeliveryRunner` keeps the state of each message in a table of yours, so a message whose fate is unknown is never sent again by itself.

The hard case is a send that timed out. The provider may have accepted the message or not, and retrying may send it twice. The runner marks the message `DELIVERY_UNCERTAIN` **before** calling the provider and clears the mark once it is recorded as sent. If the worker dies in between, the mark is still there and says so.

## What one run does

1. **Claim** the delivery row under a lock: `PROCESSING`, with a claim token and an expiry.
2. **Plan** the messages, outside any transaction.
3. **Mark** the message `DELIVERY_UNCERTAIN`.
4. **Send** it, outside any transaction.
5. **Record** it as sent, in one transaction with your own `sent(tx)` writes.
6. **Close** the delivery as `SENT`, `SKIPPED` or `FAILED`, only if this run still holds the claim. A delivery that is a single message closes as `SENT` in the transaction of step 5, so no crash can separate the two.

When the send throws, `mayHaveLeft(error)` decides. It answers `true` unless you say otherwise, and the message then stays uncertain. Return `false` only for an error that proves the provider refused the message: it is then tried again.

## The table

The runner needs these columns. `skippedAt` and `plannedAt` are optional, and the table can have any others.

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

With a `plannedAt` column, a delivery waits for that time, and one whose `plannedAt` is null is not sent.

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
  // The provider answered, and its answer was no: nothing left.
  mayHaveLeft: (error) => !(error instanceof MailRefusedError),
})
```

The driver of your outbox keeps the delivery in its own database, so a requeue resets it with its task. `statuses` maps the names your table uses, and `satisfies` checks them against its column. If your `status` column means something else, name the column of the delivery `deliveryStatus`. With Lucid, pass [a Lucid definition](./lucid.md#deliveries).

`outbox` exists once the app has booted, so import such a file from a handler or a controller, not from a provider.

## The handler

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
                // Commits with the sent mark.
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

  /** Puts the failed or uncertain delivery back to `PLANNED`, with the task. */
  async requeue(task: Task, tx: RegisteredTx) {
    await invoiceEmailRunner.reset({ id: task.payload.deliveryId, tx })
  }
}
```

Without a [recipient table](#one-delivery-many-people), a delivery is one message. A plan with more throws `E_DELIVERY_INVALID_PLAN` before anything leaves, because one row cannot say which of them were sent. If your row can say it, for example in a JSON column, see [several messages in one row](#several-messages-in-one-row).

`prepare` runs before the mark. It returns `null` when this person should no longer get the message. Besides `send` and `sent`, it can return `refused`, which undoes what preparing changed when the provider refused the message.

Insert the delivery row and record its task in the same transaction as the invoice.

## What the task ends up as

`deliveryTaskOutcome(run)` turns the run into a task outcome:

| What happened                             | Delivery                       | Task                                |
| ----------------------------------------- | ------------------------------ | ----------------------------------- |
| Sent                                      | `SENT`                         | `DONE`                              |
| The run ended before the last message     | `PLANNED`                      | Runs again now, without a retry     |
| The plan skipped it                       | `SKIPPED`                      | `DONE`                              |
| Preparing failed, or the provider refused | `FAILED`                       | Retried, code `DELIVERY_FAILED`     |
| The send failed and may have left         | `FAILED`, `DELIVERY_UNCERTAIN` | `FAILED`, code `DELIVERY_UNCERTAIN` |
| The worker died after the mark            | `FAILED`, `DELIVERY_UNCERTAIN` | `FAILED` once the claim has expired |
| Planned for later, or held by another run | unchanged                      | Waits, reason `DELIVERY_HELD`       |
| Already sent                              | unchanged                      | `SKIPPED`, reason `NOT_PENDING`     |

A run ends early when its claim expires or its task is stopped. The messages it never tried are counted in `run.remaining`, not in `run.failed`. If it reached nobody at all, the task spends a retry, so that a plan that is always too slow ends up as a failure someone sees.

When the provider is down, disable the [switch](./getting-started.md#hold-tasks-with-switches) of the kind: its deliveries then wait as `PLANNED` instead of ending as `FAILED`.

An uncertain delivery needs a person. They check with the provider, then either ignore the task or requeue it:

```ts
import outbox from 'adonis-outbox/service'

export const sendAgain = async (taskId: string, operatorId: string) =>
  outbox.requeue({ taskId, actorId: operatorId, reason: 'The provider never received it' })
```

`requeue` calls the handler's `requeue`, which calls `reset`, all in one transaction. `reset` leaves alone what was sent, what was skipped, and what another run is sending now.

## One delivery, many people

Give the definition a recipient table to keep one row per person. Each person then has their own mark, so one uncertain address does not hold back the others, and a retry only reaches the people still to reach.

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

The recipient table needs `id`, `deliveryId`, `status`, `attemptCount`, `lastError`, `sentAt` and `updatedAt`. `plan` receives the ids still to reach, and each message must name its `recipientId`: a plan where one does not throws `E_DELIVERY_INVALID_PLAN` before anything leaves.

A plan that skips the delivery leaves the uncertain people as they are. The delivery then closes as `FAILED`, `DELIVERY_UNCERTAIN`, not as `SKIPPED`.

## Several messages in one row

Some deliveries reach a few people and keep them in a column of their own row, without a recipient table. Set `sequentialMessages` on the runner, and a plan can have more than one message:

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
          // Whoever an earlier run reached is left out.
          .filter((address) => !email.reached.includes(address))
          .map((address) => ({
            recipient: address,
            prepare: async () => ({
              send: () => sendMail({ to: address, subject: 'Following up' }),
              // Files this person as reached, in the transaction of the sent mark.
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

The runner cannot tell these messages apart, so two things are up to you. `sent` must file each message, and `plan` must leave out the ones already filed. Otherwise a retry sends them again. In `sent`, add to the column in SQL, as above: a list kept in memory may include a message whose transaction was rolled back.

- **They leave one at a time**, whatever `deliveryConcurrency` says. All of them share the lease of one run. When it ends first, the next run carries on.
- **The delivery stays `PROCESSING`** until the last message, then closes once.
- **A refused message** does not stop the others. The delivery closes as `FAILED`, and the retry sends only what is missing.
- **An uncertain message** does not stop the others either, but the delivery closes as `FAILED`, `DELIVERY_UNCERTAIN`. Nothing more leaves until an operator requeues it, not even a refused message. The requeue sends every message that is not filed, so the uncertain one too.

Choose a recipient table when a delivery reaches many people, or when one uncertain address must not hold back the retries of the others.

## Options

| Option                 | Default   | What it does                                                                                                      |
| ---------------------- | --------- | ----------------------------------------------------------------------------------------------------------------- |
| `deliveryClaimLeaseMs` | 2 minutes | How long a run holds its delivery. Past it, the run starts no new message. Keep it longer than your slowest send. |
| `deliveryConcurrency`  | 4         | Messages sent at once with a recipient table. Without one, they always leave one at a time.                       |

A runner of `outbox.createDeliveryRunner` has the `options` and the `telemetry` of your config. What you pass to it wins.

## What every runner shares

`delivery`, in `config/outbox.ts`, says once what your runners do, unless one says otherwise. It takes an object, or a function of the application:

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

`onMessageSent` gets the `name` of the runner, `deliveryId`, `recipientId`, `recipient`, the `receipt` of the provider, and the `definition`. A Drizzle definition can have a `subjectType` for it to read: the runner itself does not.

## A store of your own

`outbox.createDeliveryRunner` also takes a `store` in place of the `definition`, for a delivery that lives elsewhere. `createDrizzleDeliveryStore` and `createLucidDeliveryStore` build one from a `db`. `onMessageSent` then gets no `definition`. `new DeliveryRunner({ store })` makes the same runner with nothing of your config.

With `drivers.custom`, give the driver a `createDeliveryStore(definition)`. Without one, a `definition` is refused with `E_DELIVERY_STORE_NOT_CONFIGURED`.

## Find deliveries without a task

`untaskedDelivery` is a condition for deliveries still to send whose task is missing, for example rows imported by hand:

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
      createdBy: 'reconcile',
    }))
  })
```

It matches a task whose `key` is the id of the delivery. A failed delivery is left out, because it waits for an operator.
