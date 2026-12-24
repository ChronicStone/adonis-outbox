# RFC 0001: `adonis-outbox` Architecture Contract

- **Status:** Accepted
- **Date:** 2026-12-22
- **Repository:** `ChronicStone/adonis-outbox`

## 1. Motivation

Postgres-backed applications frequently outgrow Redis-based background queues because:

1. **Atomicity gap:** dispatching a job to Redis after a database commit can lose work on crash, requiring recovery loops and dispatch deduplication IDs.
2. **Visibility gap:** operators need SQL-queryable state, attempt history, wait reasons, and backlog metrics without gluing together a separate job dashboard.
3. **Safety gap:** multi-replica workers without fencing tokens can let a stalled worker overwrite a reclaimed task or double-send external side effects (e-mails, webhooks, provider writes).
4. **Operational control gap:** integrations need circuit-breaker switches (hold queued work without dropping it), per-resource serialization, standing clocks without cron, dedicated worker lanes, and atomic domain-state reset on operator requeue.

`adonis-outbox` is a Postgres transactional outbox and fenced background task engine, as a modular TypeScript monorepo for AdonisJS v7 and the broader Node/Bun/Postgres ecosystem. It must also run on the task tables an application already has, without losing a column, an index or a row.

## 2. Monorepo & Package Boundaries

```text
adonis-outbox/
├── packages/
│   ├── core/        # @adonis-outbox/core    — Framework-agnostic Postgres outbox engine
│   ├── drizzle/     # @adonis-outbox/drizzle — Extensible Drizzle ORM schema, adapter, DeliveryStore, InboxStore & SwitchStore
│   ├── lucid/       # @adonis-outbox/lucid   — AdonisJS Lucid / Knex adapter, DDL, DeliveryStore, InboxStore & SwitchStore
│   └── adonis/      # adonis-outbox          — The published package: the three above + native AdonisJS v7 provider & Ace commands
├── docs/            # Guides (getting started, Drizzle, Lucid, DeliveryRunner, inbox, worker lanes, observability, existing tables)
├── playground/      # Runnable end-to-end example
└── rfcs/            # Architecture RFCs
```

Only `adonis-outbox` is published to npm. `core`, `drizzle` and `lucid` are private workspace packages (`"private": true`): they keep the boundaries and their own tests, and the build of `adonis-outbox` contains them.

### Dependency Direction

```mermaid
flowchart TD
  adonis["adonis-outbox (packages/adonis)"]
  drizzle["@adonis-outbox/drizzle (packages/drizzle)"]
  lucid["@adonis-outbox/lucid (packages/lucid)"]
  core["@adonis-outbox/core (packages/core)"]

  adonis --> core
  adonis --> drizzle
  adonis --> lucid
  drizzle --> core
  lucid --> core
```

- **`@adonis-outbox/core`** has zero dependency on Drizzle, Lucid, Knex, or AdonisJS. It depends only on types-only `@standard-schema/spec`, standard Node APIs (`node:crypto`, `node:net`, `node:timers/promises`, `node:diagnostics_channel`), and an optional `pg` peer (for `LISTEN`/`NOTIFY`).
- **`@adonis-outbox/drizzle`** depends on `@adonis-outbox/core` and `drizzle-orm` (peer) + `pg` (peer). `@adonis-outbox/drizzle/types` holds the public types that do not import `drizzle-orm`. The root of `adonis-outbox` only uses those, so an application on Lucid type-checks without `drizzle-orm`, even with `skipLibCheck: false`.
- **`@adonis-outbox/lucid`** depends on `@adonis-outbox/core` and `knex` / `@adonisjs/lucid` (optional peers).
- **`adonis-outbox`** is the only package to install (`bun add adonis-outbox` / `node ace add adonis-outbox`), and the AdonisJS v7 entry point. The three others are its `devDependencies`, and its build contains them: nothing in `build` imports `@adonis-outbox/*`. Its only dependency is the types-only `@standard-schema/spec`, and AdonisJS, Lucid, Knex, Drizzle, `pg` and OpenTelemetry are optional peers. It exposes official AdonisJS v7 entrypoints (`./constants`, `./provider`, `./service`, `./commands`, `./otel`, `configure.ts` + `stubs/`), and the `./core`, `./drizzle`, and `./lucid` subpaths.
- **The build of `adonis-outbox`** keeps one file per module, shared by every subpath, so an `OutboxError` thrown by `adonis-outbox/lucid` is an `instanceof` the one of `adonis-outbox/core`. Only the declarations behind `adonis-outbox/drizzle` import `drizzle-orm`.

## 3. Core Engine Contract (`@adonis-outbox/core`)

### 3.1 States, Outcomes, and Constants

`constants.ts` imports nothing. It is published as `adonis-outbox/constants`, so a browser bundle can use it without the `node:` modules of the engine.

- **`TASK_STATES`**: `QUEUED`, `RUNNING`, `DONE`, `SKIPPED`, `FAILED`, `CANCELLED`.
- **`TASK_ATTEMPT_OUTCOMES`**: `DONE`, `AGAIN`, `RETRY`, `WAIT`, `SKIP`, `FAIL`, `LEASE_LOST`, `REQUEUED`, `CANCELLED`.
- **`TASK_OPERATOR_CODES`**: `OPERATOR_REQUEUE`, `OPERATOR_RUN_NOW`, `OPERATOR_CANCEL`, `OPERATOR_IGNORE`.
- **`TASK_PROGRESS_PHASES`**: `RUNNING`, `QUEUED`, `SCHEDULED`, `WAITING`.
- **Canonical outcome constructors**: `taskDone(result?)`, `taskAgain({ at, result? })`, `taskRetry({ code, error?, result? })`, `taskWait({ reason, until })`, `taskSkip(reason)`, `taskFail({ code, error? })`, plus `taskEventOutcome(outcome)` (`'succeeded' | 'skipped' | 'failed'`).

### 3.2 Strict Typed Task Registry, Circuit Breakers & Standard Schema v1

The switch contract is progressive. An application without switches declares nothing. As soon as it has some, every kind names the one that can hold it, or says with `false` that none does:

```ts
export type TaskSwitchContract<TSwitch extends string = never> = [TSwitch] extends [never]
  ? { switch?: undefined }
  : { switch: TSwitch | false }
```

```ts
// No switches: `switch` is refused.
export const tasks = defineTasks()({
  'invoice.send': { handler: sendInvoice },
})

// A catalog: `switch` is required, and only takes its keys or `false`.
export const switches = defineSwitches({
  mailer: { description: 'Every e-mail' },
  crm: { default: 'disabled' },
})

export const tasks = defineTasks(switches)({
  'invoice.send': { switch: 'mailer', handler: sendInvoice },
  'tasks.purge': { switch: false, handler: purge },
})
```

- `defineSwitches(definitions)` returns a `SwitchCatalog`: `{ definitions }`, each with an optional `default` (`'enabled'` unless given) and `description`. It says nothing of where the state is kept (3.10).
- Once a catalog exists, a kind with external side effects cannot be registered without a decision on its circuit breaker.
- TypeScript infers all type arguments or none, so with a transaction and extra columns the catalog is named too: `defineTasks<typeof switches, Tx, Extra>(switches)`, or `defineTasks<never, Tx, Extra>()` without one.
- The engine checks the registry again when it is built: a kind that names a switch throws `E_SWITCHES_NOT_CONFIGURED` without `switches`, and `E_SWITCH_UNKNOWN` when they do not define it.

```ts
export type TaskClock =
  | { every: number }
  | { dailyAt: string; timeZone: string }
  | { monthlyOn: number; at: string; timeZone: string }
```

`defineTask` and `defineTasks` accept **Standard Schema v1** (`StandardSchemaV1<Input, Output>`) for both `payload` and `result` — compatible natively with **VineJS v4** (`vine.create(...)`), **Zod v4** (`z.object(...)`), **Valibot v1**, **ArkType**, or the built-in zero-overhead pass-through helper `unchecked<T>()`:

- At `recordIn` / `recordStandalone` / `recordMany`: `payload` is typed as `StandardSchemaV1.InferInput<TPayload>`, validated **before** touching Postgres (throwing `OutboxValidationError` with `.issues`, never poisoning a transaction), and persisted as validated `Output`. The output is validated once more, as the worker will read it: a schema that changes its own output (`n => n * 100`), and a value `jsonb` cannot hold (a `BigInt`, a null byte), are refused with `OutboxValidationError`.
- Inside `handler.run(task, ctx)`: `task.payload` is typed as `StandardSchemaV1.InferOutput<TPayload>` (validated on read without colliding with internal sticky keys like `accepted`/`refused`), and `taskDone(...)` / `taskAgain(...)` / `taskRetry(...)` type-check `result` against `StandardSchemaV1.InferInput<TResult>`.
- Inside `onSettledInTx` / `onSettled`: `task.payload` and `task.result` are typed as their validated `Output` types; the return value of `onSettledInTx` flows directly as typed `txResult` into `onSettled`.
- Supports both lazy class modules `() => Promise<{ default: TaskHandlerConstructor }>` (resolved via pluggable `HandlerResolver`, e.g., AdonisJS `app.container.make`) and direct handler objects / functions. `markLazyHandler(loader)` tags a loader with `Symbol.for('adonis-outbox.lazy-handler')`, so `requeue` and `abandon` find it without reading its source, which some builds drop (`bun build --aot --no-compile-function-source`). An unmarked function is a loader only when its source is a function without parameters that loads a module and does nothing else: `import(...)`, what Vite makes of it in tests, or what bundlers and CommonJS builds do (`Promise.resolve().then(() => exports_mail)`). Any other one is a handler, and `requeue` and `abandon` never call it.
- Built-in `node:diagnostics_channel` tracing channels (`adonis_outbox.task.record`, `adonis_outbox.task.execute`, `adonis_outbox.task.settle`, `adonis_outbox.task.reclaim`, `adonis_outbox.delivery.run`, `adonis_outbox.inbox.process`, `adonis_outbox.switch.change`) plus `createMemoryAdapter()`, `createMemoryDeliveryStore()`, `createMemoryInboxStore()` and `createMemorySwitchStore()` for fast unit testing.

### 3.3 Handler Lifecycle Contract

```ts
export interface TaskHandler<TTask = OutboxTask, TTx = any, TResult = any> {
  run: (task: TTask, context: TaskRunContext) => Promise<TaskOutcome<TResult>>
  abandon?: (task: TTask) => Promise<void>
  requeue?: (task: TTask, tx: TTx) => Promise<void>
}
```

- `context` provides `{ signal: AbortSignal, fence: () => Promise<void>, workerId: string }`.
- `requeue(task, tx)` executes **inside the same database transaction** as the task requeue so domain rows (deliveries, webhooks, emails) reset atomically with the task row.
- `abandon(task)` executes **after commit** when a task permanently transitions to `FAILED` (including via exhausted `LEASE_LOST`) or `CANCELLED`.

### 3.4 Settlement State Machine (`settleTask`)

Pure, deterministic state transitions, but for the random part `retryJitter` gives to retry delays:

| Outcome | Standing clock? | `dirty === true`? | Resulting state |
| :--- | :--- | :--- | :--- |
| `DONE` / `AGAIN` | No | Yes | `QUEUED` at `now`, `attempts = 0`, `consecutiveFailures = 0`, `dirty = false`, `lastOkAt = now` |
| `DONE` | No | No | `DONE`, `settledAt = now`, `lastOkAt = now` |
| `AGAIN` | No | No | `QUEUED` at `outcome.at`, `attempts = 0`, `consecutiveFailures = 0`, `lastOkAt = now` |
| `DONE` / `AGAIN` / `SKIP` | Yes | Any | `QUEUED` at `dirty ? now : (AGAIN ? outcome.at : nextClockRun)`, `attempts = 0`, `consecutiveFailures = 0` |
| `WAIT` | Any | Any | `QUEUED` at `dirty ? now : outcome.until`, `waitReason = outcome.reason`, `dirty = false` (**never increments `attempts`**) |
| `SKIP` | No | Yes | `QUEUED` at `now`, `attempts = 0`, `dirty = false` |
| `SKIP` | No | No | `SKIPPED`, `settledAt = now`, `code = outcome.reason` |
| `RETRY` / `FAIL` | Yes | Any | `QUEUED` at `dirty ? now : min(now + min(delay, standingRetryCapMs), nextClockRun)`, `attempts = min(attempts + 1, ladder.length)` |
| `RETRY` / `FAIL` | No | Yes | `QUEUED` at `now`, `dirty = false`, `consecutiveFailures + 1` (keeps `RETRY.result`) |
| `RETRY` | No | No | If `ladder[attempts]` exists: `QUEUED` at `now + delay`, `attempts + 1`; else `FAILED`, `settledAt = now` |
| `FAIL` | No | No | `FAILED`, `settledAt = now`, `consecutiveFailures + 1`, `code = outcome.code` |

`result` is stored whenever it is not `undefined`, so `false`, `0` and `null` are kept. A `result` that is not JSON is a `FAIL` with the code `INVALID_RESULT`.

A lost lease (`settleLostLease`) is `QUEUED` at `now` with the code `LEASE_LOST`, `attempts + 1`, `consecutiveFailures + 1` and `dirty = false`, because the next run already reads the payload recorded meanwhile. A task that is neither standing nor `dirty`, and has no retry left, is `FAILED`.

Default retry ladder: `[1m, 5m, 30m, 2h, 6h, 12h, 24h]` (`DEFAULT_RETRY_LADDER_MS`). Default standing retry cap: `1h`.

`retryJitter` (default `0`, from `0` to below `1`) is the random share of a `RETRY` or standing `FAIL` delay: the task comes back after `delay * (1 - retryJitter + random() * retryJitter)`, so never later than the ladder says. It applies after `standingRetryCapMs` and before `nextClockRun`. `taskAgain`, `taskWait`, `dirty` and `LEASE_LOST` are exact. `settleTask` takes `random` as an input, so tests are deterministic.

### 3.5 `OutboxService` API

Explicit transactional recording & coordination:
- `record(input, { tx? })`, `recordIn(tx, input)`, `recordStandalone(input)`. A record that gives no `subject` takes the `subject` of its kind as the type, and its `key` as the id. A standing task has no subject.
- **Transaction guard:** `recordIn` with something that is not a transaction, and `record`, `recordMany` or `release` with a `tx` that is not one, throw `OutboxTransactionRequiredError` (`E_OUTBOX_TRANSACTION_REQUIRED`) before any SQL. `null` and, for `recordIn`, `undefined` are always refused. The rest is up to the optional `isTransaction(tx)` of the adapter: Drizzle checks for its transaction class, Lucid for `isTransaction` or a Knex transaction, the memory adapter for its own. An adapter without it is trusted. `{ tx: undefined }` means that no `tx` was given.
- `recordMany(inputs, { tx? })` — deduplicates `(kind, key)` within the batch (earliest `runAt`, latest `payload`, coalescing `createdBy`, `subject` and extra columns), sorts the whole batch by `(kind, key)` so that two concurrent batches lock rows in the same order, chunks into `recordBatchSize` (default `500`), returns the tasks in the order of the caller, wraps standalone multi-batch writes in a single transaction, preserves `stickyPayloadKeys` (`['accepted', 'refused']` by default) on conflict update, emits `pg_notify` (inside `tx` when transactional; caught & warned when standalone). A kind that is not in the registry throws `E_TASK_KIND_UNKNOWN`, here and in `OutboxWorker.start`.
- `recordMissing(findMissing, { batchSize? })` — paginated reconciliation loop.
- `release(filter, { tx? })` — wakes `QUEUED` tasks with `waitReason IS NOT NULL AND runAt > now` and marks `RUNNING` tasks `dirty = true`. Supports `kind`, `keys`, `subjectType`, `subjectIds`, and extensible `extraFilters`, keyed by extra column with one value or a list (e.g., `{ orgId: [first, second], siteId }`). `null` matches rows without a value. Notifies the workers when it released something.
- `progress({ subjectType, subjectIds, kinds, now? })` — highest-activity phase per subject (`RUNNING > QUEUED > SCHEDULED > WAITING`).
- `accept(taskId)` / `refuse({ taskId, reason, tell })` — row-locked (`FOR UPDATE`) coordination protocol between synchronous request acceptance and asynchronous refusal.
- Operator actions (transactional `FOR UPDATE` + audit `task_attempt` row): `requeue`, `cancel`, `ignore`, `runNow`.
- `workerOnline({ lane?, now? })` — checks live worker heartbeats (`seenAt > now - workerStaleMs`).
- `createDeliveryRunner(config)` — a `DeliveryRunner` that has the options, the telemetry and the `delivery` defaults (`mayHaveLeft`, `onMessageSent`) of this outbox, unless `config` gives its own. `config` has the `store`, or a `definition` that the `createDeliveryStore` of the outbox turns into one (`E_DELIVERY_STORE_NOT_CONFIGURED` without it).
- `with(overrides)` — another outbox that inherits what `overrides` leaves out or gives as `undefined`. `options` merge one by one. `OutboxWorker.with` follows the same rules, but never shares a `workerId`.
- `fake(options?)` / `restore()` — keeps the tasks of this very object in a new memory adapter, then goes back. A transaction of the application's own database is accepted, and what it records is kept at once.
- `purgeSettled({ settledRetentionMs?, failedRetentionMs?, batchSize?, now? })` — batched retention cleanup.

### 3.6 `OutboxWorker` & `OutboxFence`

- **Claiming:** `FOR UPDATE SKIP LOCKED`, enforcing `serialKey` exclusion via `NOT EXISTS (running with same serialKey)` backed by a partial unique index `WHERE state = 'RUNNING' AND serialKey IS NOT NULL`. A unique violation in a concurrent race is tried again, three times at most, so the other due tasks do not wait for the next poll. A task with a `serialKey` wakes the loop when it ends.
- **Fencing & Heartbeat:** every claim mints a UUID `claimToken` and `leaseUntil = now + leaseMs`. A periodic heartbeat extends `leaseUntil` strictly `WHERE id = $1 AND state = 'RUNNING' AND claimToken = $2`. If 0 rows update, or if DB errors persist past `leaseUntil`, the worker aborts `context.signal` with `TaskLeaseLostError`. `OutboxFence.assertHeld(task)` verifies the claim token and `leaseUntil > now + fenceMarginMs` before external writes.
- **Fenced Settlement:** locks the row `WHERE id = $1 AND state = 'RUNNING' AND claimToken = $2 FOR UPDATE`. If missing, settlement is a strict no-op and emits a `lease.lost` telemetry event.
- **Expired Lease Reclamation (`reclaimExpired`):** `FOR UPDATE SKIP LOCKED` on expired `RUNNING` rows, in batches of `reclaimBatchSize` (default `500`), each one a transaction with its own hooks; fails exhausted non-standing tasks, re-queues others, records `LEASE_LOST` attempt with the lost `workerId`, triggers transactional hooks and post-commit `abandon`.
- **`LISTEN` / `NOTIFY` + Polling Fallback:** dedicated `pg.Client` with exponential backoff reconnect and forced socket destruction on `stop()` even mid-handshake. `listenApplicationName` (default `adonis-outbox-listen`) names the connection in `pg_stat_activity`. Polling remains the correctness guarantee. Recorded tasks and switch changes share `notifyChannel`: a task notifies an empty payload, a switch change `SWITCHES_NOTIFY_PAYLOAD` (`outbox:switches:v1`). Both wake the loop, and the second also drops what the worker knew of the switches. So does a new `LISTEN` connection, which may have missed one.
- **Polling steps:** presence, clocks, reclaim, backlog and tasks each run in isolation: one that fails is tried again at the next poll and never holds the others back. An error is reported once: to the event of a given `runWithEvent`, or else to `log`, whose `fields` never have an `operation`. The polling is one outage, from the first step that fails (`operation: 'tasks.poll'`, `outcome: 'failed'`, `step`) until every step works again (`outcome: 'recovered'`). `LISTEN` has its own (`tasks.listen`), and so do the switches (`tasks.switches`).
- **Option checks:** `concurrency`, `heartbeatMs`, `fenceMarginMs`, `retryJitter`, `switchReadTimeoutMs` and every `clock` are validated in the constructor (`E_OUTBOX_OPTIONS`, `E_TASK_CLOCK_INVALID`).
- **Stopping:** `stop()` deletes the presence row first, so other lanes stop deferring at once, then waits for the running handlers.
- **Worker Lanes / Specialized Pools:** workers announce `lanes: string[]` in `outbox_worker`. A worker claims only its `kinds`, but does the shared work for the whole registry it was built with (standing clocks, backlog sampling, reclaiming/abandoning lost tasks). There is no option for the known kinds: every worker gets the same registry. It supports `deferWhenOnline: Array<{ lane: string; kinds: readonly string[] }>` so general workers yield specialized kinds (e.g., a `builds` lane) while a specialized worker is online and automatically fail over when it goes stale.
- **Switches (`OutboxSwitches`, 3.10):** checked before each claim, so a kind whose switch is off is left in the queue. A running handler is not interrupted.
  - **Cache:** a reading is trusted for `switchCacheMs` (default `5s`; `0` reads before each claim), or until the first `until` it holds. A failed one is kept for at least `switchReadTimeoutMs`, so a store that hangs does not delay every claim. Concurrent callers share one read.
  - **Generation counter:** each notification and each new read raises it. A read that ends under an older generation is used by its callers, but never cached: a change made while it ran is not hidden by it.
  - **Store errors:** `switchOnError: 'hold'` (default) holds the kinds whose switch is `unavailable`. `'lastKnown'` goes by what each switch last said to this worker, its `until` included, and holds what it never read.
  - **Isolation:** a kind without a switch, or with `switch: false`, is claimed whatever happens to the store. When no candidate kind has a switch, the store is not read to claim.
  - **Direct `processDue`:** reads afresh, and throws `E_SWITCH_UNAVAILABLE` when a switch it needs cannot be read, whatever `switchOnError` says.

### 3.7 `DeliveryRunner` Primitive

Separates external delivery from database transactions while eliminating duplicate sends:
1. `claim`: locks delivery row `FOR UPDATE`, skips `SENT`/`SKIPPED`/future `plannedAt`/active `claimExpiresAt`, fails single-row deliveries already marked `DELIVERY_UNCERTAIN`, sets `PROCESSING` + `claimToken` + `claimExpiresAt` + `attemptCount + 1`.
2. `plan`: builds messages (or skips delivery) outside the transaction. Before anything leaves, `E_DELIVERY_INVALID_PLAN` refuses more than one message for a delivery without recipient rows (unless the runner has `sequentialMessages`), and a message without its `recipientId` for one that has them.
3. `deliver`: for each message, calls `prepare()`, checks that the claim still stands, marks in-flight with `DELIVERY_UNCERTAIN` BEFORE calling `send()`, executes `send()` outside any transaction. On error, consults `mayHaveLeft(error)` (default `() => true`): if definitively refused before leaving, calls `prepared.refused?.()` and marks `failed` (safe to retry); otherwise leaves `DELIVERY_UNCERTAIN` so automated retries never duplicate the send. On success, records optional message receipt and marks `sent` atomically with `prepared.sent?.(tx)`. Without recipient rows, that same transaction closes the delivery as `SENT`. With `sequentialMessages`, several messages without recipient rows go one at a time: each files its own progress in `prepared.sent`, the delivery stays `PROCESSING` until `settle`, `DELIVERY_UNCERTAIN` stays on it once one message is uncertain, and a lost claim leaves the others as `remaining`. Every write to a recipient checks that it belongs to the delivery and that the delivery still has this `claimToken`. Messages not tried because the run ended first count as `remaining`, not `failed`.
4. `settle`: fenced by `claimToken`, resolves remaining in-flight recipients as `DELIVERY_UNCERTAIN`, and closes the delivery as `SENT`, `SKIPPED`, or `FAILED`. With only `remaining` messages left it goes back to `PLANNED`, and the task runs again without spending a retry if the run got through at least one. A skipped plan leaves uncertain recipients as they are and closes the delivery as `FAILED` with `DELIVERY_UNCERTAIN`.
5. `reset({ id, tx })`: operator requeue hook resetting failed/uncertain deliveries & recipients back to `PLANNED`/`PENDING` with `attemptCount = 0`, never touching `SENT`, `SKIPPED`, or actively leased `PROCESSING` rows.

### 3.8 `OutboxInbox` Primitive

The inbound counterpart of the outbox: each message received from outside is processed once per `(consumer, messageId)`.

```ts
export type InboxProcessResult<TResult> = { duplicate: false; value: TResult } | { duplicate: true }
```

- `processInTransaction(tx, { consumer, messageId, now?, run })` — exactly once for what `run` writes with `tx`. It claims the message with `INSERT … ON CONFLICT DO NOTHING RETURNING` in the transaction of the caller, then calls `run`. The primary key serializes concurrent deliveries: the second waits for the first transaction, answers `{ duplicate: true }` when it committed, and claims and runs when it rolled back. An error of `run` must leave the transaction, so the claim rolls back with it. It has the transaction guard of 3.5.
- `process({ consumer, messageId, now?, run })` — at least once, for work without effects in Postgres. It looks the message up, calls `run`, then files it. Two concurrent deliveries may both run.
- `purge({ processedBefore, batchSize? })` — deletes expired messages oldest first, in batches of `purgeBatchSize`, with `FOR UPDATE SKIP LOCKED`, and returns how many. Nothing calls it by itself.
- A blank `consumer` or `messageId`, and a batch size that is not a positive integer, throw `E_INBOX_INVALID_INPUT`.
- Each call is traced on `adonis_outbox.inbox.process` with `{ consumer, messageId, transactional, duplicate }`.

### 3.9 Adapter & Hook Interfaces

- **`OutboxAdapter<TTask, TTx, TExtraInput, TExtraFilters>`**: database abstraction implemented by `@adonis-outbox/drizzle` and `@adonis-outbox/lucid`. `notify(channel, tx?, payload?)` sends an empty payload when none is given. An adapter that ignores `payload` still wakes the workers, which then notice a switch change once `switchCacheMs` is over.
- **`InboxStore<TTx>`**: `isTransaction?(tx)`, `claim(tx, message)`, `has(message)`, `record(message)` and `purge({ processedBefore, limit })`. It is separate from `OutboxAdapter`, so an adapter written before the inbox is still complete.
- **`OutboxLifecycleHooks<TTask, TTx>`**:
  - `onSettledInTx(tx, context)` / `onSettled(context)`
  - `onReclaimedInTx(tx, context)` / `onReclaimed(context)`
  - `onExhausted(context)`
  - `onCancelled(context)`
  - `onSwitchChanged(context)`, which `OutboxSwitches` runs when it is given as its `onChanged`
- **`OutboxTelemetry<TTask>`**: pluggable spans (`runInSpan` receives the task row with the application's own columns), span events, wide events, correlation ID, active cause, backlog gauge reporting, `sanitizeError`, and `redactOutcome`, which runs once, before the outcome reaches the diagnostics channels, the spans or the database.

### 3.10 `OutboxSwitches` & Switch Stores

A switch that is off holds the tasks of its kinds: they stay `QUEUED`, spend no retry, and run once it is on again. `OutboxSwitches` is built from a catalog and a store, and given as `switches` to the engine classes.

```ts
export type SwitchReadValue = boolean | 'default' | SwitchRecord

export interface SwitchStore<TKey extends string = string> {
  readonly source?: string
  read: (
    keys: readonly TKey[],
    options: { signal: AbortSignal },
  ) => Promise<ReadonlyMap<TKey, SwitchReadValue>>
}

export interface WritableSwitchStore<TKey extends string = string> extends SwitchStore<TKey> {
  write: (key: TKey, change: SwitchWriteInput) => Promise<SwitchRecord>
}
```

- **Reading:** `read` answers for every key it is asked, with `'default'` for a switch nobody touched. A key left out is `unavailable`, never its default, which could run what an operator stopped. A `SwitchRecord` is `{ enabled, until?, reason?, actorId?, updatedAt?, revision? }`, where `enabled: null` means reset. Once `until` is past, the switch follows its default again, without a write.
- **Timeout:** a store that has not answered within `switchReadTimeoutMs` (default `2s`) counts as unavailable, even when it ignores its `signal`.
- **Writing:** `write` checks `ifRevision` and stores the change in one atomic step. `undefined` lets the last write win, `null` expects no record, and any other revision than the stored one is refused with `E_SWITCH_CONFLICT`.
- **Stores of the core:**

  | Store | Writable | State |
  | :--- | :--- | :--- |
  | `createMemorySwitchStore(initial?)` | Yes | This process only. Adds `snapshot()` and `clear()` |
  | `createStaticSwitchStore(values?)` | No | Fixed in the code |
  | `createEnvSwitchStore(values, { requireAll? })` | No | `true`, `false`, `1` or `0`, parsed once when the store is made. Anything else throws `E_OUTBOX_OPTIONS`, and so does `undefined` with `requireAll` |

- **Queries:** `list()` and `get(key)` return `SwitchStatus`: `state` (`'enabled' | 'disabled' | 'unavailable'`), `enabled`, `default`, `override`, `until`, `reason`, `actorId`, `updatedAt`, `revision`, `kinds`, `source` and `writable`. `isEnabled(key)` never guesses. All three read afresh, and throw `E_SWITCH_UNAVAILABLE` when the store fails. `isEnabled` also throws it for a key the store left out, which the other two return as `unavailable`. `resolveSnapshot()` returns `{ statuses, error }` instead of throwing: the worker, the overview and `outbox:switches` use it.
- **Commands:** `enable(key, input)`, `disable(key, input)` and `reset(key, input)`, with `{ reason, actorId?, until?, ifRevision? }` (no `until` for `reset`). A blank `reason` or an `until` that is not in the future throws `E_SWITCH_INVALID_INPUT`, an undeclared key `E_SWITCH_UNKNOWN`, a store without `write` `E_SWITCH_READ_ONLY`.
- **After a change:** the write is traced on `adonis_outbox.switch.change`, then `notify` wakes the workers, then `onChanged` runs. The change is already stored, so a failure of either is only logged. `refresh()` notifies alone, after a change made straight in the store.
- **Mutability, at compile time and at run time:** `OutboxSwitchesHandle<TKey, TWritable>` is what application code sees. It has the commands and `writable: true` when `TWritable` is `true`, and only the queries with `writable: false` when it is `false`. When it is `boolean`, because the store depends on the environment, it is the union of both, and `if (switches.writable)` narrows it.
- **Tests:** `fake(initial?)` puts a memory store in place of the real one until `restore()`.

## 4. Extensible Drizzle Schema (`@adonis-outbox/drizzle`) & Existing Tables

`createOutboxSchema(options)` builds the five Drizzle `pgTable` definitions (`tasks`, `taskAttempts`, `taskWorkers`, `inbox`, `switches`) and both `pgEnum` definitions (`taskStateEnum`, `taskAttemptOutcomeEnum`) with full extensibility:

```ts
const outboxSchema = createOutboxSchema({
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
    index('task_updated_id_text_idx').on(table.updatedAt, sql`(${table.id}::text)`),
  ],
  actorColumnName: 'actorUserId',
  extraAttemptColumns: {
    actorUserId: text().references(() => users.id, { onDelete: 'set null' }),
  },
  extraWorkerColumns: {
    builder: boolean().notNull().default(false),
  },
})
```

`actorColumnName` names the attempt column that holds the operator, and `extraAttemptColumns` gives it its foreign key. The adapter's `actorColumn` option defaults to it.

`inbox` (`outbox_inbox`, or `tableNames.inbox`) has `consumer`, `messageId` and `processedAt`, the primary key `(consumer, messageId)` and an index on `processedAt`. Only `OutboxInbox` reads it. An application that does not export it gets no migration for it, and the adapter, the worker and the provider work without the table. `OutboxSchema['inbox']` is optional, so a schema written before it is still accepted.

`switches` (`outbox_switch`, or `tableNames.switches`) keeps what an operator last said of each switch, for `createDrizzleSwitchStore`. It is optional in the same way as `inbox`: not exported, it gets no migration, and nothing else reads it.

| Column | Type | What it holds |
| :--- | :--- | :--- |
| `key` | `text`, primary key | The switch. One that nobody touched has no row |
| `enabled` | `boolean`, nullable | Null once reset: the switch follows its default |
| `until` | `timestamptz`, nullable | When it follows its default again by itself |
| `reason` | `text`, not null | Why it was changed |
| `actorId` | `text`, nullable | Who changed it |
| `updatedAt` | `timestamptz`, not null | When, by the clock of Postgres |
| `revision` | `uuid`, not null | New at each write. Optimistic concurrency: `ifRevision` is compared in the statement that writes, so nothing comes between the check and the change |

Tables of this shape need one additive change:

```sql
ALTER TABLE "task_worker" ADD COLUMN "lanes" text[] DEFAULT '{}'::text[] NOT NULL;
```

`extraWorkerColumns.builder` keeps a flag that older workers still read during the rollout, and a trigger keeps it in step with `lanes`. [`docs/existing-schema.md`](../docs/existing-schema.md) has the full procedure.

### Existing-Application Checklist

| What the application has | `adonis-outbox` mapping |
| :--- | :--- |
| `task`, `task_attempt`, `task_worker` tables & enums | `createOutboxSchema({ tableNames, enumNames, idDefault, actorColumnName, extraWorkerColumns })` + one `lanes` column |
| Extra FK columns (`orgId`, `siteId`, `notifyUserId`, `actorUserId`) | `extraTaskColumns` + `extraAttemptColumns` + `conflictMergeColumns: ['notifyUserId']`, typed through to `record`, `release` and the handlers with `InferOutboxExtraColumns` |
| A cursor index `("updatedAt", id::text)` | `extraTaskIndexes` |
| Authorization and list queries | Stay in the application: authorize, then call `OutboxService`; query `outboxSchema.tasks` directly |
| Feature flags as circuit breakers | `defineSwitches` with the names of the flags, then `switches.custom(() => import('#services/outbox_switch_store'))` over the existing service, `{ writable: true }` when operators change it through the outbox, and `outboxSwitches.refresh()` after a change made elsewhere |
| No flags yet, or flags to move to the package | `switches.database()` + the `switches` table (`outbox_switch`), exported and migrated before the workers that read it |
| Its own `pg_notify` channel, connection name and time zone | `options: { notifyChannel, listenApplicationName, overviewTimeZone }` |
| A dedicated worker, announced by a boolean flag | `lanes` in `defineConfig`: one lane with `kinds` and `concurrency: 1`, and a general one with `exclude` + `deferWhenOnline`, run with `outbox:run --lane=<name>` |
| Failure alerts, requester notices, auto-resolution | `hooks.onSettledInTx` + `hooks.onSettled` + `hooks.onReclaimedInTx` + `hooks.onReclaimed` |
| Spans, wide events, error sanitizing, redaction | `telemetry`, with `sanitizeError` and `redactOutcome` |
| Webhooks & broker messages delivered more than once | `OutboxInbox` + the `inbox` table, exported when it is used |
| Single-row & per-recipient deliveries | `DeliveryRunner` + `createDrizzleDeliveryStore` |
| Synchronous acceptance racing an asynchronous refusal | `OutboxService.accept()` & `OutboxService.refuse()` |
| A lease check before external writes | `OutboxFence` + `context.fence()` |
| An operations dashboard | `OutboxOverview` (`countByKind`, `openFailures`, `attemptsByHour`, `attemptsByDay`, `summarizeKinds`, `taskBacklogPoints`) |

## 5. Lucid Adapter (`@adonis-outbox/lucid`) & AdonisJS v7 Integration (`adonis-outbox`)

- **`@adonis-outbox/lucid`** provides:
  - `createLucidAdapter({ db, ... })`, where `db` is AdonisJS Lucid's `Database`, a `QueryClientContract`, or a raw `Knex` instance. Transactions may come from Lucid or from Knex.
  - `createOutboxTables(schema, options?)` & `dropOutboxTables(schema, options?)` migration helpers + `generateOutboxSql(options?)` DDL generator.
  - `createLucidDeliveryStore({ db, deliveries, recipients?, ... })` for Lucid-based `DeliveryRunner` usage.
  - `createLucidInboxStore({ db, ... })`, with the options of `createOutboxTables`, for `OutboxInbox`. `createOutboxTables` only creates what is missing, so calling it again adds the inbox and switch tables to existing ones.
  - `createLucidSwitchStore({ db, ... })`, with the same options, for `OutboxSwitches`. It never reads from a replica. `createOutboxSwitchTable(schema, options?)` & `dropOutboxSwitchTable(schema, options?)` create and drop the switch table alone, for an application that already has the others, and `generateOutboxSwitchSql(options?)` gives their DDL.
- **`adonis-outbox`** (`packages/adonis`) provides:
  - `defineConfig({ driver, tasks, switches, hooks, telemetry, delivery, options, lanes })` for `config/outbox.ts`, with `drivers.drizzle`, `drivers.lucid`, `drivers.memory` and `drivers.custom`. A driver resolves to `{ adapter, inboxStore?, switchStore?, createDeliveryStore?, listenUrl? }`. The Drizzle and Lucid ones build delivery stores in their own database. Without an `inboxStore`, the application boots and only using the inbox throws `E_INBOX_NOT_CONFIGURED`. `InferOutboxConfig` types the services from it.
  - `defineSwitches(definitions)`, which takes the place of the one of `core` and also says where the state is kept. `defineConfig` requires `switches` as soon as a task names one, and refuses a catalog that does not define them all.

    | Provider | Writable | Store |
    | :--- | :--- | :--- |
    | `.database()` | Yes | The `switchStore` of the driver. Without one, `E_SWITCHES_NOT_CONFIGURED` |
    | `.env(values, { requireAll? })` | No | `createEnvSwitchStore`, built while the configuration loads. `requireAll` also refuses a switch left out |
    | `.static(values?)` | No | `createStaticSwitchStore` |
    | `.memory(initial?)` | Yes | `createMemorySwitchStore`, for tests |
    | `.custom(source, { writable? })` | Only with `writable: true` | A function that builds a store, or loads a module whose default export is the class of one, built by the container |

    `.custom(() => import('...'))` does not read the types of the class, so a store that depends on services typed by the outbox does not make the configuration circular. `writable: true` without a `write` method throws `E_SWITCH_READ_ONLY`, and a store with one stays read-only without it, so run time never contradicts the types.
  - `lazyHandler(() => import('#tasks/...'))`, which cuts the type circularity between the registry and handlers typed from it with `TaskHandlerOf<'kind'>`, and marks the loader with `markLazyHandler`.
  - `OutboxProvider` registering `OutboxService`, `OutboxWorker`, `OutboxFence`, `OutboxOverview`, `OutboxInbox` and `OutboxSwitches` as singletons in AdonisJS v7's IoC container, with the aliases `outbox`, `outbox.worker`, `outbox.fence`, `outbox.overview`, `outbox.inbox`, and `outbox.switches`. `@inject()` on a class and `make` on a name give the same instance. It uses `app.container.make(Handler)` to resolve class-based handlers with `@inject()`. `adonis-outbox/service` exports the six as `outbox`, `outboxWorker`, `outboxFence`, `outboxOverview`, `outboxInbox` and `outboxSwitches`. `outboxSwitches` is an `OutboxSwitchesHandle` typed by the configuration, and has nothing to list without `switches`. On shutdown it stops every worker that was started, those of `outboxWorker.with(...)` included.
  - `OutboxRecordInput<'kind'>` (`adonis-outbox`), what `record` takes for a kind of the registered configuration.
  - AdonisJS events: `outbox:recorded`, `outbox:settled`, `outbox:reclaimed`, `outbox:exhausted`, `outbox:cancelled`, `outbox:switch:changed` (after the `onSwitchChanged` hook, in the process that made the change).
  - Ace commands:
    - `outbox:run` starts a worker (`--lane`, `--only`, `--exclude`, `--defer`, `--concurrency`).
    - `outbox:status` prints the overview, switches included (`--json`, `--timezone`).
    - `outbox:reclaim` takes back the tasks whose lease ran out, for every kind of the registry. It has no flags. A running worker already does it.
    - `outbox:switches` prints each switch with its state, default, kinds and store (`--json`, without reasons nor actors). It exits with 1 when one cannot be read.
    - `outbox:switch:disable <key>` and `outbox:switch:enable <key>` (`--reason`, `--actor`, `--for=2h`), `outbox:switch:reset <key>` (`--reason`, `--actor`). `--reason` is required. They refuse a store that is read-only (`E_SWITCH_READ_ONLY`) or in the memory of a process (`E_SWITCH_PROCESS_LOCAL`), which no worker would see.
    - `make:task` creates a handler.
  - `OutboxInstrumentation` (`adonis-outbox/otel`), OpenTelemetry spans built on the diagnostics channels: `outbox.record`, `task <kind>`, `outbox.reclaim`, `delivery <name>` and `outbox.switch.change` (`switch.key`, `switch.action`, `switch.actor_id`, `switch.state`).
  - Subpath exports: `adonis-outbox`, `/constants`, `/core`, `/drizzle`, `/lucid`, `/provider`, `/service`, `/commands`, `/otel`. Each is one segment, except `/commands/*`, which Ace reads. The types of the application come from `adonis-outbox`, which also declares the `OutboxRegistry` that `config/outbox.ts` augments.

## 6. Tooling & Quality Gates

- **Runtime & package manager:** Bun `1.5.0`.
- **Toolchain:** `vite-plus` (`1.7.x`, bundling `tsrs`, Rust `tsrs-lint`, `oxlint`, `oxfmt`, `vitest`, `vp pack`). Zero Go `tsgolint` usage.
- **CI:** GitHub Actions with Postgres 18 service running `lint`, `format:check`, `typecheck` (`tsrs`), `test` (unit + real Postgres integration tests across Core, Drizzle, Lucid, and AdonisJS), and `build` + `pack:check`.
- **Releases:** Changesets (`@changesets/cli` + `@changesets/changelog-github`) publishing `adonis-outbox` to npm from GitHub Actions, with npm Trusted Publishing (OIDC): there is no npm token.
