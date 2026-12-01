# @carbon/logger

The one logger for browser and Node (LogTape), the request scope every server
log line and memo lives in, and OpenTelemetry tracing. It replaces `console`.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/logger && pnpm exec vitest list
```

- No folder of `e2e/database/` tests this package.
- `no-interpolated-error-log` (`ci/checks/`) fails an error log whose message
  interpolates a value.

Write a title as the rule ("does NOT memoize on a mutating request"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- With no `OTEL_EXPORTER_OTLP_ENDPOINT`, `createTracing` returns no
  instrumentation and `queryLog` is `undefined`.
- A call's own property wins over the request's (`addLogContext`), so a loop
  over companies passes its own `companyId`.
- A request body is captured only when the `debug` level is on
  (`requestMiddleware`). The tests cover what is captured, not the level.
- A logger works before `ensureLoggingConfigured` runs: `getLogger` configures
  a console fallback.

## Where to start reading

- A logger: `getLogger` in `src/logger.ts`.
- The request scope and the two memos: `oncePerRequest`, `oncePerRead` in
  `src/context.server.ts`.
- Request id, access log, body capture: `requestMiddleware`; what an app logs
  for a thrown error: `handleServerError` (`src/middleware.server.ts`).
- Sinks and formatters: `ensureLoggingConfigured`.
- Traces: `createTracing`, `timedMiddleware`, `fetchSpanName`, `queryLog` in
  `src/tracing.server.ts`; `withSpan` in `src/span.ts`.

## Domain terms

- **Category** — one segment per argument, never `"a/b"`. Packages use the
  package name, the ERP `getLogger("erp", module)`, jobs
  `getLogger("jobs", fn)`. One module-level logger per file.
- **Message** — a fixed sentence; values go in the properties. Error spans
  group by the message, so an interpolated value splits one error into many.
  An error goes under the `error` property, as the error itself.
- **`warning`** — the level name. The `Logger` type has no `warn`.
- **The layer that handles a failure logs it.** A helper that throws or
  returns the failure does not log it too. The `error()` result helper of
  `@carbon/auth` logs what it returns, so a route does not log before it.
- **`oncePerRead`** — memoizes on GET, HEAD and OPTIONS only. Use it for
  anything read from the database: an action and its loader revalidation run
  in one request, so `oncePerRequest` would serve the rows from before the
  write. `oncePerRequest` is for values that are not database state.
- **Request log context** — `requestId` on every line of a request, then
  `companyId` and `userId` once the caller is known (`addLogContext`).
- **`ctx.logger`** — Inngest's logger, same call shape. Use it inside a
  function body: Inngest drops its lines on replay.
- **Redaction** — matched fields are masked, not deleted, and `email`, `phone`
  and `address` stay visible (`REDACT_FIELD_PATTERNS`).
- **`describeRequest`** — names the request span and the access log for a
  route that serves many things on one path. Only known function ids and
  operation names go into a span name, never an id or a file path.
- **Not traced** — Redis, the wait for a pooled connection inside a query
  span, and HTTP through Node's `http` module instead of `fetch`.

## Never

- Import a `.server.ts` module of this package from client code. The package
  root and `./span` are the browser-safe ones.
- Depend on `@carbon/env`. It throws at load on a missing variable, and
  logging must import anywhere; `src/env.ts` reads the variables raw.
- Record bound query parameters, ids or file paths in a span name or
  attribute.
- Change the sinks, the category root, the default levels or add an exporter
  without asking: each changes every log line or the deploy.
- Move requestMiddleware work (headers, request context, body) into React Router instrumentations: they get a
  read-only request and context. Merge middlewares instead.

## How it connects

- **Every app** — `entry.server.tsx` imports `@carbon/logger/configure.server`
  as its first import and exports `handleServerError` as `handleError`.
  `requestMiddleware` is first in the root `middleware`. The browser needs no
  setup.
- **erp, mes** — also export `createTracing` as `instrumentations` and wrap
  the root list in `timedMiddleware`. The flush for a host that suspends the
  process is passed in by the app (`afterRequest`), not written here.
- **@carbon/auth** — adds the caller to the log context and binds its
  Supabase clients to the request scope.
- **@carbon/lib** — passes `createInngestLogger` to the Inngest client.
- **Kysely clients** — take `queryLog` as their `log` hook.
- **Deno code** (the `embedding` edge function) cannot import this package and
  uses `console`.
- Imports no workspace package at run time.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/logger
```

## Design records

None. Tracing is configured by the standard `OTEL_*` variables, read by the
OpenTelemetry SDK itself; any OTLP backend works.
