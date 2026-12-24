---
'adonis-outbox': minor
---

A kind can say what its tasks work on: `'account.sync': { subject: 'account', ... }`. The id of the subject is the key of the task, so a record no longer repeats `subject: { type: 'account', id: accountId }`. A record that gives its own `subject` keeps it.

`runAt` accepts `null`, which means now. The `key` of `withoutOpenTask` is read as text, so a uuid column is given as it is: `key: invoices.id` instead of ``sql`${invoices.id}::text` ``.

`createdBy` can be left out: it is `system`, or `reconcile` for what `recordMissing` records. Code that reads record inputs, such as a wrapper or a `taskRecordChannel` subscriber, now sees `createdBy` as optional and `runAt` as nullable.

When one batch names the same work twice, the task keeps the `createdBy` and `subject` the later record leaves out.
