---
'adonis-outbox': minor
---

`adonis-outbox` is now a single package that contains everything it needs, and each of its import paths is one segment.

It no longer installs `@adonis-outbox/core`, `@adonis-outbox/drizzle` or `@adonis-outbox/lucid`. Import from:

- `adonis-outbox`: `defineConfig`, `drivers`, `lazyHandler`, everything in `core`, and the types of your application, such as `TaskHandlerOf` and `OutboxTaskOf`
- `adonis-outbox/service`: `outbox`, `outboxWorker`, `outboxFence`, `outboxOverview` and `outboxInbox`
- `adonis-outbox/provider` and `adonis-outbox/commands`, in `adonisrc.ts`
- `adonis-outbox/drizzle`, `adonis-outbox/lucid`, `adonis-outbox/constants`, `adonis-outbox/otel` and `adonis-outbox/core`

To upgrade, change three paths:

- The `/types` subpath is gone. Import its types from `adonis-outbox`, and write `declare module 'adonis-outbox'` in `config/outbox.ts`.
- The `/services/main` subpath is now `adonis-outbox/service`.
- The `/outbox_provider` subpath is now `adonis-outbox/provider`.
