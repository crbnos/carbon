# @carbon/jobs

Server-only Inngest functions: the event queue drain, integration syncs, notifications, workflow runs, scheduled jobs and long-running tasks.

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/jobs && pnpm exec vitest list
# Integration tests of this package's functions: run on every pull request
cd tests && pnpm exec vitest list integration/integrations integration/workflows
```

- More database tests import this package: `tests/integration/platform/` (backup scope, purge, scheduled companies), `tests/integration/invoicing/automate-invoice.test.ts` and `tests/integration/accounting/lease-reminders.test.ts`.
- There are no browser tests of a job. A job is proven by its unit and database tests only.
- `pnpm db:check:backups` answers one question: would existing customer backups still restore on this schema.

## Rules no test proves yet

- A message with an unknown handler type is archived, so it cannot stop the drain (`src/inngest/functions/events/queue.ts`).
- An embedding message that fails `MAX_READS` times is archived, not retried (`src/inngest/functions/events/embedding.ts`).
- A permission update with no `actorId` writes nothing (`src/inngest/functions/tasks/update-permissions.ts`).
- Project billing runs before contract billing, because the contract step ends a contract past its end date (`src/inngest/functions/scheduled/recurring-billing.ts`).
- One failed source or step of the daily billing job never skips the others (same file).
- A company's bucket is drained by listing before it is deleted, never with `emptyBucket`, and a failed drain keeps the bucket and the company (`removeCompanyFiles`, `src/inngest/functions/scheduled/purge-company.ts`).
- A workflow calculation whose read throws fails its node, never the walk (`runOperation`, `src/workflows/actions/operations.ts`).
- The step ids, their order and the result shape of the Ramp coordinator (`src/inngest/functions/integrations/ramp-sync.ts`) stay as they are when a family module changes.

## Where to start reading

`src/` paths are in this package.

- Every function, and so every trigger, cron and concurrency key: `src/inngest/index.ts`. Read the function's own file for its contract.
- Sending an event from app code: `trigger`, `batchTrigger` (`packages/lib/src/trigger.ts`).
- The queue drain and its fan-out by handler type: `src/inngest/functions/events/queue.ts`.
- One workflow run: `src/workflows/engine/execute.ts`, then `getOwnerClient`.
- Unattended invoicing: `findInvoicesToAutomate`, `postSalesInvoiceUnattended` (`packages/jobs/src/invoicing/automate-invoice.ts`). A person's send (Post with Email, or the invoice's Send) runs the `sales-invoice-send` function (`src/inngest/functions/tasks/sales-invoice-send.ts`), which calls `emailPostedInvoice` or `sendPostedInvoiceViaStripe`.
- Table export and bulk actions: `setTableJobHandlers`, `src/table-jobs/` (`packages/jobs/src/table-jobs/handlers.ts`).

## Domain terms

- Handler type — WEBHOOK, WORKFLOW, SYNC, SEARCH, AUDIT, EMBEDDING, ISSUE_SYNC or MOUNT_PUBLISH. The database constraint on `handlerType` and the queue dispatcher list the same values. Change both together.
- Posting — an ERP operation a job calls in-process through `posting` or `postingOrThrow`. The ERP registers each one at start with `registerPostings`. No HTTP call is made. A posting with a `client` runs as that caller, else as the system.
- Seam — this package cannot import `~/modules`. The ERP fills `setTableJobHandlers` and `setWorkflowDispatch` in `apps/erp/app/routes/api+/inngest.ts`.
- Owner-scoped client — a workflow reads and writes business data as its owner, tagged with the run id (`getOwnerClient`). The privileged database is for the run and step ledger only.
- Step id — the durable name of a step. Inngest replays a run by step id, so a renamed step runs again.
- Sweeper — a pg_cron job that sends an event only when its `util.*_has_work()` function finds work. The job itself has no cron.
- Concurrency key — Inngest counts every executing step of a function against the function's keys. `onshape-fetch` is its own function so that only it holds `ASSEMBLER_CONCURRENCY`.
- Process pool — one pool per Node process, shared with the app's requests (`getProcessPool`). `getJobDatabaseClient` returns the one client over it.
- Family — one Ramp record type (card, bill, reimbursement, repayment). The coordinator only orders the steps; the logic of a family is in its own `ramp-sync-*` file beside it.
- `--stage` — `db:check:backups` writes nothing when you run it. The pre-commit hook passes `--stage`, which rewrites and stages `packages/jobs/manifests/schema.json`.

## Never

- Import `@carbon/jobs/inngest` or `@carbon/jobs/integrations` into browser code. App code imports `@carbon/jobs` only, and `@carbon/jobs/url-guard` from a server action that checks a URL a person typed.
- Close the shared pool from a job function.
- Give a workflow action a service-role or untagged client for business data. It bypasses the owner's permissions and the loop guards.
- Read and replace the whole Ramp metadata object. Use `patchRampCursor`.
- Take a named import from a CommonJS package in a bare script in `src/scripts/`. Vite does not build a script, so the import fails to link. Load that graph with `createRequire`.
- Run several companies in one `step.run` of a cron, or let one company's failure throw out of the run. Give each company its own step and catch (`runIsolatedCompanyStep`).
- Read a key a `step.run` result just gained without a default: a run in flight at deploy replays the step's old memoized output, which lacks it.
- Read to decide or write the database in an Inngest function body outside `step.run`: the body re-runs after every step. Collect events in the step, then one `step.sendEvent`.
- Send a company's mail other than through `sendCompanyEmail` (or the `carbon/send-email` event), or an invoice through Stripe other than through `sendPostedSalesInvoiceViaStripe`. A sandbox company (`company.isSandbox`) delivers only to its employees and allowlist (`filterOutbound`), and both apply that gate. `carbon/outbound-mail-through-gate` fails a new sender.

## How it connects

- erp — serves the functions at `api+/inngest.ts`, fills the seams and registers the postings. This package never imports app code.
- database — triggers put changes on the queue (`dispatch_event_batch`). A job never writes the handler tables. The event system is not for data integrity; use a constraint or an interceptor.
- @carbon/lib — owns `trigger` and the `Events` type. An event name and its payload come from there.
- @carbon/ee — the Ramp, OEE and Onshape logic and the workflow catalog. A workflow action is declared in `packages/ee/src/workflows/catalog/` before it is written in `src/workflows/actions/`.
- @carbon/api — `posting` and `postingOrThrow`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
```

## Design records

- Queue and drain: `.claude/rules/event-system.md`
- Accounting sync: `packages/ee/src/accounting/docs/accounting-sync-handlers.md`
- Ramp: `packages/ee/src/ramp/AGENTS.md`
- Workflows: `packages/jobs/src/workflows/docs/workflow-engine.md`, `packages/jobs/src/workflows/docs/workflow-actions.md`, `packages/jobs/src/workflows/docs/workflow-matcher.md`, `packages/jobs/src/workflows/docs/workflow-integrations.md`
- OEE and Onshape: `packages/ee/src/oee/AGENTS.md`, `packages/ee/src/onshape/AGENTS.md`
- Backups: `packages/jobs/src/backups/AGENTS.md`
- Table jobs: `.claude/rules/table-csv-export.md`

## Feature guides

- `packages/jobs/src/workflows/docs/workflow-actions.md`: Workflow Actions and Operations
- `packages/jobs/src/workflows/docs/workflow-engine.md`: Workflow Engine
- `packages/jobs/src/workflows/docs/workflow-integrations.md`: Workflow Integrations (Activepieces pieces)
- `packages/jobs/src/workflows/docs/workflow-matcher.md`: Workflow Matcher
