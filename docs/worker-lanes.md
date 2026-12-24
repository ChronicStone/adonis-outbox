# Worker lanes

A large site build can occupy a worker that would otherwise send invoices. By default, `node ace outbox:run` handles all task kinds. Assign builds to a separate lane to keep capacity available for email.

## A dedicated lane

A **lane** is a named worker configuration. Here, `sites` runs one build or check at a time. The `main` lane handles everything else and takes over site tasks when no `sites` worker is online.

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

| Lane option       | What it does                                                            |
| ----------------- | ----------------------------------------------------------------------- |
| `kinds`           | The only kinds this worker claims. Defaults to all of them.             |
| `exclude`         | Kinds this worker never claims.                                         |
| `concurrency`     | Maximum active tasks per worker. Defaults to `options.concurrency` (4). |
| `deferWhenOnline` | Task kinds reserved for another lane while that lane is online.         |

TypeScript checks the task names and Ace validates them at startup. Use `--only`, `--exclude`, `--concurrency` and `--defer=sites:site.build,site.check` to override individual lane settings.

Lanes decide which workers handle a task. A disabled [switch](./getting-started.md#hold-tasks-with-switches) pauses new claims across every lane.

## Failover

Each worker updates its name, lanes and last-seen timestamp in Postgres every 15 seconds (`workerPresenceMs`). Workers use that information to decide when to take over.

- While a `sites` worker is online, `main` skips `site.build` and `site.check`.
- During graceful shutdown, the worker removes its presence row before finishing its current tasks. The `main` worker can take over new tasks after its cached view expires (`switchCacheMs`, five seconds by default).
- After a crash, the row becomes stale after `workerStaleMs` (one minute by default). The next refresh lets `main` take over.

Use `exclude` if a worker should never run a particular kind. Those tasks wait until an eligible worker comes online.

Check the health of the builds lane with `outbox.workerOnline({ lane: 'sites' })`.

## Claimed kinds and known kinds

The `kinds` option limits which tasks a worker can claim. Each worker still loads the full registry for shared maintenance.

- It creates missing [standing tasks](https://adonis-outbox.chronicstone.dev/reliability/clocks).
- It [reclaims tasks](https://adonis-outbox.chronicstone.dev/reliability/fencing-and-leases#when-a-worker-dies) with expired leases across all lanes.
- It samples the queue for backlog metrics.

For example, a `main` worker can reclaim a build after the builder crashes. It may also call the build handler’s `abandon` method if the task has exhausted its retries.

## Serial keys

To prevent two builds for one site from running together, use `site:<id>` as the `serialKey`. Postgres enforces the limit with a partial unique index. Workers can still build other sites in parallel.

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

Set a default `serialKey` in the task definition or override it when recording a task. Pass `serialKey: null` to remove the restriction. A task waiting for a retry releases the key, so another task may run first.

## Standing clocks

A `clock` schedules a recurring task. The worker reuses the same row after each run. A unique index keeps the schedule from being created twice, even if several workers start together.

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

- `every` measures time from the end of each run. `dailyAt` and `monthlyOn` use local time and follow daylight saving changes.
- Recurring tasks keep retrying after errors. The next attempt is due within an hour by default, or at the next scheduled run if that comes first.
- To pause a recurring task, disable its [switch](./getting-started.md#hold-tasks-with-switches). Attempting to cancel it raises `E_TASK_STANDING_CANCEL`.
- Use `taskAgain({ at })` to override the next run time once.

Schedule `purgeSettled` to remove closed tasks. The defaults keep failures for 180 days and other closed tasks for 30 days. Standing tasks never close, so [clean up their attempts separately](https://adonis-outbox.chronicstone.dev/reliability/clocks#delete-old-tasks-every-day).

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
