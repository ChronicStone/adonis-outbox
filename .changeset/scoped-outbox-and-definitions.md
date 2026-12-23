---
'adonis-outbox': minor
---

Less to write around the outbox. Nothing to change in an application that already works, but read the first point if you watch its telemetry.

**An error is told once.** With a `runWithEvent` of yours, the error of a run goes to `event.error` and is no longer logged as well. The polling is now one outage: one `tasks.poll` event with `outcome: 'failed'` when its first step fails, and one with `outcome: 'recovered'` when every step works again, however many steps and polls failed in between. Without `runWithEvent`, `log` tells the same, once. Its `fields` no longer have an `operation`.

**`outbox.createDeliveryRunner({ definition })`** keeps a delivery in the database of the outbox, without a `db` or a store to build. The Drizzle and Lucid drivers do it by themselves, and a `drivers.custom` with its own `createDeliveryStore(definition)`. `defineConfig({ delivery: { mayHaveLeft, onMessageSent } })` says once what every runner does. `onMessageSent` is also told the `name` and the `definition` of the runner. `createDeliveryRunner({ store })` works as before.

**A bare `() => import(...)` is recognised in more builds**, for the `requeue` and `abandon` of its handler: with comments, parentheses or an `await`, in a named function, and as Vite, Bun, esbuild, TypeScript, Babel and SWC rewrite it. `lazyHandler` and `markLazyHandler` stay, for the type circularity and for builds that drop sources.

**`outbox.with({ ... })` and `outboxWorker.with({ ... })`** give another outbox or worker that shares everything but what you replace. The application stops such a worker when it shuts down.

**`outbox.fake()` and `outbox.restore()`** keep the tasks in memory for a test, whether the code imports `adonis-outbox/service` or injects `OutboxService`, and while it records in transactions of its own database.
