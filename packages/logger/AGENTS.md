# @carbon/logger

## Rules no test proves yet

- With no `OTEL_EXPORTER_OTLP_ENDPOINT`, `createTracing` returns no instrumentation and `queryLog` is `undefined`.
- A request body is captured only when the `debug` level is on (`requestMiddleware`). The tests cover what is captured, not the level.

## Domain terms

- Category — one segment per argument, never `"a/b"`. Packages use the package name, the ERP `getLogger("erp", module)`, jobs `getLogger("jobs", fn)`. One module-level logger per file.
- The layer that handles a failure logs it. A helper that throws or returns the failure does not log it too. The `error()` result helper of `@carbon/auth` logs what it returns, so a route does not log before it.
- `oncePerRead` — memoizes on GET, HEAD and OPTIONS only. Use it for anything read from the database: an action and its loader revalidation run in one request, so `oncePerRequest` would serve the rows from before the write. `oncePerRequest` is for values that are not database state.
- `ctx.logger` — Inngest's logger, same call shape. Use it inside a function body: Inngest drops its lines on replay.
- `describeRequest` — names the request span and the access log for a route that serves many things on one path. Only known function ids and operation names go into a span name, never an id or a file path.
- Not traced — Redis, the wait for a pooled connection inside a query span, and HTTP through Node's `http` module instead of `fetch`.

## Never

- Depend on `@carbon/env`. It throws at load on a missing variable, and logging must import anywhere; `src/env.ts` reads the variables raw.
- Record bound query parameters, ids or file paths in a span name or attribute.
- Change the sinks, the category root, the default levels or add an exporter without asking: each changes every log line or the deploy.
- Move requestMiddleware work (headers, request context, body) into React Router instrumentations: they get a read-only request and context. Merge middlewares instead.

## How it connects

- Every app — `entry.server.tsx` imports `@carbon/logger/configure.server` as its first import and exports `handleServerError` as `handleError`. `requestMiddleware` is first in the root `middleware`. The browser needs no setup.
- Imports no workspace package at run time.
