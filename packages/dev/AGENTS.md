# @carbon/dev

The `crbn` command: worktrees, Docker Compose stacks, migrations, portless dev
URLs and the app dev servers. It also exports each app's Vite plugin.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/dev && pnpm exec vitest list
```

- No database or browser test covers this package.
- `pnpm --filter @carbon/dev smoke` boots real containers (slots, a fresh
  migrate, up, status, purge). It needs Docker and a worktree with no stack.
  It is run by hand, so a rule proven only there can break unseen.

Write a title as the rule ("scrubs emails by default"), never as the
mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Every change to the slot registry is read, decided and written under the
  lock (`lockRegistry`). Concurrent `crbn up` runs lose slots without it.
- `up`, `migrate` and `restore` run the same database steps (`databaseTasks`).
- A prompt with no terminal throws one line that names the non-interactive
  route (`requireTerminal`). Without it the process ends silently.
- A read-only compose call passes `.env.local` (`envFileArgs`) and throws
  compose's own error (`composeRead`). An empty list is never "no stack".
- `crbn migrate` and `crbn restore` wake a sleeping stack (`wakeIfAsleep`).
- Portless calls run one at a time (`runPortless`); parallel writes race the
  routes file.
- `crbn restore` refuses a stack that is not fully booted
  (`serviceSchemasReady`).

## Where to start reading

`src/` paths are in this package.

- Commands and their flags: `src/main.ts`, then `src/commands/`.
- What a worktree's stack is (root, slug, mode, slot, ports): `currentStack`.
- Stack boot: `src/commands/up.ts`.
- The one database pipeline: `databaseTasks`.
- The one teardown: `teardown`.
- Idle sleep and wake: `superviseIdle`, with the files named in `stack-state.js`.

## Domain terms

- **Slot** — a worktree's port block, in `~/.carbon/dev-ports.json`.
  `crbn down --purge` releases it. `crbn reset` keeps it.
- **Shared mode** — the default. Postgres, Redis, Storage and mail run once per
  machine in the compose project `crbn-shared`. Each worktree has its own
  database, `wt_<slug>`. `crbn up --isolated` gives a worktree a private stack.
  See `packages/dev/docs/dev-shared-services.md`.
- **Service schemas** — migrations write into tables that Storage, GoTrue and
  Realtime build on first boot. A migrate waits for all three, not for Postgres
  only. A bump of one of those images means regenerating
  `packages/dev/docker/service-schemas.sql` (`crbn migrate --dump-service-schemas`).
- **Hibernation** — after 30 minutes with no ERP or MES request, `crbn up`
  stops the containers; after 120 it stops the dev servers. The next request
  wakes them (about 8 s, or about 40 s for the dev servers). `psql` and scripts
  do not count as traffic. `CRBN_IDLE_MINUTES`, `CRBN_APPS_IDLE_MINUTES` and
  `--no-hibernate` change it.
- **Heavy lock** — `bin/heavy-lock` runs the `erp` typecheck, `generate:mcp`
  and `check:manifest` one at a time across every worktree. A waiting run
  prints the holder.
- **`crbn init`** — provisions a worktree (slug, env sync, skills). It does not
  boot the stack; `crbn up` writes the ports and `.env.local`.
- **`crbn restore`** — scrubs every email address unless `--no-scrub-emails`,
  and empties `storage.objects` unless `--keep-storage-objects`. The backup's
  migration ledger replaces the local one, so the trailing migrate is correct.
- **`crbn e2e`** — a stack of its own, project `crbn-e2e`, on fixed ports
  (API 44321, database 44322). It writes `.env.local` and refuses a checkout
  whose `.env.local` belongs to a stack.
- **`crbn prune`** — destroys stacks whose worktree folder is gone. Use it
  after a worktree is deleted without `crbn remove`.
- **`#force`** — a key in `.env` marked `#force` is kept as it is when
  `.env.local` is written (a tunnel, a registered redirect URI).

## Never

- Start one heavy command inside another (`heavy-lock` around the `erp`
  typecheck). It waits on its own parent, and every worktree waits behind it.
- Hardcode a port or a compose name. Ports come from the slot; names and
  shared ports from `src/topology.ts`; `~/.carbon` paths from `src/paths.ts`.
- Add a database step to a command. Add it to `databaseTasks`.
- Import `spinner` or `tasks` from `@clack/prompts`, or write app output with
  `sink.write`. Use `src/ui.ts` and `lineWriter`: a pipe gets one line per
  step, and a slow reader cannot fill memory.
- Register a subcommand in `bin/crbn`. The router runs from the main checkout;
  register it in `src/main.ts` only.

## How it connects

- **apps** — each app's Vite config calls `carbon` from `@carbon/dev/vite`.
  `vite.js` and `stack-state.js` are plain JavaScript because Vite loads them.
- **database** — `crbn up` and `crbn migrate` apply its migrations, then
  regenerate types.
- **harness** — runs builds under `crbn up --run`, which ties the stack's
  life to one command.
- **Root scripts** — `scripts/restore-database.sh` holds the restore SQL, and
  `scripts/cloud-dev.sh` the cloud boot.
- **Vite patch** — `patches/vite@8.3.3.patch`. A Vite upgrade fails
  `pnpm install` until the patch is redone or dropped.
- **Compose** — every service has `restart: on-failure`, so a stack does not
  come back after a Docker restart. Only `crbn up` starts it. Images are
  pinned by digest: a bump changes the tag and the digest.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/dev
```

## Design records

- Shared containers: `packages/dev/docs/dev-shared-services.md`
- Shared Redis: `packages/dev/docs/dev-shared-redis.md`
- Environment keys: `.claude/rules/environment-configuration.md`

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `packages/dev/docs/dev-shared-redis.md`: Dev shared Redis
- `packages/dev/docs/dev-shared-services.md`: Dev shared services
