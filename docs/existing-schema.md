# Use an existing task table

This guide follows an app that already has a Drizzle schema and a worker. It maps the existing tables to adonis-outbox, then shows how to replace the worker without losing queued work.

The example uses `task` for the queue, `task_attempt` for run history and `task_worker` for worker presence. Compare your schema with the [Drizzle definitions](https://adonis-outbox.chronicstone.dev/database/drizzle) before starting. Built-in fields use camelCase, so a column named `run_at` needs a migration to `"runAt"`. Coordinate any rename with code that still reads the old name.

The repository’s [schema compatibility test](https://github.com/ChronicStone/adonis-outbox/blob/main/packages/drizzle/tests/custom_schema.test.ts) creates these tables from SQL and checks the resulting schema and indexes against the definitions below.

## 1. Install

```sh
bun add adonis-outbox
```

Register the provider and commands manually in `adonisrc.ts`. This avoids generating a second set of schema files for tables you already have.

```ts
import { defineConfig } from '@adonisjs/core/app'

export default defineConfig({
  commands: [() => import('adonis-outbox/commands')],
  providers: [() => import('adonis-outbox/provider')],
})
```

## 2. Describe the tables

Replace the original definitions with a mapping to the same tables. Keep the existing export names so the rest of the app can keep its imports.

```ts
// database/outbox_schema.ts
import { createOutboxSchema } from 'adonis-outbox/drizzle'
import { sql } from 'drizzle-orm'
import { boolean, index, text, uuid } from 'drizzle-orm/pg-core'
import { organizations, sites, users } from '#database/schema'

export const outboxSchema = createOutboxSchema({
  tableNames: { tasks: 'task', attempts: 'task_attempt', workers: 'task_worker' },
  enumNames: { state: 'task_state', outcome: 'task_attempt_outcome' },
  idDefault: sql`uuidv7()`,
  extraTaskColumns: {
    orgId: uuid().references(() => organizations.id, { onDelete: 'set null' }),
    siteId: uuid().references(() => sites.id, { onDelete: 'set null' }),
    notifyUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
  extraTaskIndexes: (table) => [
    index('task_org_created_idx').on(table.orgId, table.createdAt),
    index('task_site_created_idx').on(table.siteId, table.createdAt),
    // Page through changes by timestamp, then ID.
    index('task_updated_id_text_idx').on(table.updatedAt, sql`(${table.id}::text)`),
  ],
  actorColumnName: 'actorUserId',
  extraAttemptColumns: {
    actorUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
  extraWorkerColumns: {
    // Keep this column for older workers until step 7.
    builder: boolean().notNull().default(false),
  },
})

export const { tasks, taskAttempts, taskWorkers, taskStateEnum, taskAttemptOutcomeEnum } =
  outboxSchema
```

- The example leaves `inbox` and `switches` out of the exports. Add `inbox` to process [incoming messages](./inbox.md) or `switches` to [store overrides in Postgres](#move-them-to-the-database).
- Match `idDefault` to your existing ID generator. The example uses Postgres 18’s `uuidv7()`.
- Set `actorColumnName` to the existing operator ID column. Use `extraAttemptColumns` to preserve its foreign key. Setting only the adapter’s `actorColumn` leaves `actorId` in the schema, so Drizzle Kit may try to create an extra column.
- Match the generated index names, such as `task_due_idx` and `task_live_key_unique`. Rename equivalent indexes to avoid maintaining duplicates.

Run `drizzle-kit generate` and inspect the SQL before applying it. If the migration drops data or changes a column unexpectedly, correct the schema mapping and regenerate.

## 3. Turn a worker flag into lanes

In this app a `builder` flag identifies workers that can build sites. New workers announce a list of [lanes](https://adonis-outbox.chronicstone.dev/reliability/worker-lanes) instead. Keep both representations in sync while the two versions coexist. Drizzle Kit generates the first statement. Add the rest to the same migration.

```sql
ALTER TABLE "task_worker" ADD COLUMN "lanes" text[] DEFAULT '{}'::text[] NOT NULL;

CREATE FUNCTION task_worker_sync_lanes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF 'builds' = ANY (NEW.lanes) THEN
    NEW.builder := true;
  ELSIF NEW.builder THEN
    NEW.lanes := array_append(NEW.lanes, 'builds');
  END IF;

  RETURN NEW;
END
$$;

CREATE TRIGGER task_worker_sync_lanes BEFORE INSERT OR UPDATE ON "task_worker"
  FOR EACH ROW EXECUTE FUNCTION task_worker_sync_lanes();

UPDATE "task_worker" SET "lanes" = '{builds}' WHERE "builder";
```

The trigger lets new workers recognize an old builder in the `builds` lane and lets old workers recognize a new builder through the flag. Without it, a general worker might start a build even though a dedicated worker is online.

Deploy this migration while the old workers are running. If your workers have no equivalent flag, you only need the new column.

## 4. Declare the switches and the tasks

Declare your existing feature flags as switches so old and new workers use the same controls during deployment.

```ts
// start/switches.ts
import { defineSwitches } from 'adonis-outbox'

export const switches = defineSwitches({
  mailer: { description: 'All outgoing email' },
  builds: { description: 'Every site build' },
})
```

```ts
// start/tasks.ts
import { defineTasks, lazyHandler, unchecked } from 'adonis-outbox'
import type { InferDrizzleTransaction, InferOutboxExtraColumns } from 'adonis-outbox/drizzle'
import type { outboxSchema } from '#database/outbox_schema'
import type { db } from '#services/db'
import { switches } from '#start/switches'

export const tasks = defineTasks<
  typeof switches,
  InferDrizzleTransaction<typeof db>,
  InferOutboxExtraColumns<typeof outboxSchema>
>(switches)({
  'invoice.send': {
    switch: 'mailer',
    payload: unchecked<{ invoiceId: string }>(),
    handler: lazyHandler(() => import('#tasks/invoice/send')),
  },
  'site.publish': {
    switch: 'builds',
    payload: unchecked<{ siteId: string }>(),
    handler: lazyHandler(() => import('#tasks/site/publish')),
  },
  'search.index': {
    // Run even when integrations are paused.
    switch: false,
    // Serialize builds unless a task overrides the key.
    serialKey: 'search',
    payload: unchecked<{ siteId: string }>(),
    handler: lazyHandler(() => import('#tasks/search/index_site')),
  },
})
```

- If you don’t use feature flags, pass `never` as the catalog type and omit `switch` from the task definitions.
- Use `unchecked<T>()` only if you trust the stored payloads. It supplies types without runtime validation. Add a schema once you’ve verified that the queued rows match it.
- Use `InferOutboxExtraColumns` to expose your application columns to inline handlers.
- Wrap class imports with [`lazyHandler`](https://adonis-outbox.chronicstone.dev/core/tasks#lazyhandler) to avoid circular types and make `requeue` and `abandon` available before the first run.

## 5. Configure the engine

```ts
// config/outbox.ts
import { defineConfig, drivers } from 'adonis-outbox'
import type { InferOutboxConfig } from 'adonis-outbox'
import { outboxSchema } from '#database/outbox_schema'
import { db } from '#services/db'
import env from '#start/env'
import { switches } from '#start/switches'
import { tasks } from '#start/tasks'

const outboxConfig = defineConfig({
  driver: drivers.drizzle({
    db,
    schema: outboxSchema,
    listenUrl: env.get('DATABASE_URL'),
    conflictMergeColumns: ['notifyUserId'],
  }),
  tasks,
  switches: switches.custom(() => import('#services/outbox_switch_store')),
  options: {
    notifyChannel: 'app_tasks',
    listenApplicationName: 'app-worker-listen',
    overviewTimeZone: 'Europe/Paris',
    stickyPayloadKeys: ['accepted', 'refused', 'writeStarted'],
  },
  lanes: {
    builds: { kinds: ['site.publish'], concurrency: 1 },
    main: { deferWhenOnline: [{ lane: 'builds', kinds: ['site.publish'] }] },
  },
})

export default outboxConfig

declare module 'adonis-outbox' {
  interface OutboxRegistry extends InferOutboxConfig<typeof outboxConfig> {}
}
```

- Set `notifyChannel` to the channel your old workers use. Otherwise each version has to wait for its next poll to discover work recorded by the other.
- Keep `listenApplicationName` consistent if your monitoring identifies workers by name in `pg_stat_activity`.
- Preserve any payload fields that must survive a merge with `stickyPayloadKeys`. Your list replaces the defaults, so include `accepted` and `refused` alongside application markers such as `writeStarted`.
- List the custom columns a merge may update in `conflictMergeColumns`. Here a new `notifyUserId` replaces the old value only when supplied.

Compare your worker’s retry delays, lease, heartbeat, concurrency and retention settings with the [package defaults](https://github.com/ChronicStone/adonis-outbox/blob/main/packages/core/src/constants.ts).

### Keep your own switches

Use `switches.custom` to load a store that reads the existing flags. The AdonisJS container builds the class and injects its dependencies.

```ts
// app/services/outbox_switch_store.ts
import { inject } from '@adonisjs/core'
import type { SwitchStore } from 'adonis-outbox'
import FeatureFlags from '#services/feature_flags'

@inject()
export default class OutboxSwitchStore implements SwitchStore {
  readonly source = 'feature flags'

  constructor(private readonly features: FeatureFlags) {}

  async read(keys: readonly string[]) {
    // Read the enabled keys from your feature flag service.
    const enabled = await this.features.enabledKeys()

    return new Map(keys.map((key) => [key, enabled.has(key)]))
  }
}
```

- Return `true`, `false` or `'default'` for every key requested by `read`. Missing keys count as unavailable.
- Set `source` to identify this store in `node ace outbox:switches`. The default label is `custom`.
- Importing the class lazily lets the config load without depending on the types of its injected services.
- The store must finish loading before the outbox starts. Importing `adonis-outbox/service` or resolving the outbox from inside the store would create a startup cycle.

After your app changes a flag, call `refresh()` to notify listening workers. Other workers refresh when their cache expires after five seconds by default.

```ts
// app/controllers/feature_flags_controller.ts
import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { outboxSwitches } from 'adonis-outbox/service'
import FeatureFlags from '#services/feature_flags'

@inject()
export default class FeatureFlagsController {
  constructor(private readonly features: FeatureFlags) {}

  async update({ params, request, response }: HttpContext) {
    await this.features.set(params.key, request.input('enabled') === true)
    await outboxSwitches.refresh()

    return response.noContent()
  }
}
```

By default your admin page remains responsible for writes. To allow changes through `outboxSwitches.disable` and Ace as well, implement `WritableSwitchStore` and pass `{ writable: true }` to `switches.custom`.

### Move them to the database

To replace your existing flag store with the built-in switch table, migrate the overrides before changing the worker config.

1. **Create the table.** Export `switches` from `database/outbox_schema.ts` and generate a migration. Set `tableNames: { switches: 'task_switch' }` if you need a custom name.

   ```sql
   CREATE TABLE "outbox_switch" (
     "key" text PRIMARY KEY,
     "enabled" boolean,
     "until" timestamp with time zone,
     "reason" text NOT NULL,
     "actorId" text,
     "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
     "revision" uuid DEFAULT gen_random_uuid() NOT NULL
   );
   ```

2. **Copy existing overrides.** This example assumes every switch defaults to enabled, so only disabled flags need a row.

   ```sql
   INSERT INTO "outbox_switch" ("key", "enabled", "reason") VALUES ('builds', false, 'Copied from the feature flags');
   ```

3. **Switch backends.** Apply the migration before deploying `switches: switches.database()` in `config/outbox.ts`. With the default outage policy, workers pause affected tasks if they can’t read the table.

## 6. Replace the calls

| What your app does                          | With `adonis-outbox`                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| Insert a task in a transaction              | `outbox.recordIn(tx, task)`                                                 |
| Insert many                                 | `outbox.recordMany(tasks, { tx })`                                          |
| Wake what waits for an organization         | `outbox.release({ kind, extraFilters: { orgId } }, { tx })`                 |
| Retry, cancel or dismiss from a back office | `outbox.requeue`, `cancel` or `ignore`, with `actorId`                      |
| Check the lease before an external write    | `context.fence()` in a handler                                              |
| Stop a kind of work for a while             | `outboxSwitches.disable`, or your own flags and `outboxSwitches.refresh()`  |
| Notify people when a task fails             | The `onSettledInTx` and `onReclaimedInTx` [hooks](./observability.md#hooks) |
| List and search tasks                       | Your own queries, on the same `tasks` table                                 |

Authorize each operator action in your app before calling the service.

Use constructor injection when your service needs the configured outbox instance.

```ts
// app/services/invoice_service.ts
import { inject } from '@adonisjs/core'
import { OutboxService } from 'adonis-outbox'
import type {
  OutboxRecordInput,
  RegisteredExtraInput,
  RegisteredTaskRow,
  RegisteredTasks,
  RegisteredTx,
} from 'adonis-outbox'

@inject()
export default class InvoiceService {
  constructor(
    private readonly outbox: OutboxService<
      RegisteredTasks,
      RegisteredTaskRow,
      RegisteredTx,
      RegisteredExtraInput
    >,
  ) {}

  async send(tx: RegisteredTx, invoice: { id: string; orgId: string }) {
    const task: OutboxRecordInput<'invoice.send'> = {
      kind: 'invoice.send',
      key: invoice.id,
      payload: { invoiceId: invoice.id },
      createdBy: 'invoices',
      orgId: invoice.orgId,
    }

    return this.outbox.recordIn(tx, task)
  }
}
```

### Backfills

A serial key may make sense for live updates but slow down an import of thousands of independent records. Pass `serialKey: null` to let workers process those records concurrently.

```ts
import outbox from 'adonis-outbox/service'

export const indexEverySite = async (siteIds: string[]) =>
  outbox.recordMany(
    siteIds.map((siteId) => ({
      kind: 'search.index' as const,
      key: siteId,
      payload: { siteId },
      serialKey: null,
      createdBy: 'backfill',
    })),
  )
```

Only remove the key if concurrent writes are safe and the provider can handle the extra requests.

### The worker command

If your deployment expects an existing command name, keep it by extending the package command.

```ts
// commands/jobs_work.ts
import { flags } from '@adonisjs/core/ace'
import OutboxRun from 'adonis-outbox/commands/outbox_run'

export default class JobsWork extends OutboxRun {
  static override commandName = 'jobs:work'

  @flags.boolean({ description: 'Run only the site builds' })
  declare builder: boolean

  override async run() {
    this.lane ??= this.builder ? 'builds' : 'main'

    await super.run()
  }
}
```

### Deliveries

Move email and webhook tables to [`DeliveryRunner`](https://adonis-outbox.chronicstone.dev/reliability/delivery-runner) one at a time. Make sure operators know how to investigate `DELIVERY_UNCERTAIN`. An ambiguous send now waits for review before anyone retries it.

## 7. Roll it out

1. **Apply the compatibility migration** from step 3 while the old workers are still running.
2. **Deploy the application and workers.** Only overlap versions if both agree on claim tokens, lease renewal, task states and settlement rules. Otherwise drain and stop the old workers before starting the new ones.
3. **Verify the rollout.** Run `node ace outbox:status` to check worker presence, due and paused tasks, switches and failures.

A [clock](https://adonis-outbox.chronicstone.dev/reliability/clocks) uses the task kind as its key. Retire any older schedule that uses a different key before enabling the new one, or both may run.

While the compatibility trigger is in place, the old workers can still read `builder` if you need to roll back.

After all old workers have stopped and the rollback window has closed, remove the compatibility trigger and legacy column. Remove `extraWorkerColumns` from the schema at the same time.

```sql
DROP TRIGGER task_worker_sync_lanes ON "task_worker";
DROP FUNCTION task_worker_sync_lanes();
ALTER TABLE "task_worker" DROP COLUMN "builder";
```
