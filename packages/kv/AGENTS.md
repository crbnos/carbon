# @carbon/kv

The Redis client and what is built on it: rate limiting, account lockout, leases and the shared feature-flags store. Redis is a cache here, never the source of truth.

## Rules no test proves yet

- Importing the package with `REDIS_URL` unset throws (`src/client.ts`).

## Domain terms

- Fail soft — when Redis is unreachable or slower than `REDIS_TIMEOUT_MS`, a read answers `null`, a collection read an empty list, a write `null`, and a pipeline an empty list. Treat `null` as a cache miss and read the database.
- Fail open — when Redis is down, `Ratelimit` and `AccountLockout` let the request through. A cache outage never blocks sign-in.

## Never

- Create another Redis client. Use `redis`.
- Wrap a `redis` call in try/catch for connectivity. The client already answers with the fallback.
- Read `null` from a write as proof that it was refused or that a lock is held.
- Store large values. This is for caches, counters and small state.
- Change the connection options or the Lua in `src/ratelimit/scripts.ts` without asking. Every consumer shares them.

## How it connects

- API key rate limiting is not here: it is Postgres, in `packages/database/src/ratelimit.ts`.
