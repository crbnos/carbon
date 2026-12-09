# @carbon/jobs

## Rules no test proves yet

- A message with an unknown handler type is archived, so it cannot stop the drain (`src/inngest/functions/events/queue.ts`).
- An embedding message that fails `MAX_READS` times is archived, not retried (`src/inngest/functions/events/embedding.ts`).
- A permission update with no `actorId` writes nothing (`src/inngest/functions/tasks/update-permissions.ts`).
- Project billing runs before contract billing, because the contract step ends a contract past its end date (`src/inngest/functions/scheduled/recurring-billing.ts`).
- One failed source or step of the daily billing job never skips the others (same file).
- The step ids, their order and the result shape of the Ramp coordinator (`src/inngest/functions/integrations/ramp-sync.ts`) stay as they are when a family module changes.

## Domain terms

- Handler type — WEBHOOK, WORKFLOW, SYNC, SEARCH, AUDIT, EMBEDDING or ISSUE_SYNC. The database constraint on `handlerType` and the queue dispatcher list the same values. Change both together.
- Posting — an ERP operation a job calls in-process through `posting` or `postingOrThrow`. The ERP registers each one at start with `registerPostings`. No HTTP call is made. A posting with a `client` runs as that caller, else as the system.
- Seam — this package cannot import `~/modules`. The ERP fills `setTableJobHandlers` and `setWorkflowDispatch` in `apps/erp/app/routes/api+/inngest.ts`.
- Owner-scoped client — a workflow reads and writes business data as its owner, tagged with the run id (`getOwnerClient`). The privileged database is for the run and step ledger only.
- Step id — the durable name of a step. Inngest replays a run by step id, so a renamed step runs again.
- Sweeper — a pg_cron job that sends an event only when its `util.*_has_work()` function finds work. The job itself has no cron.
- Concurrency key — Inngest counts every executing step of a function against the function's keys. `onshape-fetch` is its own function so that only it holds `ASSEMBLER_CONCURRENCY`.

## Never

- Import `@carbon/jobs/inngest` or `@carbon/jobs/integrations` into browser code. App code imports `@carbon/jobs` only.
- Close the shared pool from a job function.
- Give a workflow action a service-role or untagged client for business data. It bypasses the owner's permissions and the loop guards.
- Read and replace the whole Ramp metadata object. Use `patchRampCursor`.
- Take a named import from a CommonJS package in a bare script in `src/scripts/`. Vite does not build a script, so the import fails to link. Load that graph with `createRequire`.
- Run several companies in one `step.run` of a cron, or let one company's failure throw out of the run. Give each company its own step and catch (`runIsolatedCompanyStep`).
- Read a key a `step.run` result just gained without a default: a run in flight at deploy replays the step's old memoized output, which lacks it.
- Read to decide or write the database in an Inngest function body outside `step.run`: the body re-runs after every step. Collect events in the step, then one `step.sendEvent`.

## How it connects

- database — triggers put changes on the queue (`dispatch_event_batch`). A job never writes the handler tables. The event system is not for data integrity; use a constraint or an interceptor.
- @carbon/ee — the Ramp, OEE and Onshape logic and the workflow catalog. A workflow action is declared in `packages/ee/src/workflows/catalog/` before it is written in `src/workflows/actions/`.

## Feature guides

- `packages/jobs/src/workflows/docs/workflow-actions.md`: Workflow Actions and Operations
- `packages/jobs/src/workflows/docs/workflow-engine.md`: Workflow Engine
- `packages/jobs/src/workflows/docs/workflow-integrations.md`: Workflow Integrations (Activepieces pieces)
- `packages/jobs/src/workflows/docs/workflow-matcher.md`: Workflow Matcher
