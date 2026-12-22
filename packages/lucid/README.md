# @adonis-outbox/lucid

The Lucid and Knex adapter, migrations, delivery store and inbox store of [adonis-outbox](https://github.com/ChronicStone/adonis-outbox), a transactional outbox and background worker on Postgres.

It is a private package of this repository, built into [`adonis-outbox`](https://npmjs.com/package/adonis-outbox). Install that one, and import from `adonis-outbox/lucid`.

```sh
npm install adonis-outbox knex pg
```

```ts
import { defineTasks, OutboxService, OutboxWorker, taskDone } from 'adonis-outbox/core'
import { createLucidAdapter, createOutboxTables } from 'adonis-outbox/lucid'
import knex from 'knex'

const db = knex({ client: 'pg', connection: process.env.DATABASE_URL })

// Once, in a migration.
await createOutboxTables(db)

const registry = defineTasks()({
  'cache.clear': { internal: true, handler: async () => taskDone() },
})

const adapter = createLucidAdapter({ db })

export const outbox = new OutboxService({ registry, adapter })
export const worker = new OutboxWorker({ registry, adapter })
```

`db` can also be the Lucid `db` service, or one of its connections.

- [Use it with Lucid](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/lucid.md)
- [Inbox](https://github.com/ChronicStone/adonis-outbox/blob/main/docs/inbox.md), for webhooks and messages that arrive twice

## License

MIT
