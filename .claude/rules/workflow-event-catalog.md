---
description: The workflow catalog — four hand-written inputs generate one committed catalog of every trigger, action and operation a customer can pick; never hand-edit the generated files, and every declared moment must be raised somewhere or the build fails.
paths:
  - "packages/ee/src/workflows/catalog/**"
  - "packages/lib/src/workflows/**"
  - "scripts/generate-workflow-catalog.ts"
  - "scripts/check-workflow-catalog.ts"
---

# Workflow Event Catalog

The list of what a customer can trigger a workflow on, and of the actions,
integration steps and operations a workflow can use. Hand-written files go in;
one generator writes the committed catalog. "Workflow" here is the
customer-facing feature, not the `.claude/rules/workflow-*.md` procedure files,
and not `nonConformanceWorkflow`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the catalog. List them before you change
anything:

```bash
# The build, the runtime catalog, the custom-field overlay
cd packages/ee && pnpm exec vitest list src/workflows/catalog
# Custom-field event ids on the matcher side
cd packages/jobs && pnpm exec vitest list src/workflows/event-ids
```

- `pnpm run check:workflow-catalog` (the `catalog` job in
  `.github/workflows/check.yml`, `scripts/check-workflow-catalog.ts`) fails when:
  a declared moment has no raise site, a raise site names an undeclared moment, a
  registry table or column is gone, the committed catalog differs from a fresh
  build, a label is missing, or an action has no implementation route.

Write a title as the rule ("emits no generic updated event"), never as the
mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `raiseMoment` never throws into its caller; it logs and returns.
- A custom-field write goes through the `workflow_merge_custom_fields` RPC, so
  setting one field keeps the others (`e2e/database/workflows/update.test.ts`
  covers the update action, not the RPC alone).

## Where to start reading

- The hand-written inputs, all in `packages/ee/src/workflows/catalog/`:
  `entities.ts` (record types, watched columns, the `write` allowlist),
  `moments.ts`, `actions.ts`, `operations.ts`. The sixth input is the
  integration allowlist (`packages/jobs/src/workflows/integrations/allowlist.ts`).
- The pure transform: `buildCatalog`, with `validateCatalogInputs` first.
- What runs read: `createWorkflowCatalog`, and `getCatalogEvent` for any event id.
- A company's custom fields: `buildCatalogOverlay`, `resolveCustomFieldEvent`.
- To add an entity, moment, action or operation, edit its hand-written file,
  then run:

```bash
pnpm run generate:workflow-catalog   # writes the *.generated.ts files, then lints and formats them
pnpm run check:workflow-catalog
pnpm run lingui:extract && pnpm run lingui:clean   # after a label changed
```

## Domain terms

- **Record event** — `<entity>.created`, `<entity>.deleted`, and
  `<entity>.<column>.changed` per watched column. There is no generic updated
  event: a customer picks the field. Ids are dotted camelCase on purpose.
- **Moment** — a business event a row change cannot express
  (`WORKFLOW_MOMENTS`), raised with `raiseMoment` from `@carbon/lib/workflows`.
  Its key and outputs are compile-checked against the declaration.
- **`match`** — the only field that tells a record event from a moment; only the
  matcher reads it.
- **Reference-only entity** — has a property map for dot-reading but no `watch`
  block, so no events and no custom-field events.
- **`watch` and `write`** — not symmetric. A watched column only fires a
  trigger. A written column is an effect the workflow performs as its owner, so
  `write` is a restrictive allowlist.
- **`ref`** — declared on a composite foreign key the swagger schema does not
  note. A `ref` that disagrees with a real foreign key is a build error.
- **`display`** — the columns a record names itself by in prose, best first.
  Required on every registry entry; read at run time, never generated.
- **Overlay** — a company's custom fields merged over the generated catalog at
  run time. Generated first, overlay second, so a real column always wins. The
  property path is the one segment `customFields.<fieldId>`.
- **`item`, not `part`; `nonConformance`, not `issue`** — `part` has no
  record-change trigger and `issues` is a view. Stored totals live on views too,
  so they are operations (`purchaseOrder.total`), not properties.

## Never

- Hand-edit a `*.generated.ts` file.
- Import `labels.generated.ts` outside a Vite-built app. `msg` is a build-time
  macro and throws in plain Node; use the `@carbon/ee/workflows/labels` subpath.
- Raise a moment in a route when a service function exists. Raise it in the
  `defineServiceFn` operation or a building block it calls, so the API, MCP and
  workflows raise it too.
- Raise a moment before its write commits, or inside the `try` of an operation
  that rolls a document back to Draft. Place it below the rollback `catch`.
- Declare a moment that has more than one independent write path unless every
  path raises it. A trigger that never fires is worse than a missing one.
- Add a raise to `packages/jobs/src/inngest/functions/tasks/post-transaction.ts`.
  Nothing sends its event.

## How it connects

- **matcher** — reads `match` and turns changed columns into event ids; see
  `workflow-matcher.md`.
- **actions** — the update executor and the dispatcher run what the catalog
  declares; see `workflow-actions.md`.
- **integrations** — the allowlist becomes `WORKFLOW_INTEGRATION_CATALOG`; see
  `workflow-integrations.md`.
- **`@carbon/database`** — `buildCatalog` takes
  `packages/database/src/swagger-docs-schema.ts` as an argument. The package is a
  type-only dev dependency, so it stays out of the browser bundle.
- **MCP tools** — an action's `call` must name a tool in
  `apps/erp/app/routes/api+/mcp+/lib/tool-metadata.json`. After changing a
  published function's input, run `pnpm run generate:mcp`.
- **`@carbon/content`** — `help.generated.ts` maps catalog fields to glossary
  terms.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/implemented/2026-07-30-workflows-event-catalog.md`
- `.ai/specs/implemented/2026-07-30-workflows-catalogs.md`
- Package guide: `packages/ee/src/workflows/AGENTS.md`
