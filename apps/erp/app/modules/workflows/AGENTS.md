# Workflows Module

Customer-built automation: the workflow list, the full-screen builder canvas, versions, publishing and run history. This module is the ERP front end only. The definition schema, validator, catalogs and trigger sync are `@carbon/ee/workflows`; read `packages/ee/src/workflows/AGENTS.md` before you touch anything that imports it. The matcher and engine are in `packages/jobs/src/workflows/`.

## Rules no test proves yet

- Unpublishing removes the workflow's trigger rows (`unpublishWorkflow`).
- Deleting a workflow reconciles the company's event subscriptions (`deleteWorkflow`, `syncAfterWorkflowDelete`).

## Domain terms

- Workflow — a "when this happens, do that" rule. Not a developer procedure, and not an issue workflow.
- Published — `workflow.publishedVersionId` is set. That pointer is the only on/off switch; null means a draft and nothing fires.
- Owner — the person who created the workflow. It never changes. A run acts with the owner's access, so only the owner publishes or test-runs.
- Definition — `{ formatVersion, nodes, edges }`. Write `CURRENT_DEFINITION_FORMAT_VERSION` on every save; the column's default is older.
- Reference — a value that points at an earlier step. It is stored by node id; the `{…}` text and its label are display only.

## Never

- Write `workflowTriggerEvent`, `workflow.nextRunAt` or `eventSystemSubscription` directly. `syncWorkflowTriggers` is their only writer.
- Accept an `ownerId` from a request.
- Read a version without `readWorkflowVersion`, or write one with a key left `undefined`: it is stored as null.
- Hand-write a node's handles. Derive them with `getNodeHandles`.
- Add a component per node kind. Every kind renders through `WorkflowNodeCard` from the data in `NODE_KIND_META`.

## How it connects

- every module — a workflow's actions call the same service functions the routes call (`quality_insertIssue`, for example).

## Feature guides

- `apps/erp/app/modules/workflows/docs/workflow-run-history.md`: Workflow Run History
