# adonis-outbox

## 0.7.1

### Patch Changes

- [#16](https://github.com/ChronicStone/adonis-outbox/pull/16) [`38c867f`](https://github.com/ChronicStone/adonis-outbox/commit/38c867f3652f0dac9eed630a8bd4b43b2d4394fc) Thanks [@ChronicStone](https://github.com/ChronicStone)! - `outboxWorker.with()` no longer checks again the clocks it shares, and each time zone keeps one date formatter. With 30 daily clocks, a call goes from 3 ms to 0.01 ms.

  The memory adapter no longer copies every live task to write one, nor the whole table to read it. With a few thousand tasks in it, `record` goes from 0.69 ms to 0.04 ms, and claiming a task is a third faster.

## 0.7.0

### Minor Changes

- [#13](https://github.com/ChronicStone/adonis-outbox/pull/13) [`e61b554`](https://github.com/ChronicStone/adonis-outbox/commit/e61b554b9627a2d95d58b4ba4047adb413d60527) Thanks [@ChronicStone](https://github.com/ChronicStone)! - A kind can say what its tasks work on: `'account.sync': { subject: 'account', ... }`. The id of the subject is the key of the task, so a record no longer repeats `subject: { type: 'account', id: accountId }`. A record that gives its own `subject` keeps it.

  `runAt` accepts `null`, which means now. The `key` of `withoutOpenTask` is read as text, so a uuid column is given as it is: `key: invoices.id` instead of ``sql`${invoices.id}::text` ``.

  `createdBy` can be left out: it is `system`, or `reconcile` for what `recordMissing` records. Code that reads record inputs, such as a wrapper or a `taskRecordChannel` subscriber, now sees `createdBy` as optional and `runAt` as nullable.

  When one batch names the same work twice, the task keeps the `createdBy` and `subject` the later record leaves out.

## 0.6.0

### Minor Changes

- [#11](https://github.com/ChronicStone/adonis-outbox/pull/11) [`14e8a5c`](https://github.com/ChronicStone/adonis-outbox/commit/14e8a5c14fa10eeda8ca58eb6934bea1d443a0fe) Thanks [@ChronicStone](https://github.com/ChronicStone)! - A standing task can run once a month: `clock: { monthlyOn: 1, at: '08:00', timeZone: 'Europe/Paris' }`. It keeps its local hour across daylight saving, and a month too short for the day runs on its last one.

## 0.5.0

### Minor Changes

- [#9](https://github.com/ChronicStone/adonis-outbox/pull/9) [`6694694`](https://github.com/ChronicStone/adonis-outbox/commit/66946946aa603f50e4e23887ff5f7add9e32b9f9) Thanks [@ChronicStone](https://github.com/ChronicStone)! - Redesigned integration switches with `defineSwitches`, built-in storage backends, runtime controls, and Ace CLI commands.

  - **Switches are now optional.** An app that needs none declares none and omits `switch` from its tasks. Once you pass a `defineSwitches(...)` definition to `defineTasks(switches)`, every task must either name a declared switch or opt out with `switch: false` (replacing `internal: true`).
  - **Five built-in storage backends** on the switches definition: `switches.database()` (`outbox_switch` table with Postgres `NOTIFY` instant propagation to listening workers), `switches.env(...)`, `switches.static(...)`, `switches.memory(...)`, and `switches.custom(...)` (replacing `switches: { enabledKeys }`).
  - **Runtime API & Ace CLI:** `outboxSwitches` from `adonis-outbox/service`, plus `node ace outbox:switches`, `outbox:switch:enable`, `outbox:switch:disable`, and `outbox:switch:reset`.
  - **Drizzle & Lucid table support:** `createOutboxSchema()` now exports `switches`, and `adonis-outbox/lucid` exports `createOutboxSwitchTable` / `dropOutboxSwitchTable` for existing apps adding the switch table.

## 0.4.1

### Minor Changes

- [`95708e3`](https://github.com/ChronicStone/adonis-outbox/commit/95708e356bd0d941ecdd60a54f0019a1e533cbb9) Thanks [@ChronicStone](https://github.com/ChronicStone)! - Less to write around the outbox. Nothing to change in an application that already works, but read the first point if you watch its telemetry.

  **An error is told once.** With a `runWithEvent` of yours, the error of a run goes to `event.error` and is no longer logged as well. The polling is now one outage: one `tasks.poll` event with `outcome: 'failed'` when its first step fails, and one with `outcome: 'recovered'` when every step works again, however many steps and polls failed in between. Without `runWithEvent`, `log` tells the same, once. Its `fields` no longer have an `operation`.

  **`outbox.createDeliveryRunner({ definition })`** keeps a delivery in the database of the outbox, without a `db` or a store to build. The Drizzle and Lucid drivers do it by themselves, and a `drivers.custom` with its own `createDeliveryStore(definition)`. `defineConfig({ delivery: { mayHaveLeft, onMessageSent } })` says once what every runner does. `onMessageSent` is also told the `name` and the `definition` of the runner. `createDeliveryRunner({ store })` works as before.

  **A bare `() => import(...)` is recognised in more builds**, for the `requeue` and `abandon` of its handler: with comments, parentheses or an `await`, in a named function, and as Vite, Bun, esbuild, TypeScript, Babel and SWC rewrite it. `lazyHandler` and `markLazyHandler` stay, for the type circularity and for builds that drop sources.

  **`outbox.with({ ... })` and `outboxWorker.with({ ... })`** give another outbox or worker that shares everything but what you replace. The application stops such a worker when it shuts down.

  **`outbox.fake()` and `outbox.restore()`** keep the tasks in memory for a test, whether the code imports `adonis-outbox/service` or injects `OutboxService`, and while it records in transactions of its own database.

## 0.3.0

### Minor Changes

- [`019eba1`](https://github.com/ChronicStone/adonis-outbox/commit/019eba19c3046606d9d911b4ce76f5ccaeb9aee7) Thanks [@ChronicStone](https://github.com/ChronicStone)! - `DeliveryRunner` can send several messages for a delivery without a recipient table. Set `sequentialMessages: true` on the runner, or on `outbox.createDeliveryRunner`, when your own row keeps track of whom it reached, for example in a JSON column.

  The messages leave one at a time. Each one files its progress in `sent`, in the transaction of the sent mark, and the delivery closes after the last. A retry sends only what `plan` still returns. Once one message is uncertain, the delivery ends as `FAILED` with `DELIVERY_UNCERTAIN`, whatever happened to the others.

  Without the option nothing changes: such a plan is still refused with `E_DELIVERY_INVALID_PLAN` before anything leaves.

## 0.2.0

### Minor Changes

- [`5d1ecc7`](https://github.com/ChronicStone/adonis-outbox/commit/5d1ecc79d27e4697b8e4ef50aa708c485f078c6a) Thanks [@ChronicStone](https://github.com/ChronicStone)! - `adonis-outbox` is now a single package that contains everything it needs, and each of its import paths is one segment.

  It no longer installs `@adonis-outbox/core`, `@adonis-outbox/drizzle` or `@adonis-outbox/lucid`. Import from:

  - `adonis-outbox`: `defineConfig`, `drivers`, `lazyHandler`, everything in `core`, and the types of your application, such as `TaskHandlerOf` and `OutboxTaskOf`
  - `adonis-outbox/service`: `outbox`, `outboxWorker`, `outboxFence`, `outboxOverview` and `outboxInbox`
  - `adonis-outbox/provider` and `adonis-outbox/commands`, in `adonisrc.ts`
  - `adonis-outbox/drizzle`, `adonis-outbox/lucid`, `adonis-outbox/constants`, `adonis-outbox/otel` and `adonis-outbox/core`

  To upgrade, change three paths:

  - The `/types` subpath is gone. Import its types from `adonis-outbox`, and write `declare module 'adonis-outbox'` in `config/outbox.ts`.
  - The `/services/main` subpath is now `adonis-outbox/service`.
  - The `/outbox_provider` subpath is now `adonis-outbox/provider`.

## 0.1.0

### Minor Changes

- [`b1f05f8`](https://github.com/ChronicStone/adonis-outbox/commit/b1f05f86a9f4f8cd405bae15b32735cc5a12251e) Thanks [@ChronicStone](https://github.com/ChronicStone)! - First release: a transactional outbox and background worker for AdonisJS on Postgres, with Drizzle and Lucid.

### Patch Changes

- Updated dependencies [[`b1f05f8`](https://github.com/ChronicStone/adonis-outbox/commit/b1f05f86a9f4f8cd405bae15b32735cc5a12251e)]:
  - @adonis-outbox/core@0.1.0
  - @adonis-outbox/drizzle@0.1.0
  - @adonis-outbox/lucid@0.1.0
