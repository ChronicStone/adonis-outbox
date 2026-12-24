# Worker lanes

One `node ace outbox:run` runs every kind of task. Lanes give some kinds a worker of their own, for example builds that need a lot of memory and must run one at a time.

## A dedicated lane

A lane is a named worker profile in `config/outbox.ts`:

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({ db, schema: outboxSchema }),
  tasks,
  lanes: {
    sites: { kinds: ['site.build', 'site.check'], concurrency: 1 },
    main: { deferWhenOnline: [{ lane: 'sites', kinds: ['site.build', 'site.check'] }] },
  },
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

```sh
node ace outbox:run --lane=sites     # builds only, one at a time
node ace outbox:run --lane=main      # everything, and the builds while no builder is online
```

| Lane option       | What it does                                                          |
| ----------------- | --------------------------------------------------------------------- |
| `kinds`           | The only kinds this worker claims. Defaults to all of them.           |
| `exclude`         | Kinds this worker never claims.                                       |
| `concurrency`     | Tasks it runs at once. Defaults to `options.concurrency`, which is 4. |
| `deferWhenOnline` | Kinds it leaves to the workers of another lane while one is online.   |

Kinds are checked by the compiler in the config, and by the command when it starts. `--only`, `--exclude`, `--concurrency` and `--defer=sites:site.build,site.check` replace the matching option of the lane, or do without one.

A lane says which worker runs a kind. A [switch](./getting-started.md#hold-tasks-with-switches) says whether any of them does: while it is off, no lane claims its kinds.

## Failover

Every worker writes its name, its lanes and the time in the worker table every 15 seconds. `deferWhenOnline` reads that table.

- While a `sites` worker is online, `main` leaves it the two kinds.
- When it stops cleanly, it removes its row first, then finishes what it is running. `main` takes the kinds over within about five seconds, the time it trusts what it last read.
- When it dies, its row goes stale after a minute, and `main` takes over then.

`exclude` is for kinds the other workers must never run, even with nobody else to do it. Those wait in the queue.

`outbox.workerOnline({ lane: 'sites' })` tells a health check whether a lane is up.

## Claimed kinds and known kinds

`kinds` only limits what a worker **claims**. Every worker knows the whole registry and does the shared work for all of it:

- it makes sure each kind with a `clock` has its standing task
- it takes back tasks whose worker died, whatever their kind
- it samples the backlog for the gauges

So a `main` worker puts a build back in the queue when the builder crashed, and runs its `abandon` if that was the last retry.

## Serial keys

Tasks with the same `serialKey` never run at the same time, on any worker. A partial unique index enforces it, so it holds even when two workers claim at the same instant. When one of them ends, its worker looks for the next one at once, without waiting for the next poll.

```ts
import outbox from 'adonis-outbox/service'

export const rebuildSite = async (siteId: string, userId: string) =>
  outbox.recordStandalone({
    kind: 'site.build',
    key: siteId,
    payload: { siteId },
    serialKey: `site:${siteId}`,
    createdBy: `user:${userId}`,
  })
```

Set `serialKey` in the task definition to serialize a whole kind, for example one that calls an API with a limit of one request at a time. A record can replace it, or opt out with `serialKey: null`.

## Standing clocks

A kind with a `clock` has one standing task that is queued again after each run. There is no cron and no leader to elect: the unique index keeps one standing task however many workers run.

```ts
// start/tasks.ts
import { defineTasks, lazyHandler } from 'adonis-outbox'
import { z } from 'zod'

const site = z.object({ siteId: z.uuid() })

export const tasks = defineTasks()({
  'site.build': {
    payload: site,
    handler: lazyHandler(() => import('#tasks/site/build')),
  },
  'site.check': {
    payload: site,
    handler: lazyHandler(() => import('#tasks/site/check')),
  },
  'rates.refresh': {
    clock: { every: 15 * 60_000 },
    handler: lazyHandler(() => import('#tasks/rates/refresh')),
  },
  'outbox.purge': {
    clock: { dailyAt: '04:00', timeZone: 'Europe/Paris' },
    handler: lazyHandler(() => import('#tasks/outbox/purge')),
  },
})
```

- `every` counts from the end of the last run. `dailyAt`, and `monthlyOn` with `at`, are a local time that follows daylight saving.
- A standing task never ends as `FAILED`. It retries along the ladder, at most an hour apart, and no later than its next run.
- A standing task cannot be cancelled. Give its kind a [switch](./getting-started.md#hold-tasks-with-switches), and disable that instead.
- `taskAgain({ at })` picks the next run itself, once.

The engine never deletes tasks by itself. This handler keeps 30 days of finished tasks and 180 days of failed ones, the defaults:

```ts
// app/tasks/outbox/purge.ts
import { taskDone } from 'adonis-outbox'
import type { TaskHandlerOf } from 'adonis-outbox'
import outbox from 'adonis-outbox/service'

export default class PurgeOutbox implements TaskHandlerOf<'outbox.purge'> {
  async run() {
    return taskDone(await outbox.purgeSettled())
  }
}
```
