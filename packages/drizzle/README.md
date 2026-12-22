# @adonis-outbox/drizzle

The Drizzle schema, adapter, delivery store and inbox store of [adonis-outbox](https://github.com/ChronicStone/adonis-outbox), a transactional outbox and background worker on Postgres.

It is a private package of this repository, built into [`adonis-outbox`](https://npmjs.com/package/adonis-outbox). Install that one, and import from `adonis-outbox/drizzle`.

```sh
npm install adonis-outbox drizzle-orm pg
```

```ts
import { defineTasks, OutboxService, OutboxWorker, taskDone } from 'adonis-outbox/core'
import { createDrizzleAdapter, createOutboxSchema } from 'adonis-outbox/drizzle'
import { drizzle } from 'drizzle-orm/node-postgres'

const db = drizzle(process.env.DATABASE_URL ?? '')

export const outboxSchema = createOutboxSchema()

// drizzle-kit only creates what a schema file exports.
export const { tasks, taskAttempts, taskWorkers, inbox, taskStateEnum, taskAttemptOutcomeEnum } =
  outboxSchema

const registry = defineTasks()({
  'cache.clear': { internal: true, handler: async () => taskDone() },
})

const adapter = createDrizzleAdapter({ db, schema: outboxSchema })

export const outbox = new OutboxService({ registry, adapter })
export const worker = new OutboxWorker({ registry, adapter })
```

Inside this repository, `@adonis-outbox/drizzle/types` holds the types that do not need `drizzle-orm`: the root of `adonis-outbox` only uses those.

- [Use it with Drizzle](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/drizzle.md)
- [Inbox](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/inbox.md), for webhooks and messages that arrive twice
- [Use an existing task table](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/existing-schema.md)

## License

MIT
