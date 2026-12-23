# Example apps

The TypeScript blocks of `../content` are checked by Twoslash inside these apps, against the built
`adonis-outbox`. A block picks its app with a hidden first line, and nothing above `// ---cut---` is
shown or copied:

```text
// @filename: examples/billing/example.ts
import type {} from '#config/outbox'
// ---cut---
```

| App        | What it stands for                                                           |
| ---------- | ---------------------------------------------------------------------------- |
| `billing`  | An app on Drizzle without switches, with the tasks and tables most pages use |
| `lucid`    | The same app on Lucid                                                        |
| `sites`    | The app of the "Existing Tables" guide, with task tables of its own          |
| `switches` | An app with switches, for the blocks that declare or operate them            |

- Aliases such as `#services/db` are the `imports` of each app's `package.json`, as in AdonisJS.
- `#config/outbox` types `outbox` with the tasks of the app. Leave it out of a block that declares
  `OutboxRegistry` itself. `billing` has two more, for pages whose `invoice.send` is different:
  `#config/first_task` and `#config/deliveries`. `switches` has `#config/per_environment`, whose
  switches can only be written in production.
- `bun run twoslash:verify` in `apps/docs` checks these apps, then every block.
