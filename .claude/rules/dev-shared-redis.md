---
description: How Redis is configured, shared in dev, and consumed across Carbon
paths:
  - packages/kv/**
  - packages/dev/**
  - packages/env/src/index.ts
  - packages/dev/docker/docker-compose.dev.yml
---

# Dev shared Redis

How local development runs one Redis for every worktree and gives each worktree its own logical database.
The client, rate limiting and the fail-soft wrapper are in `packages/kv/AGENTS.md`.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests;
why a function does what it does is in its doc comment. If this file and the code disagree, the code is
right: fix this file.

## The rules are the test titles

```bash
cd packages/dev && pnpm exec vitest list src -t redis
cd packages/kv && pnpm exec vitest list
```

- No browser or database test covers dev Redis. `pnpm --filter @carbon/dev smoke` boots it, by hand.

Write a title as the rule, never as the mechanism.

## Rules no test proves yet

- A worktree slot gets a free index from 0 to 24 (`pickRedisDb`) and keeps it until `crbn down --purge`,
  `crbn remove` or `crbn prune` releases the slot.
- A teardown that wipes data (`crbn down --volumes` or `--purge`, `crbn reset`, `crbn remove`,
  `crbn up --run --volumes`) flushes only that worktree's index (`flushDb`).
- `flushDb` starts Redis first (`startSharedRedis`). A flush that still fails warns with the command
  to run, because the next worktree given the index would read the old keys, cached permissions included.
- A `carbon-redis` container started by `docker run` is stopped and removed before compose starts its
  own on the same volume (`removeStandaloneRedis`).

## Where to start reading

- The service: `redis` in `packages/dev/docker/docker-compose.shared.yml`.
- Names, port and pool size: `SHARED_CONTAINERS`, `SHARED_REDIS_VOLUME`, `SHARED_REDIS_PORT` and
  `REDIS_DB_MAX` in `packages/dev/src/topology.ts`.
- How many databases Redis starts with: `redisDatabasesNeeded`, written by `prepareShared`.
- The URL a worktree gets: `renderEnv` in `packages/dev/src/env.ts`.
- The flush: `flushDb` in `packages/dev/src/services/compose.ts`, called from `teardown`.

## Domain terms

- **One container, many databases** — `carbon-redis` on `127.0.0.1:6379`, shared by every worktree,
  isolated mode included. A worktree's `REDIS_URL` is `redis://localhost:6379/<index>`.
- **`REDIS_URL`** — the only Redis setting: a full URL, required and secret (`packages/env/src/schema.ts`).
  There is no host, port or password split and no default in code.
- **Database count** — `REDIS_DATABASES` in `~/.carbon/shared/.env`: the pool, or one past a higher
  index a slot still holds. A new count recreates only `redis`; the append-only file keeps the keys.
- **External volume** — `carbon-redis-data` is declared `external` and created by `ensureRedisVolume`,
  so compose never deletes it.
- **Redis after a Docker restart** — `restart: on-failure` restarts a crash only. Redis stays down until
  the next `crbn up`; the apps keep working because `@carbon/kv` fails soft.
- **Self-host Redis** — the Swarm stack runs its own `redis` service, reached at `redis://redis:6379`
  (see `.claude/rules/contrib-deploying-swarm.md`). Managed deployments set an external `REDIS_URL`.

## Never

- Never give a worktree its own Redis container. Use its index.
- Never release a slot's index without flushing it.
- Never hardcode the port, the container or the volume name. Read them from `src/topology.ts`.
- Never clear cached permissions with a key outside `@carbon/auth`. `getPermissionCacheKey` is internal
  to it; call `clearClaims(userIds)` from `@carbon/auth/users.server`.

## How it connects

- **`@carbon/kv`** — the one client (`redis`) and `Ratelimit`; see `packages/kv/AGENTS.md`.
- **`@carbon/auth`** — permission claims per user, sign-in rate limits, passkey challenges
  (`passkey.server.ts`) and email codes (`verification.server.ts`).
- **`@carbon/printing`** — printer configuration (`packages/printing/src/cache.server.ts`).
- **`@carbon/stripe`** — `packages/stripe/src/stripe.server.ts`.
- **`crbn up`** — boots Redis with the shared containers, or alone with the edge runtime in isolated mode.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/dev
pnpm exec turbo run typecheck --filter=@carbon/kv
```

## Design records

- `.claude/rules/dev-shared-services.md` — the other shared containers
- `packages/kv/AGENTS.md`, `packages/dev/AGENTS.md`
