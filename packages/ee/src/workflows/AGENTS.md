# @carbon/ee/workflows

## Rules no test proves yet

- `syncWorkflowTriggers` rewrites a workflow's trigger rows, its next run time and the company's subscriptions in one transaction, under the caller's `CompanyLock`.
- A company without the feature has its run settle Skipped (`workflowsEnabledForCompany`).

## Domain terms

- Workflow — a rule a customer builds on a canvas: when this happens, do that. It is not `nonConformanceWorkflow`, and not a developer procedure.
- Event — what a trigger listens to. A watched table yields created, deleted and one event per watched column. There is no generic updated event.
- Template — text with variables in it. It is valid only where a string is expected, and it fails whole when one part does not resolve.
- Trigger row — a `workflowTriggerEvent` row. One exists only while the workflow has a published version whose trigger names that event.

## Never

- Import `@carbon/react`, app code, a Node builtin, or `@carbon/database` as a value. The ERP compiles this folder for the browser. The world is reached through `WorkflowServices`, which `@carbon/jobs` implements.
- Import `@carbon/ee/workflows/labels` outside a Vite-built app. `msg` is a build-time macro, so plain Node throws on import.
- Change the stored shape without raising `CURRENT_DEFINITION_FORMAT_VERSION` and adding the upgrade to `migrateDefinition` in the same change.
- Import the catalog from `packages/ee/src/workflows/definition/`. The validator takes a `WorkflowCatalog` as an argument; tests pass `createFixtureCatalog`.

## How it connects

- erp MCP tools — an action's `call` names a tool in the ERP's tool metadata. Read the route with `getActionRoute`, never from the id's shape.

## Typecheck

Zod unions here stay flat. The ERP is near the compiler's instantiation limit, so a new recursive type can fail an unrelated ERP file; typecheck `erp` too.

## Feature guides

- `packages/ee/src/workflows/docs/workflow-event-catalog.md`: Workflow Event Catalog
