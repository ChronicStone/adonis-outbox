# Agent Rules

## Commits

- Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).
- Always use a scope: `type(scope): subject`
- Keep subjects short, imperative, and without a trailing period.
- Use one narrow scope: `core`, `drizzle`, `lucid`, `adonis`, `docs`, `playground`, `ci`, `release`, or `monorepo`.

## Tooling

- Use Bun `1.5.0` and `vite-plus` (`vp`) to format, lint, test, and pack.
- Typecheck with `tsrs --noEmit` through `bun run typecheck`.
- Always lint with `CI=1` set: `bun run lint`, or `CI=1 vp lint <files>`.
- Never enable type-aware linting: no `--type-aware` flag, no `typeAware: true`, and never install or run the Go `tsgolint` (`oxlint-tsgolint`). It loads the whole program and can use 30-40 GB of RAM.
- Integration tests need Postgres 18: `bun run db:up` starts it on `localhost:5452`.

## Packages

- `rfcs/0001-architecture.md` is the contract for package boundaries and behaviour.
- `@adonis-outbox/core` must not import Drizzle, Knex, Lucid, or AdonisJS.
- Import another package by its name, never by a relative path into its folder.
