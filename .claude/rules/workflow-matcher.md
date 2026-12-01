---
description: The workflow matcher — how one database announcement or business moment becomes queued workflow runs, with the origin filter and the cycle/depth loop guards. Read before touching the matcher, the two Inngest entry points, or the trigger-event reconciler.
paths:
  - "packages/jobs/src/workflows/**"
  - "packages/jobs/src/inngest/functions/workflows/**"
  - "packages/ee/src/workflows/sync.ts"
---

# Workflow Matcher

Turns "something happened" (a record change, a business moment, a schedule
coming due) into queued `workflowRun` rows, with the origin filter and the loop
guards. "Workflow" here is the customer-facing feature, not the
`.claude/rules/workflow-*.md` procedure files.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Event ids, origin filter, loop guards, the scheduler's plan
cd packages/jobs && pnpm exec vitest list src/workflows/event-ids src/workflows/matcher src/workflows/scheduler
# Trigger rows and the derived subscriptions
cd packages/ee && pnpm exec vitest list src/workflows/sync
# Publishing against a database. Runs on every pull request
cd e2e && pnpm exec vitest list database/workflows/workflow-publish
```

- Deploy-time drift against a live database: the `workflow-trigger-event-drift`
  invariant (`ci/checks/src/invariants/`) and
  `pnpm --filter @carbon/checks workflow-events`.

Write a title as the rule ("blocks a workflow that already ran in this chain"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A blocked firing is stored as a Blocked run with its reason, and no queued
  event is sent for it (`insertRunsAndBuildEvents`).
- A second delivery of one announcement inserts no run and sends nothing: the
  `workflowRun_dedupe_key` constraint with `ON CONFLICT DO NOTHING`
  (`matchAndQueue`).
- Only the trigger rows of the published version match (`matchAndQueue`).
- `syncWorkflowTriggers` touches only the company's `WORKFLOW` subscriptions.
  It never resets a WEBHOOK, SEARCH or AUDIT row.

## Where to start reading

- The core, with no Inngest in it: `matchAndQueue`
  (`packages/jobs/src/workflows/matcher.ts`).
- An announcement to event ids: `computeEventIds`.
- The three entry points: `packages/jobs/src/inngest/functions/events/workflow.ts`
  (record changes), `packages/jobs/src/inngest/functions/workflows/moment.ts` and
  `packages/jobs/src/inngest/functions/workflows/scheduler.ts`.
- Trigger rows and subscriptions: `syncWorkflowTriggers`
  (`packages/ee/src/workflows/sync.ts`).
- Raising a moment: `raiseMoment`; see `workflow-event-catalog.md`.

## Domain terms

- **Announcement** — one queue message of a record change, one raised moment,
  or one due schedule. Each gets a `sourceEventId`: `pgmq:<msgId>`,
  `moment:<momentId>` or `schedule:<workflowId>:<dueAt>`.
- **One run per workflow per announcement** — when two watched columns change
  and a workflow listens to both, the first event id in catalog order wins.
  Custom-field ids come after the generated ones.
- **Origin** — what a trigger accepts: Person, Automation or Both. A write with
  the run tag (`workflowRunId` on the queue message) is Automation.
- **Person** — the stored value means "not a workflow": a person, an import, an
  integration, an API key or a job. The builder labels it "Everything else".
- **Chain** — runs caused by each other's writes: `rootRunId`, `causedByRunId`,
  `depth`, `path` (the workflow ids already in the chain).
- **Cycle** and **depth** guard — a workflow already in `path`, or a chain at
  `MAX_CHAIN_DEPTH`, is blocked. A missing causing run (purged) restarts the
  count at depth 0.
- **Trigger row** — a `workflowTriggerEvent` row: one per event id of the
  published version, carrying that trigger's origin.
- **Derived subscription** — one `workflow-<table>` `eventSystemSubscription`
  per table the company's published triggers need, with the exact union of
  operations. A company with no workflows has none and costs nothing.
- **Custom-field event** — `<entity>.customFields.<fieldId>.changed`, derived
  from the diff key, never looked up, so the matcher stays company-blind.
  `getCatalogEvent` decides whether an entity may carry one.

## Never

- Write through anything but the owner's client inside a workflow. An untagged
  write looks like a person's, and the origin filter and both guards go blind.
- Drop a blocked firing silently. The Blocked row is the only way a customer
  sees why a chain stopped.
- Edit `workflowTriggerEvent` or a `WORKFLOW` subscription by hand. Call
  `syncWorkflowTriggers` on publish, on trigger edit, and on unpublish.
- Call `syncWorkflowTriggers` without authorizing first. It uses Kysely and
  bypasses RLS; the route's Edit check on the workflows page is the only gate.
- Run two reconciliations of one company at once. The caller passes the
  company lock (`lockCompany` in `apps/erp/app/modules/workflows/workflows.service.ts`).

## How it connects

- **event system** — the `WORKFLOW` handler delivers record changes as
  `carbon/event-workflow`; see `event-system.md`.
- **catalog** — every event's `match` block and the moments; see
  `workflow-event-catalog.md`.
- **engine** — each inserted run sends `carbon/workflow-run.queued`; see
  `workflow-engine.md`.
- **auth** — `getUserScopedClient(userId, { workflowRunId })` mints the
  `workflow_run_id` claim that `dispatch_event_batch()` reads.
- **`@carbon/workflows-core`** — holds `runTriggerSchema`, so `@carbon/lib` can
  type the queued event without depending on `@carbon/ee`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/implemented/2026-07-30-workflows-matcher.md`
- `.ai/specs/implemented/2026-07-31-workflows-scheduling.md`
- Package guide: `packages/ee/src/workflows/AGENTS.md`
