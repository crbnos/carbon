# Workflow Run History

What a customer reads about a workflow run (the runs list and the run drawer),
and the nightly job that shrinks and deletes old runs.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Shrinking and redacting what a step logged
cd packages/jobs && pnpm exec vitest list src/workflows/retention src/workflows/engine/ledger
# The run drawer: the outcome sentence, the records a run names
cd apps/erp && pnpm exec vitest list app/modules/workflows/ui/Runs
# The run log tables: claim, settle, crash. Runs on every pull request
cd e2e && pnpm exec vitest list database/workflows/run-log database/workflows/run
```

- The wake of the nightly job from Postgres is pinned by
  `e2e/database/sql/scheduled-job-sweeps.test.sql`.
- Browser flows for the runs pages do not exist yet.

Write a title as the rule ("a step keeps no secret it was given or produced"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- The nightly job runs four passes in order: reap runs open for 24 hours, delete
  terminal run headers after 90 days, compact step payloads after 7 days, drop
  step rows after 30 days (`workflowRunRetentionFunction`).
- Each pass takes the oldest runs first and can leave its own candidate set, so a
  backlog drains (`terminalRunsQuery`).
- Step rows are dropped only from a run whose `compactedAt` is set. The drawer
  reads `compactedAt` to tell "steps purged" from "no steps yet".
- A test run does not count as the workflow's last run (`workflowLastRun`
  filters `isTest`).

## Where to start reading

- The drawer's data: the loader of `apps/erp/app/routes/x+/workflows+/runs.$runId.tsx`.
- The step list: `WorkflowRunSteps`, ordered by `topologicalNodeOrder`.
- The name of a step: `useNodeLabel`. `runOutcome` takes the same resolver.
- A builder test run: `executeManualWorkflowRun`.
- The nightly job: `workflowRunRetentionFunction`; the shrinker: `compactForLog`.
- What a log column may hold: `redactForLog`.

## Domain terms

- **Terminal run** — Succeeded, Failed, Blocked or Skipped. Retention deletes and
  compacts only terminal runs. An open run is closed by the reap pass first.
- **Run age** — `COALESCE("completedAt", "createdAt")`. A Blocked run (the
  matcher's loop guard) and a scheduler Skipped run are inserted terminal with no
  timestamps. A run skipped at the engine's load step has `completedAt` but no
  `startedAt`.
- **Test run** — a run from the builder. It has real side effects, so it writes
  a real `workflowRun` row with `isTest = true` and a real run id. A write it
  makes is chained and loop-guarded as in production. Its `sourceEventId` starts
  with `manual:`.
- **Trigger step** — a step row the engine records, never executes. It is always
  Succeeded, its output is the trigger's outputs, and its `sequence` is 0.
- **Not reached** — a node of the definition with no step row. It shows greyed in
  the step list. A step whose node is not in the definition goes last.
- **`detail`** — diagnostics, never node data: the per-clause evaluation of a
  condition (`NodeDetail`). Set on Succeeded and Skipped steps only.
- **Compacted** — payloads cut to a readable outline by `compactForLog`, with the
  same markers as truncation, so a cut value never looks complete.

## Never

- Key a step row by its array index. Use the node id: a live revalidation can
  reorder the list under the cursor.
- Name a step anywhere but through `useNodeLabel`.
- Put node data in `detail`, or write a log column without `redactForLog`.
- Widen redaction to bare words such as `itemKey`, `authorizedBy`, `keyword` or
  `sessionId`. A redacted key reads as an absent one, and run history exists to
  show what happened.

## How it connects

- **engine** — writes the run and step rows through the ledger; see
  `packages/jobs/src/workflows/docs/workflow-engine.md`.
- **matcher and scheduler** — insert Blocked and Skipped runs directly; see
  `packages/jobs/src/workflows/docs/workflow-matcher.md`.
- **event system** — Postgres wakes the nightly job only when it has work
  (`util.workflow_run_retention_has_work`). That function repeats the pass ages;
  the `scheduled-sql-constants` check fails when the two disagree. The wake needs
  the Vault secret `inngest_event_url` (`.claude/rules/event-system.md`).
- **realtime** — the list follows `workflowRun` for the company; the drawer
  filters `workflowStepRun` on `runId` and `workflowRun` on `id`
  (`.claude/rules/realtime-system.md`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `.ai/specs/implemented/2026-07-31-workflows-run-history.md`
- Module guide: `apps/erp/app/modules/workflows/AGENTS.md`
- Engine: `packages/jobs/src/workflows/docs/workflow-engine.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/jobs/src/inngest/functions/scheduled/workflow-run-retention.ts`
- `packages/jobs/src/workflows/retention.ts`
