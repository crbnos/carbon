# Workflows Module

Customer-built automation: the workflow list, the full-screen builder canvas,
versions, publishing and run history. This module is the ERP front end only.
The definition schema, validator, catalogs and trigger sync are
`@carbon/ee/workflows`; read `packages/ee/src/workflows/AGENTS.md` before you
touch anything that imports it. The matcher and engine are in
`packages/jobs/src/workflows/`.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/workflows
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/workflows
```

- Browser flows: none for this module. Browser tests are run by hand, not in
  CI, so a rule proven only there can break unseen.
- The unit tests here are the builder's pure helpers, under
  `apps/erp/app/modules/workflows/ui/Builder/`.
- The plan gate on creating a workflow:
  `apps/erp/app/modules/shared/shared.platform-operations.test.ts`.
- The definition, validator and trigger sync are tested in
  `packages/ee/src/workflows/`; the matcher and engine in
  `packages/jobs/src/workflows/`.

Write a title as the rule ("only the owner publishes a workflow"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A published version takes no change but node positions
  (`checkWorkflowVersionLock`, and the database's `check_workflow_version_lock`).
- A positions save changes only `position`, only on nodes that exist
  (`updateWorkflowNodePositions`).
- Unpublishing removes the workflow's trigger rows (`unpublishWorkflow`).
- Nobody changes a workflow's owner through the Data API
  (`check_workflow_owner_change`).
- Deleting a workflow reconciles the company's event subscriptions
  (`deleteWorkflow`, `syncAfterWorkflowDelete`).
- A version that fails to read does not mount the canvas
  (`readWorkflowVersion`).

## Where to start reading

- Publish and unpublish: `publishWorkflowVersion`, `unpublishWorkflow`.
- What makes a workflow able to fire: `syncWorkflowTriggers`.
- The published-version lock: `checkWorkflowVersionLock`.
- The builder's state and its two read-only reasons: `canChangeDefinition`
  and `canMoveNodes` in `apps/erp/app/modules/workflows/ui/Builder/store.ts`.
- Which control a value renders in: `pickControl`.
- What a step can read from the steps before it: `availableVariables`.

## Domain terms

- **Workflow** — a "when this happens, do that" rule. Not a developer
  procedure such as `.claude/rules/workflow-database-migration.md`, and not
  an issue workflow.
- **Published** — `workflow.publishedVersionId` is set. That pointer is the
  only on/off switch; null means a draft and nothing fires.
- **Owner** — the person who created the workflow. It never changes. A run
  acts with the owner's access, so only the owner publishes or test-runs.
- **Version** — numbered, never named. The published one is read-only; an
  edit means a new version.
- **Definition** — `{ formatVersion, nodes, edges }`. Write
  `CURRENT_DEFINITION_FORMAT_VERSION` on every save; the column's default is
  older.
- **Draft** — saves half-filled. Only publishing demands a complete
  definition (`validateDefinition`).
- **Canvas state** — pan and zoom, per workflow. A node's collapsed state is
  in the definition instead.
- **Reference** — a value that points at an earlier step. It is stored by node
  id; the `{…}` text and its label are display only.

## Never

- Write `workflowTriggerEvent`, `workflow.nextRunAt` or
  `eventSystemSubscription` directly. `syncWorkflowTriggers` is their only
  writer.
- Accept an `ownerId` from a request.
- Read a version without `readWorkflowVersion`, or write one with a key left
  `undefined`: it is stored as null.
- Hand-write a node's handles. Derive them with `getNodeHandles`.
- Add a component per node kind. Every kind renders through
  `WorkflowNodeCard` from the data in `NODE_KIND_META`.

## How it connects

- **`@carbon/ee/workflows`** — the definition schema, validator, catalogs and
  `syncWorkflowTriggers`.
- **`packages/jobs/src/workflows/`** — the matcher, engine and scheduler that
  run a published version.
- **every module** — a workflow's actions call the same service functions the
  routes call (`quality_insertIssue`, for example).
- **settings** — a step's integration connections are made on the
  integrations page.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Engine, matcher and catalog: `packages/jobs/src/workflows/docs/workflow-engine.md`,
  `packages/jobs/src/workflows/docs/workflow-matcher.md`, `packages/ee/src/workflows/docs/workflow-event-catalog.md`
- Run history: `apps/erp/app/modules/workflows/docs/workflow-run-history.md`
- Publish and unpublish: `.ai/specs/2026-08-24-workflow-publish-unpublish.md`
- Builder canvas:
  `.ai/specs/implemented/2026-07-31-workflows-builder-canvas.md`

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `apps/erp/app/modules/workflows/docs/workflow-run-history.md`: Workflow Run History
