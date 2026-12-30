# @carbon/ee/workflows

The contract of a workflow definition: its schema, the reader of a stored version, the validator that decides activation, the catalog of what a customer can pick, and the pure runtime that evaluates one node. It runs nothing itself.

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/ee && pnpm exec vitest list src/workflows
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/workflows
```

- The executors that reach the database and the world are tested in `packages/jobs/src/workflows/`.
- `pnpm run check:workflow-catalog` fails when the committed catalog differs from a fresh build of the hand-written files.

## Rules no test proves yet

- `syncWorkflowTriggers` rewrites a workflow's trigger rows, its next run time and the company's subscriptions in one transaction, under the caller's `CompanyLock`.
- A company without the feature has its run settle Skipped (`workflowsEnabledForCompany`).
- Publishing needs the entitlement (`requireWorkflowsEntitlement`).

## Where to start reading

- `columnValue` in `runtime/resolve.ts` reads a single `customFields.<id>` path segment from the row’s custom fields.
- The definition schema: `packages/ee/src/workflows/definition/schema.ts`.
- A stored row to a typed definition: `readWorkflowVersion` (`packages/ee/src/workflows/definition/normalize.ts`).
- May this workflow be activated: `validateDefinition`. An empty list means yes (`packages/ee/src/workflows/definition/validate.ts`).
- What a node type declares about itself: `NODE_KINDS`.
- The catalogs: `createWorkflowCatalog` (`packages/ee/src/workflows/catalog/catalog.ts`), built by `buildCatalog` (`packages/ee/src/workflows/catalog/build.ts`) from the hand-written files in `packages/ee/src/workflows/catalog/`.
- The server reads the owner's active fields with `readWorkflowCustomFields` in `packages/ee/src/workflows.server.ts`. Publish and Test Run use `getWorkflowCatalog` there. Durable runs save the rows in the `custom-fields` step.
- The engine's pure half: `EXECUTORS` in `packages/ee/src/workflows/runtime/executors.ts`. The half that runs is in `packages/jobs/src/workflows/`.

## Domain terms

- Workflow — a rule a customer builds on a canvas: when this happens, do that. It is not `nonConformanceWorkflow`, and not a developer procedure such as `.claude/rules/workflow-database-migration.md`.
- Event — what a trigger listens to. A watched table yields created, deleted and one event per watched column. There is no generic updated event.
- Moment — a business event a row change cannot express (`WORKFLOW_MOMENTS`). A moment nobody raises fails the catalog check.
- Action and operation — an action changes something; an operation reads one record and returns one value. Each declares the `permission` the engine checks before the node runs.
- Update action — generated from an entity's `write` list in `packages/ee/src/workflows/catalog/entities.ts`. No list, no update action.
- Format version — `CURRENT_DEFINITION_FORMAT_VERSION`. An older stored shape is upgraded on the raw JSON, before the schema parse (`migrateDefinition`).
- Current item — the element of the one list a filter or a repeating action works through (`batchPlan`).
- Template — text with variables in it. It is valid only where a string is expected, and it fails whole when one part does not resolve.
- Custom field overlay — a company's custom fields, merged over the generated catalog at run time (`buildCatalogOverlay`). A real column wins.
- Internal column — a row's `id`, or text holding another row's id. The builder never lists one; it lists the record's number instead, labeled "Job ID" (`isInternalColumn`, `pickableProperties`). A saved workflow that names one still runs.
- Trigger row — a `workflowTriggerEvent` row. One exists only while the workflow has a published version whose trigger names that event.

## Never

- Import `@carbon/react`, app code, a Node builtin, or `@carbon/database` as a value. The ERP compiles this folder for the browser. The world is reached through `WorkflowServices`, which `@carbon/jobs` implements.
- Import `@carbon/ee/workflows/labels` outside a Vite-built app. `msg` is a build-time macro, so plain Node throws on import.
- Edit a `*.generated.ts` file. Edit the hand-written catalog file, then run `pnpm run generate:workflow-catalog`.
- Change the stored shape without raising `CURRENT_DEFINITION_FORMAT_VERSION` and adding the upgrade to `migrateDefinition` in the same change.
- Import the catalog from `packages/ee/src/workflows/definition/`. The validator takes a `WorkflowCatalog` as an argument; tests pass `createFixtureCatalog`.

## How it connects

- erp workflows module — the builder, the activation gate and publish read this folder. Publish calls `syncWorkflowTriggers` and supplies the lock.
- @carbon/jobs — the matcher reads each event's `match`; the engine runs nodes through `EXECUTORS` and supplies the loader, the services and `linkFor`.
- @carbon/workflows-core — holds `runTriggerSchema` and the moment types. `@carbon/lib` imports them from there, never from here.
- @carbon/utils — `Operator` is the one condition vocabulary, shared with storage rules.
- erp MCP tools — an action's `call` names a tool in the ERP's tool metadata. Read the route with `getActionRoute`, never from the id's shape.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

Zod unions here stay flat. The ERP is near the compiler's instantiation limit, so a new recursive type can fail an unrelated ERP file; typecheck `erp` too.

## Design records

- Catalog: `packages/ee/src/workflows/docs/workflow-event-catalog.md`
- Matcher and trigger rows: `packages/jobs/src/workflows/docs/workflow-matcher.md`
- Engine: `packages/jobs/src/workflows/docs/workflow-engine.md`
- Action implementations: `packages/jobs/src/workflows/docs/workflow-actions.md`
- Integration steps: `packages/jobs/src/workflows/docs/workflow-integrations.md`
- The lock: `.claude/rules/commercial-licensing.md`

## Feature guides

- `packages/ee/src/workflows/docs/workflow-event-catalog.md`: Workflow Event Catalog
