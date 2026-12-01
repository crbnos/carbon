---
paths:
  - "packages/database/supabase/migrations/**"
  - "packages/jobs/src/inngest/functions/events/**"
  - "packages/database/src/event.ts"
---

# Event System

How a database write reaches background work: statement triggers queue events in
PGMQ, Postgres pushes a wake to Inngest, and the `event-queue` function drains
the queue and fans out to one handler per `handlerType`. How to add a handler or
wire a table: `workflow-event-system.md`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Handlers: packing, diffs, snapshots, search plans, webhook body and transport
cd packages/jobs && pnpm exec vitest list src/inngest/functions/events
# Attachments rendered to SQL
cd packages/database && pnpm exec vitest list src/event-system
# The database has exactly what attachments.ts declares. Every pull request
cd e2e && pnpm exec vitest list database/platform/event-attachments
```

- What Postgres alone decides: `e2e/database/sql/event-record-id.test.sql`
  (record ids and UPDATE pairing for every evented table),
  `e2e/database/sql/event-subscription-authz.test.sql` (who may manage a
  subscription), `e2e/database/sql/scheduled-job-sweeps.test.sql` (the wakes).

Write a title as the rule ("sends an item larger than the budget on its own"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A transaction wakes the drainer at most once (`dispatch_event_batch`, through
  the transaction-local `carbon.event_wake_sent`).
- The `event-queue-sweeper` cron re-wakes the drainer every minute while visible
  messages wait (`util.sweep_event_queue`).
- An UPDATE that changes only `updatedAt`, `updatedBy` or `embedding` is not
  queued for AUDIT, SEARCH or EMBEDDING. WEBHOOK, WORKFLOW and SYNC still get it.
- A webhook error is counted once per event, on the final attempt
  (`increment_webhook_error`).
- An embedding message that fails permanently, or is read `MAX_READS` times, is
  archived (`embeddingQueueFunction`).

## Where to start reading

- The SQL, one file per function: `packages/database/src/event-system/functions/`.
  Start with `dispatch_event_batch.sql`.
- Which functions run on which table: `packages/database/src/event-system/attachments.ts`;
  interceptor bodies in `packages/database/src/event-system/handlers/`.
- The message shape and the subscription helpers: `packages/database/src/event.ts`.
- The drainer: `eventQueueFunction` (`packages/jobs/src/inngest/functions/events/queue.ts`).
- One handler per type in the same folder: `webhook.ts`, `workflow.ts`,
  `sync.ts`, `search.ts`, `audit.ts`, `embedding.ts`, `issue-sync.ts`.

## Domain terms

- **Subscription** — an `eventSystemSubscription` row: which company, table and
  operations go to which handler. A table with triggers but no subscription
  queues nothing. Unique on `(companyId, name, table)`.
- **Handler type** — WEBHOOK, WORKFLOW, SYNC, SEARCH, AUDIT, EMBEDDING,
  ISSUE_SYNC. SYNC pushes accounting records to the provider
  (`packages/ee/src/accounting/docs/accounting-sync-handlers.md`); WORKFLOW feeds the matcher
  (`packages/jobs/src/workflows/docs/workflow-matcher.md`); AUDIT writes the audit log (`audit-log-system.md`).
- **Interceptor** — a function run inline by the BEFORE ROW or AFTER ROW
  dispatcher, for data integrity. Subscriptions are async (seconds; a minute if a
  wake is lost), so never use one where the write itself must be right.
- **Statement handler** — attached with `attach_statement_handler`, reading the
  transition tables. It must branch on `TG_OP`, and it runs even when the table
  has no subscription (`itemLedger` keeps `itemStockQuantities` this way).
- **`actorId` and `workflowRunId`** — read from the caller's JWT by
  `dispatch_event_batch()`. Both are null on a direct Kysely connection; the
  audit handler then falls back to the row's own `updatedBy`/`createdBy`.
- **Vault secret `inngest_event_url`** — `<base>/e/<eventKey>`, written by
  `set_inngest_event_url`. Unset, every wake is a no-op and events never process.
  The ERP keeps the key current on each Inngest registration
  (`set_inngest_event_config` in `apps/erp/app/routes/api+/inngest.ts`); seed,
  local setup, restore and self-host deploy set it too.
- **Why `util`, not `public`** — a public function is a PostgREST RPC, and an API
  role calling anything that reaches `net.http_post` can crash the backend before
  any privilege check. The API roles have no USAGE on `util`. Put a helper that
  sends HTTP, or one the API must not call, in `util`.
- **Wake-only-with-work** — scheduled jobs (notification digest, workflow run
  retention, timesheet missing time, kanban levels) are pg_cron sweeps that send
  their Inngest event only when a SQL check finds work (`util.*_has_work()`).
- **Customer webhook** — Settings → Webhooks. The `sync_webhook_subscription`
  interceptor derives the subscription from the `webhook` row. The body
  `{type, record, old?, companyId, table, eventId}` is a public contract
  (`docs/content/docs/building/webhooks.mdx`); `eventId` is the de-dup key.
  Every delivery is signed with the webhook's own secret (`Carbon-Signature`).

## Never

- Define an event-system function or a trigger attachment in a migration. Edit
  its file and ship it with `pnpm --filter @carbon/database authz migration <name>`
  (`no-authz-ddl-in-migrations` fails otherwise; see `authz-manifest.md`).
- Write an interceptor as SECURITY DEFINER. Write it SECURITY INVOKER: the
  dispatchers run it as the owner, and a direct RPC call stays under RLS.
- Add a parameter to `attach_event_trigger` without dropping the old signature
  first. A sibling overload breaks every call site.
- Put a handler inside `dispatch_event_batch()`. Transition tables are visible
  only to the function the trigger calls directly.
- Change the list of skipped columns in one place only. `ignored_columns` must
  equal `auditConfig.skipFields`; `event-ignored-columns` fails otherwise.
- Add a column a job writes on every run to a table with `events: true` or a broadcast in `attachments.ts`. Use a lean
  `serviceOnly()` table, as `locationScheduleRun` does.
- Write a payload user (`p_new->>'updatedBy'`, `NEW."updatedBy"`) into a NOT NULL audit column without `COALESCE(…,
  createdBy)`; triggers do not stamp `updatedBy`.
- Raise from a function an interceptor reaches (`util.receive_job_output` via `sync_finish_job_operation`) for a case
  the trigger path hits: it aborts the triggering UPDATE.

## How it connects

- **realtime** — the broadcast functions are attached the same way; see
  `realtime-system.md`.
- **`@carbon/lib`** — declares every `carbon/event-*` name (`packages/lib/src/events.ts`).
- **authz manifest** — `authz sync` applies attachments through
  `set_event_triggers`; see `authz-manifest.md` (Event triggers).
- **Inngest** — platform semantics: `.claude/skills/inngest/SKILL.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=@carbon/database
```

## Design records

- Package guides: `packages/database/AGENTS.md`, `packages/jobs/AGENTS.md`
- Policies, helpers, attachments: `.claude/rules/authz-manifest.md`
