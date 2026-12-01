---
description: The workflow engine — how a queued run walks its graph, one durable step per node, acting as the workflow's owner. Read before touching the engine, the runtime evaluation layer, or anything that reads records on a running workflow's behalf.
paths:
  - "packages/jobs/src/workflows/engine/**"
  - "packages/ee/src/workflows/runtime/**"
---

# Workflow Engine

Takes one queued `workflowRun` and walks its graph, one durable step per node,
acting as the workflow's owner. "Workflow" here is the customer-facing feature,
not the `.claude/rules/workflow-*.md` procedure files.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the engine. List them before you change
anything:

```bash
# The half that runs: walk, claims, owner, batches
cd packages/jobs && pnpm exec vitest list src/workflows/engine
# The pure half: resolve, compare, conditions, templates, executors
cd packages/ee && pnpm exec vitest list src/workflows/runtime
# Against a database: run claim, step claim, acting as the owner. Every pull request
cd e2e && pnpm exec vitest list database/workflows/run
```

Write a title as the rule ("a node reached from two branches runs once"), never
as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A run stops after `MAX_NODE_EXECUTIONS` node executions (`executeWorkflowRun`).
- A company's active custom fields join the catalog for one run only, read as
  the owner in the `custom-fields` step. A read error throws so the step retries.
- A record becomes a link in prose only where the input's catalog `links` holds
  (`linkState`); `packages/ee/src/workflows` builds no URL, it calls `linkFor`.

## Where to start reading

- The orchestration: `executeWorkflowRun` (`engine/execute.ts`). Its durable
  steps are `"load"`, `"custom-fields"`, `"permissions"`, `node:<nodeId>`,
  `node:<nodeId>:<itemKey>` and `"finish"`.
- Should this run start at all: `startDecision`.
- One step's context and services: `contextFor`, then `createWorkflowServices`.
- The graph: `packages/jobs/src/workflows/engine/walk.ts`.
- Which node kinds exist and what each needs: `EXECUTORS`
  (`packages/ee/src/workflows/runtime/executors.ts`).
- A repeating step: `batchPlan`, then `resolveBatchItems`.

## Domain terms

- **Owner** — the user a workflow acts as. A workflow must never do what its
  owner could not do by hand.
- **Owner client** — `getOwnerClient`: a user-scoped client that carries the
  `workflow_run_id` claim. Get it inside every step, never once per run.
- **Run tag** — that claim. `dispatch_event_batch()` stamps it on every write,
  so the matcher can tell a workflow's write from a person's.
- **Gate** — the page and level a node declares. Checked before the node runs
  (`holdsGate`), and the trigger event's View gate at run start, so a customer
  reads "no access to Purchase Orders" instead of an empty result.
- **Claim** — a step row inserted as Running before the node acts. A lost claim
  means another attempt started it: the step is Skipped and does nothing. At
  most once, on purpose: a duplicated posting is worse than a missing one.
- **Interrupted** — a step still Running when the run ends; settled Failed by
  `failInterruptedSteps` so the loss is visible.
- **Item key** — a record's own id, or a hash of the value (`itemKeyFor`).
  Never a list position: a list in another order would run everything again.
- **Aggregate row** — after a repeating step, one row under `node:<nodeId>` with
  an empty item key. It succeeds if any item succeeded; a failed item fails the
  run. Its `statusReason` names dropped and failed items.
- **`before` / `after`** — the same record id as `record`. Each carries its own
  inline `row`; the shared entity cache holds the current state only
  (`triggerOutputs`).
- **Skip with a reason** — missing data skips a node. A condition whose operand
  cannot be resolved stops; it does not fall through to its `else`.

## Never

- Read or write business data through `getJobDatabaseClient`. It is for the run
  log tables only (`workflowRun`, `workflowStepRun`); a privileged business read
  is a security bug.
- Add a node kind outside `EXECUTORS`. The engine takes the permission and the
  work from the same entry, so a second lookup could drift silently.
- Use a timestamp or a counter in a `step.run` id.
- Re-implement comparison outside `runtime/compare.ts`, in the builder or here.
- Name a record in prose any way but `entityText`. `renderValue` reads an inline
  row only and must not become a second way.

## How it connects

- **matcher** — inserts the run and sends `carbon/workflow-run.queued`;
  `packages/jobs/src/inngest/functions/workflows/run.ts` only parses the payload
  and calls `executeWorkflowRun`. See `workflow-matcher.md`.
- **actions** — every executor that reaches the world calls `ctx.services`; the
  implementation is `createWorkflowServices`. See `workflow-actions.md`.
- **run history** — the ledger writes the rows it reads, through `redactForLog`.
  See `workflow-run-history.md`.
- **`@carbon/workflows-core`** — holds `runTriggerSchema`: a run starts from a
  record change, a moment or a schedule. A scheduled run starts with no record.
- **`@carbon/notifications`** — `renderSlackMrkdwn` turns a markdown link into
  Slack's form for the notify action.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/implemented/2026-07-30-workflows-engine.md`
- Package guide: `packages/ee/src/workflows/AGENTS.md`
- Run history, redaction, retention: `.claude/rules/workflow-run-history.md`
