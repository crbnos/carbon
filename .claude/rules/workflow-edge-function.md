---
paths: ["packages/database/supabase/functions/**"]
---

# Workflow: author a Supabase edge function

Applies when you add or change a Deno function in `packages/database/supabase/functions/<name>/index.ts`. One remains, `embedding` (gte-small vectors for search). Reach for a new one only when the work needs the edge runtime itself, such as its built-in model API.

## Do

- Put everything else in Node. Shared transactional writes are postings in the ERP module service files (`module-files.md`); MRP and scheduling are `@carbon/planning`; async side effects go through Inngest (`event-system.md`). Postgres sends its own Inngest events with `util.send_inngest_event`.
- Register it in `packages/database/supabase/config.toml` under `[functions.<name>]` with `enabled = true` and `verify_jwt = true`. A missing entry does not stop the deploy (CI deploys every directory); it only loses the per-function settings.
- Record-id rule. A function that takes a record id re-reads that record under `companyId` and answers 404 on a miss. The caller's credentials prove nothing about the ids in the body. The same rule applies to routes.
- Short-circuit `OPTIONS` with the CORS headers, validate the body, and answer errors as JSON.
- Work on a function with `crbn up --full`: the worktree's own edge runtime live-mounts this checkout's functions, and its gateway prefers it. Plain `crbn up` serves the shared runtime's copy (`packages/dev/docs/dev-shared-services.md`). Exercise it through the app or job path that calls it.

## Never

- Never call an edge function from Postgres.

## Copy from

- The whole shape (CORS, `requireCaller`, JSON errors, input limits): `packages/database/supabase/functions/embedding/index.ts`.
- A caller: `apps/erp/app/modules/shared/shared.service.ts`; a job caller: `embedRecords` in `packages/jobs/src/inngest/functions/events/embedding.ts`.
