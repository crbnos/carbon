---
description: The shared dev containers (crbn-shared), the database per worktree, pg_cron and pg_net forwarding, and --isolated
paths:
  - packages/dev/**
  - scripts/restore-database.sh
  - scripts/lib/generate-db-types.ts
---

# Dev shared services

How `crbn up` runs one set of containers for every worktree (compose project `crbn-shared`), gives each
worktree its own database, and forwards pg_cron and pg_net work to the one database that runs them.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests;
why a function does what it does is in its doc comment. If this file and the code disagree, the code is
right: fix this file.

## The rules are the test titles

```bash
cd packages/dev && pnpm exec vitest list src/services src/topology.test.ts src/stack.test.ts src/commands/prune.test.ts
```

- `pnpm --filter @carbon/dev smoke` boots a second worktree on the shared containers. It needs portless
  (localhost mode has fixed ports) and a worktree with no stack. It is run by hand.
- `node packages/dev/scripts/verify-stack.mjs <root> [<second root>]` checks a stack through its gateway;
  with two roots it checks that the worktrees cannot see each other's data. It is run by hand.

Write a title as the rule, never as the mechanism.

## Rules no test proves yet

- A pg_net request queued in a `wt_` database is sent at commit, and a rolled-back transaction sends
  nothing (`packages/dev/docker/worktree-forwarding.sql`).
- A pg_cron job in a `wt_` database runs as a copy in `postgres` named `<db>:<job>`, and
  `crbn.sync_cron()` makes the copies match on every `crbn up`, `crbn migrate` and `crbn restore`.
- Dropping a worktree database unschedules its cron copies, and those of any database dropped by hand
  (`dropWorktreeDatabase`).
- `teardown` runs every step even when one before it failed, and returns the failures. `crbn reset`
  throws on any failure; `down`, `remove` and `up --run --volumes` warn.
- `provisionWorktreeData` runs the template, the clone with its grants, then the Storage tenant, in that
  order, on every `up`.

## Where to start reading

- What runs where: `docker/docker-compose.shared.yml`, `docker-compose.dev.yml`, `docker-compose.isolated.yml`.
- Booting the shared project: `bootSharedServices`, `prepareShared` (`src/services/compose.ts`).
- Names and shared ports: `src/topology.ts`.
- The worktree database: `provisionWorktreeData` (`src/services/shared-db.ts`).
- Forwarding: `docker/worktree-forwarding.sql`.
- Mode of a worktree: `stackAt`, `recordedStackMode`.

Paths above are under `packages/dev/`.

## Domain terms

- **Shared mode** — the default. A worktree runs `api-gw` (Envoy), `gotrue`, `postgrest`, `realtime` and
  `inngest`; Postgres, PgBouncer, Storage, imgproxy, Inbucket, Redis and the edge runtime are shared.
- **Isolated mode** — `crbn up --isolated`: every container but Redis and the edge runtime is the
  worktree's own (`bootSharedForIsolated` starts those two). Use it on a branch
  that changes the Postgres, Realtime or Storage image. `crbn reset` keeps the recorded mode.
- **Worktree database** — `wt_<slug>`, cloned from `carbon_template`, with its own Storage tenant.
  Roles are cluster-wide: a role change reaches every worktree.
- **Realtime** — stays per worktree. Its broadcast slot name has no tenant in it, so 2 tenants on one
  cluster collide.
- **Inngest** — stays per worktree. A shared dev server lets one worktree trigger another's functions.
- **Shared edge runtime** — `carbon-edge-runtime` runs the functions of whichever `crbn` booted last
  (usually the main checkout's). `crbn up --full` adds a private runtime with this checkout's functions;
  the gateway prefers it.
- **Bare service name** — `gotrue`, `postgres`, `storage` and others resolve on `carbon-shared` to any
  worktree's container. Use the `local-*` aliases on the worktree's own network, or the `carbon-*`
  container names.
- **Storage forwarded headers** — Envoy sets the tenant in `X-Forwarded-Host` and the public URL in
  `Forwarded` and `X-Forwarded-Port` (`STORAGE_PUBLIC_*`). Storage builds upload URLs from them.
- **Older crbn** — a worktree whose own `crbn` predates shared Redis and the edge runtime removes them as
  orphans. The next current `crbn up` adds them back (`missingSharedServices`).

## Never

- Never name the shared project `carbon-*`. Every `crbn` version treats such a project with no slot as an
  orphan and removes it.
- Never use a bare service name from a container that joins `carbon-shared`.
- Never pass `crbn`'s own environment to a shared compose command. It holds the booting worktree's
  `.env.local`; use `sharedComposeEnv`.
- Never take the Storage forwarded headers from the request: the portless proxy rewrites host and port.
- Never delete worktree data without checking `recordedStackMode`. A missing mode file means the
  worktree has no `wt_` database and its volumes are live.

## How it connects

- **`@carbon/dev`** — owns all of this; its guide is `packages/dev/AGENTS.md`.
- **Redis** — a `crbn-shared` service; see `.claude/rules/dev-shared-redis.md`.
- **Edge functions** — `packages/database/supabase/functions`, served by the shared runtime; see
  `.claude/rules/workflow-edge-function.md`.
- **Restore** — `scripts/restore-database.sh` gives `postgres` superuser, and a dump can carry `ALTER ROLE`.
- **Generated types** — `scripts/lib/generate-db-types.ts` strips Storage's `iceberg_*` tables, which a
  tenant database lacks, so both modes generate the same `types.ts`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/dev
```

## Design records

- `packages/dev/AGENTS.md` — commands, slots, hibernation, the heavy lock
- `packages/dev/README.md`
