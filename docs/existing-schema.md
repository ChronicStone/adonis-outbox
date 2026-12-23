# Use an existing task table

Your app may already have its own task table in Postgres, with a worker written by hand. This guide puts `adonis-outbox` on those tables: they keep their names, their rows, and the columns and foreign keys you added.

It takes a `task` table with one attempt per run in `task_attempt` and one row per worker in `task_worker`. If a column of yours has another name than the engine's, rename it first. The [Drizzle guide](./drizzle.md) has every schema option.

A test in this repository creates such tables with their own SQL, describes them with the schema below, and checks that both are the same down to each index: [`custom_schema.test.ts`](../packages/drizzle/tests/custom_schema.test.ts).

## 1. Install

```sh
bun add adonis-outbox
```

Register it in `adonisrc.ts` by hand. `node ace configure` would add the files of a new app.

```ts
import { defineConfig } from '@adonisjs/core/app'

export default defineConfig({
  commands: [() => import('adonis-outbox/commands')],
  providers: [() => import('adonis-outbox/provider')],
})
```

## 2. Describe the tables

Replace your own table definitions with this one, and keep exporting the names your app imports.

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
    // For a reader that pages through what changed, by time then id.
    index('task_updated_id_text_idx').on(table.updatedAt, sql`(${table.id}::text)`),
  ],
  actorColumnName: 'actorUserId',
  extraAttemptColumns: {
    actorUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
  extraWorkerColumns: {
    // Only the old workers read it. Dropped in step 7.
    builder: boolean().notNull().default(false),
  },
})

export const { tasks, taskAttempts, taskWorkers, taskStateEnum, taskAttemptOutcomeEnum } =
  outboxSchema
```

- `inbox`, the table of [`OutboxInbox`](./inbox.md), and `switches`, the one of `switches.database()`, are left out of the exports here, so drizzle-kit does not create them. Nothing else needs them. Export each the day you use it.
- `idDefault` keeps your ids as they are. `uuidv7()` is built into Postgres 18.
- `actorColumnName` names the column of the operator, and `extraAttemptColumns` gives it its foreign key. The adapter also has an `actorColumn` option, for a schema you cannot change. It leaves a default `actorId` column in the Drizzle table, which drizzle-kit would then want to create.
- Index names start with the name of their table: `task_due_idx`, `task_live_key_unique`. Rename an index of yours that does the same job instead of keeping both.

Then run `drizzle-kit generate` and read the migration. It should only add what your tables lack. If it drops or changes a column, correct the schema, not the database.

## 3. Turn a worker flag into lanes

Workers announce a list of [lanes](./worker-lanes.md). An app with one special worker often has a boolean in its place, here `builder`. The generated migration adds `lanes`, which is the first statement here. Add the others to it by hand, to keep both columns in step while old and new workers run side by side:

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

An old builder then counts as online for the new workers that defer to the `builds` lane, and a new one for the old workers that read the flag. Without the trigger, neither side sees the other's builder, and a general worker may take a build it should have left alone.

Old workers do not mind the new column, so this migration can ship ahead of the rest. If you have no such flag, only the first statement applies.

## 4. Declare the switches and the tasks

If feature flags of yours already stop some kinds of work, declare them as switches, under the same names:

```ts
// start/switches.ts
import { defineSwitches } from 'adonis-outbox'

export const switches = defineSwitches({
  mailer: { description: 'Every e-mail' },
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
    // Nothing holds it.
    switch: false,
    // One at a time, unless a record says otherwise.
    serialKey: 'search',
    payload: unchecked<{ siteId: string }>(),
    handler: lazyHandler(() => import('#tasks/search/index_site')),
  },
})
```

- Without feature flags, leave the switches out: `defineTasks<never, Transaction, Columns>()`, and no `switch` on any kind.
- `unchecked<T>()` types a payload without checking it, so the rows already in the queue keep running. Replace it with a real schema once the queue only holds payloads that match.
- `InferOutboxExtraColumns` gives your own columns to handlers written in the registry.
- `lazyHandler` lets a handler class be typed from this registry, with `TaskHandlerOf<'invoice.send'>`. It also marks the function as a loader. Without the mark, the engine reads the source of the function: it recognises a bare `() => import(...)`, and what Vite, Bun, esbuild, TypeScript, Babel and SWC make of one. A build that drops sources, such as `bun build --compile --aot --no-compile-function-source`, leaves nothing to read, and the `requeue` and `abandon` of an unmarked loader are then skipped until the process has run it once.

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

- `notifyChannel` takes the channel your app already notifies. With another one, a task recorded by the old version waits for the next poll of the new workers, a second later, and the other way round.
- `listenApplicationName` is what `pg_stat_activity` shows for the `LISTEN` connection of a worker, if your monitoring looks for a name.
- `stickyPayloadKeys` lists the payload keys that a task keeps when a new record merges into it. The default is `accepted` and `refused`, the marks of `outbox.accept()` and `refuse()`. Your list replaces it, so repeat both and add the marks your handlers write themselves, here `writeStarted`.
- `conflictMergeColumns` lists your columns that a record merged into a live task may change. Here a new `notifyUserId` replaces the old one, and a missing one does not.

Check the [defaults](../packages/core/src/constants.ts) against your own worker too: retry ladder, lease, heartbeat, concurrency, retention.

### Keep your own switches

`switches.custom` loads a class of yours, which the container builds:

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
    // A method of your own service: the names of the flags that are on.
    const enabled = await this.features.enabledKeys()

    return new Map(keys.map((key) => [key, enabled.has(key)]))
  }
}
```

- `read` answers for every key it is given, with `true`, `false` or `'default'`. A key it leaves out counts as unavailable, and its tasks are held.
- `source` is what `node ace outbox:switches` shows. Left out, it is `custom`.
- The class is loaded when the app boots, and the config does not read its types. So it can use services that are typed by the outbox: TypeScript sees no circle, and there is no return type to write by hand.
- While the app builds it, the outbox waits for it. Neither the store nor what it injects may import `adonis-outbox/service`, or ask the container for the outbox.

A worker trusts what it read for five seconds. To have a flag count at once, call `refresh()` after your app changed it. It wakes the workers that have a `listenUrl`:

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

The switches are read-only for the outbox: your app goes on changing them its own way. To change them with `outboxSwitches.disable` and `node ace outbox:switch:disable` too, implement `WritableSwitchStore` and say so in the config, with `switches.custom(() => import('#services/outbox_switch_store'), { writable: true })`. Its `write(key, change)` stores the change and returns the record as it is now. When `change.ifRevision` is given and is not the current `revision`, it throws an `OutboxError` with the code `E_SWITCH_CONFLICT`. The check and the write must be one atomic step. The workers are then told by themselves, without `refresh()`.

### Move them to the database

You can also leave your flags for the table of the package, now or later:

1. Add `switches` to the exports of `database/outbox_schema.ts`, then generate and run the migration. It only creates `outbox_switch`. `tableNames: { switches: 'task_switch' }` gives it another name.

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

2. Copy the flags that are off. A switch without a row follows its default, which is on:

   ```sql
   INSERT INTO "outbox_switch" ("key", "enabled", "reason") VALUES ('builds', false, 'Copied from the feature flags');
   ```

3. Write `switches: switches.database()` in `config/outbox.ts`, and deploy. Ship the migration first: without the table, the switches cannot be read, and every kind that has one is held.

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

The operator methods do not check who calls them. Keep your authorization in front of each one.

A service can ask for the outbox by its class instead of importing it:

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

A kind with a `serialKey` runs one task at a time. That is right for daily work, and slow for a backfill of thousands. `serialKey: null` takes the tasks of the backfill out of the line:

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

Only do it when the tasks may run side by side. A limit of the provider still applies to them.

### The worker command

To keep the command your deployment runs, give its name to the package's own:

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

If you send e-mails or webhooks from a table of yours, move them one table at a time to [`DeliveryRunner`](./delivery-runner.md). This changes a behavior: a message that may have left is not sent again by itself. It waits for an operator, with the code `DELIVERY_UNCERTAIN`.

## 7. Roll it out

1. Ship the migration of step 3.
2. Deploy the app and its workers. Old and new workers can share the queue as long as the old ones claim with `FOR UPDATE SKIP LOCKED` and check a claim token when they settle.
3. Run `node ace outbox:status`: whether a worker is online, what is due or held, the switches and the failures.

A kind with a `clock` keeps its kind as its key. If your own recurring tasks use another key, end them, or each will run twice.

To go back, deploy the previous version. It ignores `lanes`.

Once no old worker runs, drop what the rollout needed, and remove `extraWorkerColumns` from the schema:

```sql
DROP TRIGGER task_worker_sync_lanes ON "task_worker";
DROP FUNCTION task_worker_sync_lanes();
ALTER TABLE "task_worker" DROP COLUMN "builder";
```
