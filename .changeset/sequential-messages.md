---
'adonis-outbox': minor
---

`DeliveryRunner` can send several messages for a delivery without a recipient table. Set `sequentialMessages: true` on the runner, or on `outbox.createDeliveryRunner`, when your own row keeps track of whom it reached, for example in a JSON column.

The messages leave one at a time. Each one files its progress in `sent`, in the transaction of the sent mark, and the delivery closes after the last. A retry sends only what `plan` still returns. Once one message is uncertain, the delivery ends as `FAILED` with `DELIVERY_UNCERTAIN`, whatever happened to the others.

Without the option nothing changes: such a plan is still refused with `E_DELIVERY_INVALID_PLAN` before anything leaves.
