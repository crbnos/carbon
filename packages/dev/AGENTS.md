# @carbon/dev

## Rules no test proves yet

- Every change to the slot registry is read, decided and written under the lock (`lockRegistry`). Concurrent `crbn up` runs lose slots without it.
- A prompt with no terminal throws one line that names the non-interactive route (`requireTerminal`). Without it the process ends silently.
- A read-only compose call passes `.env.local` (`envFileArgs`) and throws compose's own error (`composeRead`). An empty list is never "no stack".
- Portless calls run one at a time (`runPortless`); parallel writes race the routes file.

## Domain terms

- Service schemas — migrations write into tables that Storage, GoTrue and Realtime build on first boot. A migrate waits for all three, not for Postgres only. A bump of one of those images means regenerating `packages/dev/docker/service-schemas.sql` (`crbn migrate --dump-service-schemas`).

## Never

- Start one heavy command inside another (`heavy-lock` around the `erp` typecheck). It waits on its own parent, and every worktree waits behind it.
- Hardcode a port or a compose name. Ports come from the slot; names and shared ports from `src/topology.ts`; `~/.carbon` paths from `src/paths.ts`.
- Add a database step to a command. Add it to `databaseTasks`.
- Import `spinner` or `tasks` from `@clack/prompts`, or write app output with `sink.write`. Use `src/ui.ts` and `lineWriter`: a pipe gets one line per step, and a slow reader cannot fill memory.
- Register a subcommand in `bin/crbn`. The router runs from the main checkout; register it in `src/main.ts` only.

## How it connects

- apps — each app's Vite config calls `carbon` from `@carbon/dev/vite`. `vite.js` and `stack-state.js` are plain JavaScript because Vite loads them.
- Compose — every service has `restart: on-failure`, so a stack does not come back after a Docker restart. Only `crbn up` starts it. Images are pinned by digest: a bump changes the tag and the digest.

## Feature guides

- `packages/dev/docs/dev-shared-redis.md`: Dev shared Redis
- `packages/dev/docs/dev-shared-services.md`: Dev shared services
