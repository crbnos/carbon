---
paths: ["packages/database/supabase/functions/**"]
---

# Workflow: author a Supabase edge function

Applies when you add or change a Deno function in `packages/database/supabase/functions/<name>/index.ts`.
One remains, `embedding` (gte-small vectors for search). Reach for a new one only when the work needs the
edge runtime itself, such as its built-in model API.

## Do

- Put everything else in Node. Shared transactional writes are postings in the ERP module service files
  (`module-files.md`); MRP and scheduling are `@carbon/planning`; async side effects go through Inngest
  (`event-system.md`). Postgres sends its own Inngest events with `util.send_inngest_event`.
- Keep a function self-contained: it imports nothing outside its own directory. Use inline `npm:`, `jsr:`
  or `node:` specifiers with pinned versions, and copy the few helper lines (CORS headers, JSON response,
  caller check) into the function.
- Scaffold with `pnpm db:function:new <name>`.
- Register it in `packages/database/supabase/config.toml` under `[functions.<name>]` with `enabled = true`
  and `verify_jwt = true`. A missing entry does not stop the deploy (CI deploys every directory); it only
  loses the per-function settings.
- Authorize the caller inside the function. `verify_jwt` checks only the signature, and the anon key in
  the apps' HTML is a valid JWT. Define and call `requireCaller` (users, API keys, servers) or
  `requireServiceRole` (servers only); copy `requireCaller` from `embedding`.
- **Record-id rule.** A function that takes a record id re-reads that record under `companyId` and answers
  404 on a miss. The caller's credentials prove nothing about the ids in the body. The same rule applies
  to routes.
- Short-circuit `OPTIONS` with the CORS headers, validate the body, and answer errors as JSON.
- Start every new file with the AGPL SPDX header (`pnpm --filter @carbon/checks license-headers`).
- Call it with `client.functions.invoke("<name>", { body })`.
- Work on a function with `crbn up --full`: the worktree's own edge runtime live-mounts this checkout's
  functions, and its gateway prefers it. Plain `crbn up` serves the shared runtime's copy
  (`packages/dev/docs/dev-shared-services.md`). Exercise it through the app or job path that calls it.

## Never

- Never import a workspace package (`@carbon/*`) or a path outside the function's folder. There is no
  `functions/lib/` or `functions/shared/`, and `functions/deno.json` has no import map.
- Never rely on `verify_jwt` alone.
- Never call an edge function from Postgres.

## Enforced by a check

- The function calls `requireCaller` or `requireServiceRole`: `edge-function-authorizes-caller`.
- No import reaches outside the function's folder, and `deno check --no-lock */index.ts` passes: the
  `edge-functions` job in `.github/workflows/check.yml`.
- The SPDX header: `spdx-license-header`.

## Copy from

- The whole shape (CORS, `requireCaller`, JSON errors, input limits):
  `packages/database/supabase/functions/embedding/index.ts`.
- A caller: `apps/erp/app/modules/shared/shared.service.ts`; a job caller: `embedRecords` in
  `packages/jobs/src/inngest/functions/events/embedding.ts`.

## Terms

- **Deploy** — all at once. On a push to `main` that touches `packages/database/supabase/**`, CI runs
  `supabase functions deploy` with no name (`ci/src/migrations.ts`). Self-hosted instances sync through
  `.github/workflows/functions.yml`. Merging to `main` ships it.

## See also

- `packages/dev/docs/dev-shared-services.md` — the shared edge runtime
- `.claude/rules/event-system.md`, `.claude/rules/module-files.md`
