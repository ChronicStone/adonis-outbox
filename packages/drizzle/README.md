# @adonis-outbox/drizzle

The Drizzle schema, adapter, delivery store, inbox store and switch store of [adonis-outbox](https://github.com/ChronicStone/adonis-outbox), a transactional outbox and background worker on Postgres.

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
export const {
  tasks,
  taskAttempts,
  taskWorkers,
  inbox,
  switches,
  taskStateEnum,
  taskAttemptOutcomeEnum,
} = outboxSchema

const registry = defineTasks()({
  'cache.clear': { handler: async () => taskDone() },
})

const adapter = createDrizzleAdapter({ db, schema: outboxSchema })

export const outbox = new OutboxService({ registry, adapter })
export const worker = new OutboxWorker({ registry, adapter })
```

## Switches

A switch that is off holds the tasks of its kinds until it is on again. `createDrizzleSwitchStore` keeps what operators said of each one in the `switches` table, so the declarations above become:

```ts
import {
  DEFAULT_OUTBOX_OPTIONS,
  defineSwitches,
  defineTasks,
  OutboxService,
  OutboxSwitches,
  OutboxWorker,
  SWITCHES_NOTIFY_PAYLOAD,
  taskDone,
} from 'adonis-outbox/core'
import { createDrizzleSwitchStore } from 'adonis-outbox/drizzle'

const catalog = defineSwitches({ mailer: { description: 'Every e-mail' } })

const registry = defineTasks(catalog)({
  'mail.send': { switch: 'mailer', handler: async () => taskDone() },
  'cache.clear': { switch: false, handler: async () => taskDone() },
})

export const outboxSwitches = new OutboxSwitches({
  ...catalog,
  registry,
  store: createDrizzleSwitchStore({ db, schema: outboxSchema }),
  // Wakes the workers that have a `listenUrl`. The others notice at their next read.
  notify: () =>
    adapter.notify(DEFAULT_OUTBOX_OPTIONS.notifyChannel, undefined, SWITCHES_NOTIFY_PAYLOAD),
})

export const outbox = new OutboxService({ registry, adapter, switches: outboxSwitches })
export const worker = new OutboxWorker({ registry, adapter, switches: outboxSwitches })

await outboxSwitches.disable('mailer', { reason: 'The provider is down.' })
```

An application without switches can leave `switches` out of its schema file: the table is then never created.

Inside this repository, `@adonis-outbox/drizzle/types` holds the types that do not need `drizzle-orm`: the root of `adonis-outbox` only uses those.

- [Use it with Drizzle](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/drizzle.md)
- [Inbox](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/inbox.md), for webhooks and messages that arrive twice
- [Use an existing task table](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/existing-schema.md)

## License

MIT
