# @adonis-outbox/core

The engine of [adonis-outbox](https://github.com/ChronicStone/adonis-outbox): a transactional outbox and a background worker on Postgres, without a framework or a database library.

**In an AdonisJS app, install [`adonis-outbox`](https://npmjs.com/package/adonis-outbox) instead.** It contains this package and sets it up. Use this one with [`@adonis-outbox/drizzle`](https://npmjs.com/package/@adonis-outbox/drizzle) or [`@adonis-outbox/lucid`](https://npmjs.com/package/@adonis-outbox/lucid), or to write an adapter of your own.

```sh
npm install @adonis-outbox/core
```

The in-memory adapter runs without a database, which suits unit tests:

```ts
import {
  createMemoryAdapter,
  defineTasks,
  OutboxService,
  OutboxWorker,
  taskDone,
  unchecked,
} from '@adonis-outbox/core'

const registry = defineTasks()({
  'invoice.send': {
    internal: true,
    payload: unchecked<{ invoiceId: string }>(),
    handler: async (task) => {
      console.log('Sending', task.payload.invoiceId)

      return taskDone()
    },
  },
})

const adapter = createMemoryAdapter()
const outbox = new OutboxService({ registry, adapter })
const worker = new OutboxWorker({ registry, adapter })

await outbox.recordStandalone({
  kind: 'invoice.send',
  key: 'inv_1',
  payload: { invoiceId: 'inv_1' },
  createdBy: 'readme',
})

// Runs what is due, then returns. `worker.start()` keeps polling instead.
await worker.processDue()
```

`pg` is only needed for the `LISTEN` connection of a worker that has a `listenUrl`. Requires Node.js 24.

- [Getting started](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/getting-started.md)
- [DeliveryRunner](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/delivery-runner.md), for e-mails and webhooks that must not leave twice
- [Inbox](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/inbox.md), for webhooks and messages that arrive twice
- [Observability](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/observability.md)

## License

MIT
