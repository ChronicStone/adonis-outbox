---
'adonis-outbox': minor
---

Redesigned integration switches with `defineSwitches`, built-in storage backends, runtime controls, and Ace CLI commands.

- **Switches are now optional.** An app that needs none declares none and omits `switch` from its tasks. Once you pass a `defineSwitches(...)` definition to `defineTasks(switches)`, every task must either name a declared switch or opt out with `switch: false` (replacing `internal: true`).
- **Five built-in storage backends** on the switches definition: `switches.database()` (`outbox_switch` table with Postgres `NOTIFY` instant propagation to listening workers), `switches.env(...)`, `switches.static(...)`, `switches.memory(...)`, and `switches.custom(...)` (replacing `switches: { enabledKeys }`).
- **Runtime API & Ace CLI:** `outboxSwitches` from `adonis-outbox/service`, plus `node ace outbox:switches`, `outbox:switch:enable`, `outbox:switch:disable`, and `outbox:switch:reset`.
- **Drizzle & Lucid table support:** `createOutboxSchema()` now exports `switches`, and `adonis-outbox/lucid` exports `createOutboxSwitchTable` / `dropOutboxSwitchTable` for existing apps adding the switch table.
