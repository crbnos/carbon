---
name: inngest
description: "Use when writing, reviewing or debugging Inngest functions in @carbon/jobs: steps, events, retries, concurrency, throttle, debounce, waitForEvent. Inngest v3 syntax, not v4."
---

# inngest — platform reference (v3, as Carbon runs it)

Distilled from Inngest's official skill set, corrected to the **v3 API Carbon uses** (`inngest` v3, see `packages/jobs/package.json`; the client is `packages/lib/src/inngest/client.ts`). Repo wiring (where functions live, registration, PGMQ event system) is in `packages/jobs/AGENTS.md` and `.claude/rules/event-system.md` — this skill is the platform semantics.

## The one mental model that prevents most bugs

The handler re-runs from the top on every `step.run`: put all non-determinism (API/DB calls, `Date.now()`, `Math.random()`, UUIDs) inside a step.

## v3 vs v4 — Carbon is v3; most internet examples are v4

| Concept | v3 (Carbon — USE THIS) | v4 (do NOT copy) |
| --- | --- | --- |
| Function shape | `createFunction({ id, ... }, { event: "x" }, handler)` — trigger is the 2nd positional arg | `triggers: [...]` inside the first arg |
| Multiple triggers | supported: pass an array as the 2nd positional arg | `triggers: [{event}, {cron}]` inside the first arg |
| Event typing | `EventSchemas` + the `Events` type in `packages/lib/src/events.ts` | `eventType()` / `staticSchema<T>()` |
| Testing | no `@inngest/test` (needs v4) — test handlers as plain functions with mocked services | `InngestTestEngine` |
| Local dev mode | v3 defaults to dev mode locally | v4 defaults to Cloud; needs `INNGEST_DEV=1` |
| Not in v3 | — | `step.ai`, `step.waitForSignal`, checkpointing, native realtime, `group.parallel()` |

## Function config (all keys go in the first argument)

Example: `packages/jobs/src/inngest/functions/tasks/assembly-convert.ts`.

Other config keys, all optional: `idempotency: "event.data.cartId"` (one run per key per 24h), `cancelOn: [{ event, if }]`, `timeouts: { start, finish }`, and the flow-control keys below. Real examples: `packages/jobs/src/inngest/functions/tasks/*.ts`.

## Steps

- `step.waitForEvent` returns `null` on timeout (always check) and only catches events sent after the wait starts.
- **CEL convention** (`waitForEvent.if`, `cancelOn.if`): `event` = the original triggering event, `async` = the incoming event being matched. `if: 'event.data.jobId == async.data.jobId'`.
- **Parallel:** create steps unawaited, then `await Promise.all([...])`.
- **Wrap in a step:** anything non-deterministic or independently retriable. **Don't wrap:** pure computation, validation, branching — and don't over-granularize (each step ≈ one HTTP round trip).

## Events

- Payload: `{ name, data, id?, ts?, v? }`. Send with `inngest.send(...)` → `{ ids }`; batch ≤512KB.
- **`id` = 24h dedupe key.** `id: `plan-done-${jobId}`` — one processing per id per event name. Make it instance+type specific, never a bare entity id.
- `ts` (Unix ms) in the future = delayed delivery; also fixes ordering in a batch.
- Naming: `domain/noun.verb`, past tense. Carbon's house style is the flatter `carbon/<task-name>` — follow the codebase, and register the type in the `Events` type (`packages/lib/src/events.ts`) so functions are typed.
- Fan-out: N functions may trigger on one event; they run/fail/replay independently.
- System events you can subscribe to: `inngest/function.failed` (data has `function_id`, `run_id`, `error`), `inngest/function.finished`, `inngest/function.cancelled`.

## Flow control — pick by what happens to excess work

Memorize: **throttle delays, rateLimit drops, debounce keeps-last; concurrency caps execution, throttle caps starts.** Combine mechanisms (e.g. Carbon's assembly jobs: global + per-company concurrency).

## Error handling

- `throw new NonRetriableError("msg")` (`import { NonRetriableError } from "inngest"`) — permanent failures: validation, not-found, auth, "the service is down and retrying just holds rows in Processing" (see the fail-fast pattern in `assembly-convert.ts`).
- `throw new RetryAfterError("msg", "30s" | date)` — honor upstream 429/503 backoff.

## Local dev

- Dev server runs in the Carbon stack (`crbn up`; `INNGEST_BASE_URL` in `.env.local`, UI at that port). Standalone: `npx inngest-cli@latest dev`.
- Send a test event by hand: `curl -X POST $INNGEST_BASE_URL/e/dev -H 'content-type: application/json' -d '{"name":"carbon/x","data":{}}'` (any event-key segment works locally).
- Services outside the JS app (e.g. the Rust assembler) push events to the same ingest URL — that's `INNGEST_EVENT_KEY`/`INNGEST_EVENT_URL` on the assembler.
