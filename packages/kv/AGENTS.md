# @carbon/kv

The Redis client and what is built on it: rate limiting, account lockout,
leases and the shared feature-flags store. Redis is a cache here, never the
source of truth.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/kv && pnpm exec vitest list
```

No test in `e2e/database/` covers this package. Tests there use `redis` to
clear what an operation cached.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Importing the package with `REDIS_URL` unset throws (`src/client.ts`).
- A process has one client, kept on the global object across reloads.
- `redisFlagsStore` keeps one flags document per source in Redis, with a
  refresh lease beside it.

## Where to start reading

- Why a command never throws: `withResilience` in `src/resilient.ts`.
- Rate limits: `Ratelimit` and its three algorithms.
- Locking an account after failed sign-ins: `AccountLockout`.
- One worker at a time: `withLease` in `src/lease.ts`.
- The flags store: `redisFlagsStore`.

## Domain terms

- **Fail soft** — when Redis is unreachable or slower than `REDIS_TIMEOUT_MS`,
  a read answers `null`, a collection read an empty list, a write `null`, and
  a pipeline an empty list. Treat `null` as a cache miss and read the database.
- **Fail open** — when Redis is down, `Ratelimit` and `AccountLockout` let the
  request through. A cache outage never blocks sign-in.
- **Rate limit answer** — the limiter only reports. The caller answers 429
  when `success` is false.
- **Refund** — gives back a token that `limit` took, for a caller that takes
  one before it knows the attempt counts.
- **Lease** — a lock with an owner that lapses when its holder stops renewing.
  An unavailable Redis is reported as unavailable, never as held.
- **Lockout level** — each repeat offense doubles the lock, up to a cap, and
  earlier offenses are forgotten after a day.
- **Duration** — a string such as "10 s" or "1 m" (`Duration`).

## Never

- Create another Redis client. Use `redis`.
- Wrap a `redis` call in try/catch for connectivity. The client already
  answers with the fallback.
- Read `null` from a write as proof that it was refused or that a lock is held.
- Store large values. This is for caches, counters and small state.
- Change the connection options or the Lua in `src/ratelimit/scripts.ts`
  without asking. Every consumer shares them.

## How it connects

- **@carbon/env** — gives `REDIS_URL` and the `FlagsStore` interface this
  package implements. This package imports only it and `@carbon/logger`.
- **@carbon/auth** — caches permission claims per user
  (`getPermissionCacheKey`) and limits sign-in.
- **@carbon/printing** — caches printer configuration.
- **apps, jobs, ee, api, lib, stripe** — use `redis` and the limiters.
- API key rate limiting is not here: it is Postgres, in
  `packages/database/src/ratelimit.ts`.
- `@carbon/config`'s Vitest preset sets a stub `REDIS_URL`, so a test can
  import this package without mocking it.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/kv
```

## Design records

- `packages/kv/README.md`
- `packages/dev/docs/dev-shared-redis.md` — Redis in local development.
