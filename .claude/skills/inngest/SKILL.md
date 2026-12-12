---
name: inngest
description: "Use when writing, reviewing or debugging Inngest functions in @carbon/jobs: steps, events, retries, concurrency, throttle, debounce, waitForEvent. Inngest TypeScript SDK v4, as Carbon configures it."
---

# inngest — platform reference (v4, as Carbon runs it)

Distilled from Inngest's official docs for the **v4 SDK Carbon uses** (`inngest@^4.27.0` in `packages/jobs` and `apps/erp`, `4.27.0` in `packages/lib`; the client is `packages/lib/src/inngest/client.ts`, the serve route `apps/erp/app/routes/api+/inngest.ts`). Repo wiring (where functions live, registration, PGMQ event system) is in `packages/jobs/AGENTS.md` and `.claude/rules/event-system.md` — this skill is the platform semantics.

## The one mental model that prevents most bugs

Each `step.run` is a separate HTTP invocation. The handler **re-runs from the top on every step**; completed steps return memoized results instead of re-executing. Therefore ALL non-determinism — API/DB calls, `Date.now()`, `Math.random()`, UUIDs, logging you don't want duplicated — must live **inside** a step. Code outside steps executes again on every invocation.

## How Carbon configures v4

| Setting | Carbon | Why |
| --- | --- | --- |
| `checkpointing` | `false` on the client; opted into per function (`ONSHAPE_CHECKPOINTING`) | single steps run for minutes (MRP per company, backups), past what one Vercel request may last |
| `sessionPropagation`, `aiMetadata` | `false` | the self-hosted server (`inngest/inngest:v1.19.4`) predates sessions (v1.31.0) |
| `streaming` (serve) | unset (`false`) | the ERP runs on Vercel's Node runtime, where v3's `"allow"` never streamed either |
| Mode | `INNGEST_DEV=1` in the dev and test stacks | v4 defaults to Cloud mode |
| Internal SDK logs | go to the client `logger` object-first, `({ err, ... }, text)` | `packages/logger/src/inngest.ts` logs them as values, `err` as `error` |

A function's own `checkpointing` overrides the client's. Turning any of these on is a behaviour change: decide it on purpose, not in passing.

## Function config (triggers go in the options)

```typescript
inngest.createFunction(
  {
    id: "assembly-convert", // permanent; changing it = new function
    retries: 2, // per-STEP retries (2 retries = 3 attempts)
    concurrency: [{ limit: 4 }, { key: "event.data.companyId", limit: 2 }],
    triggers: { event: "carbon/assembly-convert" }, // or { cron: "*/2 * * * *" }, { event, if: "<CEL>" }, or an array of them
    onFailure: async ({ event, error }) => {
      /* after ALL retries exhausted */
    }
  },
  async ({ event, step, logger, attempt }) => {
    /* ... */
  }
);
```

Other config keys, all optional: `idempotency: "event.data.cartId"` (one run per key per 24h), `cancelOn: [{ event, if }]`, `timeouts: { start, finish }`, `checkpointing`, and the flow-control table below. Real examples: `packages/jobs/src/inngest/functions/tasks/*.ts`.

## Event typing

`event.data` of a plain `{ event: "x" }` trigger is `Record<string, any>`: property reads are `any`, but it does not assign to a payload type. When the handler needs the type, give the trigger a type-only schema (no runtime validation):

```typescript
import { staticSchema } from "inngest";
import type { Events } from "@carbon/lib/events";

triggers: {
  event: "carbon/print-job",
  schema: staticSchema<Events["carbon/print-job"]["data"]>()
}
```

`Events` (`packages/lib/src/events.ts`) is what `trigger()` sends. A function other functions `step.invoke` takes its own input type instead (`staticSchema<SyncOnshapeElementInput>()`), so the invoke's `data` is checked against it. `staticSchema<T>` needs `T` to be a type alias, not an interface.

## Steps

| Method | Signature | Semantics |
| --- | --- | --- |
| run | `step.run(id, fn)` | Retriable unit; result persisted. IDs reusable in loops (auto-indexed). Renaming an ID after deploy forces re-execution. |
| sleep | `step.sleep(id, "24h")` / `step.sleepUntil(id, date)` | Durable delay, zero compute while sleeping. |
| waitForEvent | `step.waitForEvent(id, { event, timeout, match \| if })` | Pauses for a matching event. **Returns `null` on timeout — always check.** Only catches events sent AFTER the wait starts. |
| sendEvent | `step.sendEvent(id, payload \| payload[])` | Fan-out / trigger others. Prefer over `inngest.send()` inside functions. |
| invoke | `step.invoke(id, { function, data })` | Call another function, await its typed result. Pass the function, not its id. |

- **CEL convention** (`waitForEvent.if`, `cancelOn.if`): `event` = the original triggering event, `async` = the incoming event being matched. `if: 'event.data.jobId == async.data.jobId'`.
- **Parallel:** create steps unawaited, then `await Promise.all([...])`. `Promise.*` waits for every step to settle; for race semantics use `group.parallel({ mode: "race" }, ...)`.
- **Wrap in a step:** anything non-deterministic or independently retriable. **Don't wrap:** pure computation, validation, branching — and don't over-granularize (each step ≈ one HTTP round trip without checkpointing; step count is the real budget, see limits).
- **Limits:** 1000 steps/run, 4MB per step output, 32MB total run state. Approaching them → split with `step.invoke` / `step.sendEvent`. (This is why Carbon's assembly-plan pipeline is event-driven submit/finalize, not a poll loop.)

## Events

- Payload: `{ name, data, id?, ts?, v? }`. Send with `inngest.send(...)` → `{ ids }`; batch ≤512KB. A failed send is tried 5 times with backoff (about 1.5 s) before it rejects; there is no option for it.
- **`id` = 24h dedupe key.** `id: `plan-done-${jobId}`` — one processing per id per event name. Make it instance+type specific, never a bare entity id.
- `ts` (Unix ms) in the future = delayed delivery; also fixes ordering in a batch.
- Naming: `domain/noun.verb`, past tense. Carbon's house style is the flatter `carbon/<task-name>` — follow the codebase, and register the type in the `Events` type (`packages/lib/src/events.ts`).
- Fan-out: N functions may trigger on one event; they run/fail/replay independently.
- System events you can subscribe to: `inngest/function.failed` (data has `function_id`, `run_id`, `error`), `inngest/function.finished`, `inngest/function.cancelled`.

## Flow control — pick by what happens to excess work

| Mechanism | Limits | Excess events are… | Shape |
| --- | --- | --- | --- |
| `concurrency` | active step execution (waiting/sleeping runs don't count) | queued | `5` or `[{ key: "event.data.companyId", limit: 2 }]` |
| `throttle` | run starts over time | **delayed** | `{ limit, period: "60s", burst?, key? }` |
| `rateLimit` | run starts, hard cap | **dropped** | `{ limit, period: "4h", key? }` |
| `debounce` | one run after events stop | superseded — **last wins** | `{ period: "5m", key?, timeout? }` |
| `singleton` | one run per key | `mode:"skip"` drops new / `mode:"cancel"` kills old | `{ key, mode }` |
| `priority` | queue order | — | `{ run: "event.data.tier=='vip' ? 120 : 0" }` (seconds ahead) |
| `batchEvents` | groups events into one run | batched; handler gets `{ events }` | `{ maxSize: 100, timeout: "30s", key? }` |

Memorize: **throttle delays, rateLimit drops, debounce keeps-last; concurrency caps execution, throttle caps starts.** Combine mechanisms (e.g. Carbon's assembly jobs: global + per-company concurrency).

## Error handling

- A thrown error retries **that step** (exponential backoff + jitter, independent per step). `retries: N` = N+1 attempts.
- `throw new NonRetriableError("msg")` (`import { NonRetriableError } from "inngest"`) — permanent failures: validation, not-found, auth, "the service is down and retrying just holds rows in Processing" (see the fail-fast pattern in `assembly-convert.ts`).
- `throw new RetryAfterError("msg", "30s" | date)` — honor upstream 429/503 backoff.
- A step that exhausts retries throws into the handler — `try/catch` it to run fallback steps; uncaught, the function fails → `onFailure` runs and `inngest/function.failed` is emitted.

## Testing

Test the business logic as plain functions first. To test what a function does with its steps, run it with `@inngest/test`'s `InngestTestEngine` (in `@carbon/jobs`): `execute()` runs it to the end, `executeStep(id)` up to one step, and `ctx.step.*` are spies that record each step once, in order (`state` is keyed by hashed ids). A helper that takes `step` is run inside a small `inngest.createFunction` in the test, as in `accounting-auth-failure.test.ts`. Two limits in 1.0.0:

- It models no retries: a step's first failure ends the run, and a mocked step that throws does too. A step Inngest has given up on is a stand-in whose `run` rejects.
- A mocked `waitForEvent` fails under inngest 4 ([inngest/inngest-js#1652](https://github.com/inngest/inngest-js/issues/1652)), so a wait is tested with a typed stand-in step, as in `onshape-sync-element.test.ts`.

The integration tests check what the code under test sends through `tests/helpers/inngest-receiver.ts`.

## Local dev

- Dev server runs in the Carbon stack (`crbn up`; `INNGEST_BASE_URL` in `.env.local`, UI at that port). Standalone: `pnpm dlx inngest-cli@latest dev`.
- Send a test event by hand: `curl -X POST $INNGEST_BASE_URL/e/dev -H 'content-type: application/json' -d '{"name":"carbon/x","data":{}}'` (any event-key segment works locally).
- Services outside the JS app (e.g. the Rust assembler) push events to the same ingest URL — that's `INNGEST_EVENT_KEY`/`INNGEST_EVENT_URL` on the assembler.

## Middleware (only when a concern is truly cross-cutting)

`new Inngest({ middleware: [...] })`. Useful ones: `dependencyInjectionMiddleware` (inject shared clients into handler ctx), `@inngest/middleware-encryption`, `@inngest/middleware-sentry`. v4 middleware is class-based (`Middleware`); check the installed types before copying an example.
