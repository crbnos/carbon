# Methods editor redesign — implementation plan

**Spec:** .ai/specs/2026-12-09-methods-editor-redesign.md
**Research:** .ai/research/methods-editor-redesign.md
**Closest sibling:** change notice diff (`diffMethod`, `ChangeNoticeDiffViewer.tsx`) for review and history; today's `BillOfProcess.tsx` / `BillOfMaterial.tsx` for the editor
**Branch:** dane/adoring-ptolemy-x4l7gi

## Context

Engineers lose unsaved edits in the bill of process editor, because each step is its own form and each save reloads the page. The user asked for a redesign from the start. The new editor is one page for the whole method, with a private draft and a diff review before each commit. Commits use optimistic concurrency and keep a field-level history. Released versions are immutable, jobs can upgrade, and kit parts get points of use. The spec holds every decision. This plan turns the spec into tasks that `/execute` can run.

This file is the live tracker. `/execute` ticks the Progress list.

## Facts this plan rests on (from code reading)

| Fact | Where |
|---|---|
| 119 code paths write method rows: 48 item, 26 quote, 45 job. About 76 are MCP operations. | items.service.ts, sales.service.ts, production.service.ts, *.server.ts |
| Every copy goes through `getMethod` (production.service.ts:19048) and 3 child helpers: `insertOperationChildren` (~17101), `copyStepSlides` (~17049), `copyMaterialStepLinks` (~18134) | production.service.ts |
| A new version copies through `createMakeMethodVersion` (items.service.ts:4969), then `copyMakeMethod`, then get-method `makeMethodToMakeMethod` | items.service.ts |
| Activation runs in `convertDocument` case `methodVersionToActive` (shared.service.ts:9745–9800), under `lockItemMakeMethods` | shared.service.ts |
| 7 React components write method rows with the supabase client | BillOfProcess.tsx:404/2212/2236, QuoteBillOfProcess.tsx:400, JobBillOfProcess.tsx:772/1444/1470, JobOperationsTable.tsx:159 |
| Execution writers (status, quantities, issue, schedule, MES postings) must stay outside the commit | production.server.ts:3311/3461/3567/3681/1408, inventory.service.ts issue and scrap, live SQL functions |
| Policies never go in a migration. They go in `packages/database/src/authz/manifest.ts`, then `pnpm --filter @carbon/database authz migration <name>`. | workflow-database-migration.md |
| A new NOT NULL column needs a DEFAULT (`no-required-column-without-default`) | workflow-database-migration.md |
| No route reads an `Idempotency-Key` header today. The `idempotencyKey` column in packages/ee/src/accounting/core/operations.ts:132 is the model. | — |

## Decisions made while planning

| Decision | Choice | Why |
|---|---|---|
| Lineage id value | A new opaque id, `id('lin')`, not the row id | A backup restore rewrites FK columns only. A lineage that holds a row id would need a backup id map. An opaque id needs none. Task 35 updates the spec. |
| Bulk writers (copy, sync, import, rework, correction) | They keep their bulk SQL. They call `stampMethodRevision(tx, root, summary)` in the same transaction. | Per-row changesets for a 500-row copy are slow. The stamp still moves `revision`, so the conflict check holds. |
| Unplanned `jobMaterial` rows from material issue | Execution state. No stamp. | They come from the floor, not from planning. They get their own lineage id from the default. |
| Enforcement | New check `method-writes-through-commit` | The spec's top risk is a write that skips the commit engine. |

## Progress

- [x] Task 1: Migration — lineage, revision and snapshot columns
- [x] Task 2: Migration — new tables and the step-record FK
- [x] Task 3: Migration — lineage backfill and NOT VALID checks
- [x] Task 4: Authz rules, attachments, backups, datasets
- [x] Task 5: Apply migrations and generate types
- [x] Task 6: Changeset models
- [x] Task 7: Root adapters and `readMethodDocument`
- [x] Task 8: `planMethodChange` — create, update, delete, move, diff
- [x] Task 9: `planMethodChange` — move-with-links rules
- [x] Task 10: `planMethodChange` — job, quote and kit rules
- [x] Task 11: `commitMethodChange` and `stampMethodRevision`
- [x] Task 12: Concurrency and idempotency integration tests
- [x] Task 13: Item operations through the commit engine
- [x] Task 14: Quote operations through the commit engine
- [x] Task 15: Job operations through the commit engine
- [x] Task 16: Copy paths carry lineage, uses and stamps
- [x] Task 17: Sync, import and change notice paths stamp
- [x] Task 18: Check `method-writes-through-commit`. Deviations:
  1. The check also allows a call to an in-file stamping wrapper, and a helper whose every caller is allowed.
  2. A second marker, `// deleted with its method`, allows rows the same transaction deletes with their method.
  3. The stamp moved to `@carbon/database/method-revision`, so `packages/ee` can call it.
  4. The MES stamps each job's root once, not each method of the job.
  5. Onshape `claimManualMethodLine` became the set-based `claimManualMethodLines`.
  6. If a line disappears mid-push, the Onshape push of that method now fails whole. Before, it skipped the line.
  7. A failed Paperless method write rolls back that method whole. The import still keeps the item or quote line.
- [x] Task 19: Snapshot builder and hash. Rows sort by code unit, not `localeCompare`, so the hash does not depend on the locale.
- [x] Task 20: Snapshot on activation, `sourceSnapshotId` on copy, backfill job. Deviations:
  1. The backfill function lives in the ERP (`apps/erp/app/utils/method-snapshot-backfill.server.ts`), as `mrpAutoCreateJobsFunction` does. `packages/jobs` cannot import `readMethodDocument`.
  2. `stampCopy` sets `sourceSnapshotId` for every copy into a job or quote. A job or quote copy also keeps its source's snapshot.
- [x] Task 21: History reads and lineage diff. Deviations:
  1. The version diff takes 2 make method ids (`diffMethodVersions`), not 2 snapshot ids: a caller knows the versions.
  2. History is read through 6 operations: a list and one commit for each root type.
  3. Pages go by `before` (a revision), returned as `nextBefore`.
- [x] Task 22: Draft service. Deviations:
  1. The draft operations take a root and gate on its page with `refusalOf`, as `copyMethod` does.
  2. The `changes` column holds `{ changes, baseValues }`, as its migration comment says.
  3. The `tests` typecheck failed on nullable `jobMakeMethodId` and `lineageId` reads in 4 earlier test files. They are narrowed now.
- [x] Task 23: API resource routes. Deviations:
  1. `CarbonError` has a new optional `details` field, which `toResult` sends. A route's `api` drops `cause`, so a 409 could not name the later commits. A commit conflict and a refused change now carry their data in it, for MCP and HTTP callers too.
  2. New operation `getMethodDocument` (JSON-safe), for the document route.
  3. The routes share `apps/erp/app/utils/method-api.server.ts`.
- [x] Task 24: `mergeMethodUpgrade` — deviation: a create may carry a `lineageId` (the planner refuses a duplicate with `duplicate_ref`), so an upgrade keeps the release's lineage; refusals of the merged changes drop those changes and become conflicts
- [x] Task 25: Rollout read — deviations: keyed by the version's make method id (snapshots are one per version); `readMethodDocument` became a one-id call of a new batched `readMethodDocuments`, so a page costs a fixed number of queries; a job of a snapshot of another item counts as no base; the operation is `production_getMethodRollout`
- [x] Task 26: Upgrade operation and Inngest function — deviations: the function lives in the ERP (`apps/erp/app/utils/method-upgrade.server.ts`), like the backfill, since it needs items.service; `resolutions` is one flag, `keepJobOnConflict` (a conflict keeps the job's side and is recorded as an exception); the commit engine moves `sourceSnapshotId` in the upgrade's transaction; no "Needs review" is stored: the rollout reads the state live; the operation answers `{ queued: true }` (a service function sets no 202)
- [x] Task 27: Points of use in scrap and MES
- [x] Task 28: Issue fixes
- [x] Task 29: Editor store — deviations: `applyChanges` runs the server's `planMethodChange` (moved with the pure engine to `items.utils.ts` in its own commit), so the working copy and its refusal hints are what the commit would write; `baseValuesFor` and `draftConflicts` find what changed under a resumed draft; `setHead` is `committed`, and `resolveConflict` clears one conflict
- [x] Task 30: Outline, detail panel and commands — deviations: rows open inline into their fields instead of a side detail panel (the centre pane is too narrow at 1024 px); the planner refuses a row missing a required field (`required_field`), and new rows are added through a dialog that asks for those fields; a step or part moves by drag or "Move to Operation" (multi-select, cut and paste left out); the leave guard asks only while the latest changes are not yet in the saved draft
- [x] Task 31: Review, conflicts and history panel — deviations: the pure diff engine moved from items.service.ts to items.utils.ts so the review diffs in the browser; conflicts and the later commits show inside the review dialog (no separate ConflictBanner file); "Take theirs" drops the user's change to that field; history lists each commit's field changes as text rather than through the diff viewer
- [x] Task 32: Where-used matrix. Deviations: rows group by item (parts) and tool, one cell per operation, with a leading "No operation" column for parts issued to the whole method. A kit part's point-of-use cell does not drag: a use moves to a step, not an operation, and the matrix has no step to name; its uses are edited on the step. Browser-checked at 1440, 1024 and 390 px; a tool cell dragged from op 4 to op 2 made one move.
- [x] Task 33: Wire the editor into item, quote and job routes; remove the old editor. Deviations: a part that requires configuration keeps the old Bill of Process and Bill of Material (user's choice, option 1), since configuration parameters and rules have no place in the new editor yet; every other item, quote and job method uses the editor, and the old quote and job editors and their routes are deleted. The editor gained operation documents, tags, work instructions, step slides and a "Pull From" storage unit per location to cover what only the old editor did. Job tags are edited through the operation's tags field (JobOperationTags not ported). The job page adds live operation state, events, chat and step records through `jobMethodPanels`; the chat notification stays client-side and debounced; syncs from the item need a clean draft. The method type is editable in the editor (the old form had it read-only). The review names processes and work centers rather than ids. A part line description is a quote and job column only.
- [x] Task 34: Rollout screen. Deviations: a dialog from the Active version's menu ("Roll Out to Jobs"), not a route, reading `api/methods/make/:id/rollout` a page at a time; `upgradeJobMethod` became `upgradeJobMethods` (up to 100 jobs: one read and one batched send; jobs of another item come back in `notFound`), so "Upgrade selected" is one request; a job that needs review shows its conflicts in its row, and the one choice is "Keep the job's side of a conflict" (no per-conflict review); states are read again with Refresh, as upgrades run in the background. Browser-checked with no jobs to upgrade only: no local item has open jobs made from an older released version.
- [x] Task 35: Guides, spec and product docs. New feature guide `items/docs/method-commits.md`, linked from the items guide and the revision guide; the spec records the lineage id, the stamps, the configurable-part exception and the rollout; `docs/content/docs/reference/methods.mdx` gains "Editing a method" and "Rolling a version out to jobs". The docs page was compiled by `fumadocs-mdx` but not rendered on a docs server.
- [ ] Task 36: Full verification

## Dependencies

- Tasks 1–3 in order, then 4, then 5. Everything else needs 5.
- Tasks 6 → 7 → 8 → 9 → 10 → 11 → 12.
- Tasks 13, 14, 15, 16, 17 need 11. They are independent of each other.
- Task 18 needs 13–17.
- Task 19 is independent after 7. Task 20 needs 16 and 19. Task 21 needs 19.
- Task 22 needs 11. Task 23 needs 11, 21, 22.
- Tasks 24 → 25 → 26 need 20.
- Task 27 needs 10 and 16. Task 28 is independent after 5.
- Tasks 29 → 30 → 31 → 32 need 23. Task 33 needs 32. Task 34 needs 26 and 33.
- Task 35 needs 33 and 34. Task 36 is last.

---

## Task 1: Migration — lineage, revision and snapshot columns

**Depends on:** none
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_method-lineage-columns.sql` (via `pnpm db:migrate:new method-lineage-columns`)
- Copy from (precedent): the newest `ALTER TABLE … ADD COLUMN` migration in that folder

**Steps:**

1. Run `pnpm db:migrate:new method-lineage-columns`. If the timestamp ends in `000000`, `git mv` it to a random HHMMSS.
2. For each of the 18 tables below, add a nullable column with no default: `ALTER TABLE "<t>" ADD COLUMN IF NOT EXISTS "lineageId" TEXT;`
   - `methodOperation`, `methodOperationStep`, `methodOperationStepSlide`, `methodOperationParameter`, `methodOperationTool`, `methodMaterial`
   - `quoteOperation`, `quoteOperationStep`, `quoteOperationStepSlide`, `quoteOperationParameter`, `quoteOperationTool`, `quoteMaterial`
   - `jobOperation`, `jobOperationStep`, `jobOperationStepSlide`, `jobOperationParameter`, `jobOperationTool`, `jobMaterial`
3. Add `"revision" INTEGER NOT NULL DEFAULT 0` to `makeMethod`, `quoteMakeMethod` and `jobMakeMethod`.
4. Add `"sourceSnapshotId" TEXT` to `quoteMakeMethod` and `jobMakeMethod`. The FK comes in Task 2.

**Verify:**

```bash
pnpm db:migrate
# Expected: the migration applies with no error, and the types regenerate
```

**Out of scope:** defaults on `lineageId` (Task 3), new tables (Task 2).

## Task 2: Migration — new tables and the step-record FK

**Depends on:** 1
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_method-commits.sql`
- Copy from (precedent): `packages/database/supabase/migrations/20261208170000_purchase-requisitions.sql`

**Steps:**

1. Run `pnpm db:migrate:new method-commits`.
2. Create the enum `methodRevisionSource` ('Editor', 'API', 'Sync', 'Copy', 'Upgrade', 'Change Notice'). Guard it with `DO $$ … IF NOT EXISTS (SELECT 1 FROM pg_type …)`.
3. Create `methodRevision`, `methodVersionSnapshot`, `methodDraft` and `methodMaterialUse` exactly as in the spec's Data Model section. Use `CREATE TABLE IF NOT EXISTS`.
4. Create `quoteMaterialUse` and `jobMaterialUse` with the same shape as `methodMaterialUse`. Use these column names:
   - `quoteMaterialUse`: `kitMaterialId` FK to `quoteMaterial`, `quoteOperationStepId` FK to `quoteOperationStep`.
   - `jobMaterialUse`: `kitMaterialId` FK to `jobMaterial`, `jobOperationStepId` FK to `jobOperationStep`.
5. Add composite FKs from the 3 root columns of `methodRevision` and `methodDraft` to `makeMethod`, `quoteMakeMethod` and `jobMakeMethod`, with ON DELETE CASCADE.
6. Add an FK from `quoteMakeMethod."sourceSnapshotId"` and `jobMakeMethod."sourceSnapshotId"` to `methodVersionSnapshot`, with ON DELETE SET NULL.
7. Add an index for every FK. Make each index partial (`WHERE col IS NOT NULL`) when the column is nullable.
8. Drop `jobOperationStepRecord_jobOperationStepId_fkey`. Re-add it with ON DELETE RESTRICT. Guard both with `IF EXISTS` / `IF NOT EXISTS` through `pg_constraint`.
9. Write no policy and no trigger.

**Verify:**

```bash
pnpm db:migrate
pnpm --filter @carbon/checks migration-order
# Expected: both succeed; migration-order prints no violation
```

**Out of scope:** RLS (Task 4).

## Task 3: Migration — lineage backfill and NOT VALID checks

**Depends on:** 2
**Files:**

- Create: `packages/database/supabase/migrations/<timestamp>_method-lineage-backfill.sql`
- Copy from (precedent): `packages/database/supabase/migrations/20261105223836_deposit-refund-settlements.sql:15-35` (NOT VALID then VALIDATE)

**Steps:**

1. Run `pnpm db:migrate:new method-lineage-backfill`.
2. For each of the 18 tables, run `UPDATE "<t>" SET "lineageId" = id('lin') WHERE "lineageId" IS NULL;`. Copied rows cannot be traced, so every existing row gets its own lineage.
3. For each table, run `ALTER TABLE "<t>" ALTER COLUMN "lineageId" SET DEFAULT id('lin');`.
4. For each table, add `CONSTRAINT "<t>_lineageId_not_null" CHECK ("lineageId" IS NOT NULL) NOT VALID`, then `VALIDATE CONSTRAINT`. Guard each with `pg_constraint`.
5. Add unique indexes:
   - `("makeMethodId", "lineageId")` on `methodOperation` and `methodMaterial`, filtered `WHERE "methodCorrectionId" IS NULL`
   - `("quoteMakeMethodId", "lineageId")` on `quoteOperation` and `quoteMaterial`
   - `("jobMakeMethodId", "lineageId")` on `jobOperation` and `jobMaterial`

If the largest of these tables in production holds more than 5 million rows, STOP and report. Do not improvise a batch job.

**Verify:**

```bash
pnpm db:migrate
psql "$DATABASE_URL" -c "select count(*) from \"jobOperation\" where \"lineageId\" is null"
# Expected: count = 0
```

**Out of scope:** copy code that sets lineage (Task 16).

## Task 4: Authz rules, attachments, backups, datasets

**Depends on:** 3
**Files:**

- Modify: `packages/database/src/authz/manifest.ts` — rules for the 6 new tables
- Modify: `packages/database/src/datasets/helpers/method-copy.ts` — carry `lineageId` on copy
- Create: the authz migration (generated)
- Copy from (precedent): the `paymentRequest` rule at manifest.ts:1204; the method table rules in the same file

**Steps:**

1. Add a rule for `methodRevision` and `methodVersionSnapshot`. Allow SELECT and INSERT only, for the root's page.
   - make: `parts`
   - quote: `sales`
   - job: `production`
2. Add a rule for `methodDraft`: all 4 actions, only when `"userId" = auth.uid()`.
3. Add rules for `methodMaterialUse`, `quoteMaterialUse` and `jobMaterialUse`. Copy the rules of `methodMaterialStep`, `quoteMaterialStep` and `jobMaterialStep`.
4. Run `pnpm --filter @carbon/database authz migration method-commits-authz`.
5. In `method-copy.ts`, select `lineageId` from each source row. Write it to each copied row.
6. Do not add event attachments. These tables need no broadcast.

If the manifest has no way to express "SELECT and INSERT only", STOP and report.

**Verify:**

```bash
pnpm db:migrate
pnpm --filter @carbon/database test -- authz
pnpm db:check:backups
pnpm db:check:datasets
# Expected: all pass
```

**Out of scope:** application code.

## Task 5: Apply migrations and generate types

**Depends on:** 4
**Steps:**

1. Run `pnpm run generate:types`.
2. Run the `@carbon/database` typecheck.

**Verify:**

```bash
pnpm run generate:types && pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: success; types.ts has methodRevision, methodVersionSnapshot, methodDraft, methodMaterialUse
```

## Task 6: Changeset models

**Depends on:** 5
**Files:**

- Modify: `apps/erp/app/modules/items/items.models.ts` — add the changeset schemas
- Copy from (precedent): the zod validators in the same file

**Steps:**

1. Add `methodRootValidator = z.object({ type: z.enum(["make","quote","job"]), id: z.string() })`.
2. Add `methodEntityValidator`, with the 10 entities from the spec, section 3.
3. Add `entityRefValidator`, `positionValidator` and `methodChangeValidator`, a discriminated union on `op` with `create`, `update`, `move` and `delete`.
4. Add `methodCommitValidator = z.object({ root, baseRevision: z.number().int().min(0), message: z.string().trim().min(1).max(500), changes: z.array(methodChangeValidator).min(1).max(2000) })`.
5. Add `methodDraftValidator = z.object({ root, baseRevision, changes, baseValues: z.record(z.string(), z.unknown()) })`. `baseValues` is keyed `"{entity}:{lineageId}:{field}"`.
6. Export the inferred types `MethodRoot`, `MethodChange`, `MethodCommitInput`, `MethodDraftInput`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no new errors (main agent only)
```

## Task 7: Root adapters and `readMethodDocument`

**Depends on:** 6
**Files:**

- Modify: `apps/erp/app/modules/items/items.service.ts` — add the adapters and the reader
- Create: `apps/erp/app/modules/items/items.service.test.ts` cases for the adapter map
- Copy from (precedent): `getMethodOperationsByMakeMethodId`, `getMethodMaterialsByMakeMethod` in items.service.ts

**Steps:**

1. Add `METHOD_ROOT_TABLES: Record<MethodRoot["type"], RootTables>`. It maps each entity to its table and its parent column for make, quote and job.
2. Add `readMethodDocument(db, root, companyId)`.
   - It reads the root row, then the tree's make method ids (one query).
   - It reads each table with one `WHERE <makeMethodCol> IN (…) AND "companyId" = $c` query.
   - It returns `{ root: { id, revision, version, status }, operations, steps, slides, parameters, tools, toolSteps, materials, materialSteps, materialUses }`.
3. For job and quote roots, read the whole tree under the root with `get_job_methods_by_method_id` and `get_quote_methods_by_method_id`.
4. Add `lockMethodRows(tx, root, changes, companyId)`. It runs one `SELECT … FOR UPDATE` per touched table, ordered by `id`.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts
# Expected: pass
```

**Out of scope:** writes.

## Task 8: `planMethodChange` — create, update, delete, move, diff

**Depends on:** 7
**Files:**

- Modify: `apps/erp/app/modules/items/items.service.ts`
- Modify: `apps/erp/app/modules/items/items.service.test.ts`

**Steps:**

1. Add the pure `planMethodChange(doc: MethodDocument, changes: MethodChange[], ctx: { rootType, now, userId })`. It returns `{ writes: TableWrites, revisionChanges: RevisionChange[], refusals: Refusal[] }`.
2. Resolve `ref` to new ids with `nanoid`. A created row gets a new `lineageId` from `id('lin')` semantics (prefix `lin_` + nanoid).
3. For `update`, compare each field with the current row. Record `{ before, after }`. Drop fields that did not change.
4. For `move`, compute the new `order` or `sortOrder` between the neighbours. Record one move entry: `{ entity, lineageId, op: "move", fields: { order | operationId } }`.
5. For `delete`, cascade in memory to children, and record one delete entry per row.
6. Group writes per table into `inserts`, `updates` and `deletes`.
7. Add 4 tests:
   - An update records only the changed fields.
   - A reorder of 1 step makes 1 move entry.
   - A create under a `ref` operation resolves.
   - A delete of an operation deletes its steps.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts -t planMethodChange
# Expected: all new tests pass
```

## Task 9: `planMethodChange` — move-with-links rules

**Depends on:** 8
**Steps:**

1. When a step moves operation, move its `toolStep` links. Reuse the target's tool with the same `toolId`, or create one with the same `quantity`.
2. Remove a source tool when no source step still links to it and it had links before the move.
3. Move a material whose `materialStep` links all point at moved steps.
4. Refuse a material linked to a moved step and to a staying step. Use code `shared_part_split`.
5. Refuse any material whose step links are not on its own operation. Use code `part_off_operation`.
6. Add tests: tool reuse, tool create, tool removal, part follows, shared part refused, part off operation refused.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts -t "move"
# Expected: pass
```

## Task 10: `planMethodChange` — job, quote and kit rules

**Depends on:** 9
**Steps:**

1. Extend `MethodDocument` for job roots with `recorded: { operationIdsWithEvents, stepIdsWithRecords, materialIssued: Record<id, number> }`. `readMethodDocument` fills it with 3 queries: `productionEvent` ∪ `productionQuantity`, `jobOperationStepRecord`, `jobMaterial.quantityIssued`.
2. Add the job refusals from the spec, section 3: `operation_has_production`, `step_has_records`, `material_issued`, `recorded_step_moved`.
3. Add the kit rules:
   - `use_over_quantity`: the sum of uses per (kit line, item) is above the per-kit quantity.
   - `use_upstream`: the use step's operation order is below the kit line's operation order.
   - `use_not_in_kit`: the item is not in the kit.
4. Read kit contents in `readMethodDocument`:
   - For a BOM kit, read the child method's materials.
   - For a loose kit, read the active method of the kit item. Use one query for all kit lines.
5. The quote status and the job status are checked in Task 11, not here.
6. Add one test per refusal code.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts -t "refus"
# Expected: pass
```

## Task 11: `commitMethodChange` and `stampMethodRevision`

**Depends on:** 10
**Files:**

- Modify: `apps/erp/app/modules/items/items.service.ts` — the mediator
- Modify: `apps/erp/app/modules/items/items.server.ts` — operation `commitMethod`
- Copy from (precedent): `setItemReadableId` (items.server.ts:473), `lockPostedReceipt` (inventory.service.ts:15137)

**Steps:**

1. Add `commitMethodChange(tx, { root, baseRevision, changes, message, source, idempotencyKey, userId, companyId })`. Follow spec section 2, steps 1–10, in order.
2. Write the conditional UPDATE with Kysely: `updateTable(rootTable).set({ revision: sql\`revision + 1\` }).where("id","=",id).where("companyId","=",companyId).where("revision","=",baseRevision).returning("revision")`.
3. On 0 rows, read the idempotency key again. If a revision exists, return it. If not, read the root and return a conflict.
4. Build a conflict with `getConflictsSince(tx, root, baseRevision, changes)`. It reads the `changes` of later revisions in one query. It returns the overlapping `(entity, lineageId, field)` triples and the deleted lineage ids.
5. Check the parent with `FOR SHARE`:
   - item: `makeMethod.status = 'Draft'`, `checkRevisionLock`, the change notice check
   - quote: `quote.status = 'Draft'`
   - job: `job.status` not in `locked`, from `packages/database/src/lifecycle/job.ts`
6. Apply writes with one statement per table and kind. Use `updateSortOrder` (shared.service.ts) as the `UPDATE … FROM (VALUES …)` model.
7. Add `stampMethodRevision(tx, { root, source, message, summary, userId, companyId, idempotencyKey })`. It adds 1 to `revision` with no base check, takes the root lock and inserts one `methodRevision` with `changes = [summary]`.
8. Add `commitMethod` to items.server.ts with `defineServiceFn`. Permission by root type: `itemRule("Edit")` for make, `{ sales: "Edit" }` for quote, `{ production: "Edit" }` for job. Use the narrowest page each module uses today for these tables.
9. Map the results to error categories: `revision_conflict` to `conflict` (409), `change_refused` and `method_not_editable` to `rule` (422). Put the details in `cause`.
10. Tag the operation `@mcp`.

**Deviation (executed):** a published keyed permission must name a page gate for every value, and make methods are gated per item type (`itemRule`). So step 8 ships 3 operations: `items.commitItemMethod` (`itemRule("Edit")`), `sales.commitQuoteMethod` (`sales.quotes` Edit) and `production.commitJobMethod` (`production.jobs` Edit), each in the module whose page gates it (an `items_*` tool gates on parts). They share `runMethodCommit`.

**Verify:**

```bash
pnpm run generate:mcp
# Expected: success; tool-metadata.json lists items_commitMethod
```

## Task 12: Concurrency and idempotency integration tests

**Depends on:** 11
**Files:**

- Create: `tests/integration/items/method-commit.test.ts`
- Create: `tests/integration/items/method-commit-concurrency.test.ts`
- Copy from (precedent): `tests/integration/items/make-method-version-concurrency.test.ts`, `tests/integration/accounting/period-close-concurrency.test.ts`, `tests/helpers/race.ts`

**Steps:**

1. Seed a Draft method with `createMethodImport(db)`.
2. Test: two commits on base 0 through `race` make exactly 1 revision. The other gets `conflict`.
3. Test: a writer holds the root lock with `connect()`. The second commit blocks (`waitForBlockedConnection`), then gets `conflict`.
4. Test: the same idempotency key twice makes 1 revision, and both calls return it.
5. Test: a commit on an Active version returns `method_not_editable`.
6. Test: a commit on a job step with a `jobOperationStepRecord` delete returns `step_has_records`.
7. Test: a job status update to Completed blocks while a commit holds `FOR SHARE` on the job.
8. Register `commitMethodChange` and this test in `ci/checks/guarded-code.json`.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/items/method-commit
# Expected: all pass
```

## Task 13: Item operations through the commit engine

**Depends on:** 11
**Files:**

- Modify: `apps/erp/app/modules/items/items.server.ts` — every operation that writes `method*` rows (about 31 MCP and 4 non-MCP functions)
- Modify: `apps/erp/app/modules/items/items.service.ts` — remove the direct writers that become unused

**Steps:**

1. For each writer in the inventory (`create/update/delete MethodOperation`, `…Material`, `…Step`, `…StepSlide`, `…Parameter`, `…Tool`, step and tool links, orders, `duplicateMethodOperationStep`, `setOperationWorkInstruction` for make roots):
   1. Read the root's head `revision`.
   2. Build the one-change changeset.
   3. Call `commitMethodChange` with source `API`, a generated message and the key `api:{requestId}`.
2. Keep each operation's name, input and output.
3. Delete each `upsert…` / `delete…` building block that has no caller left.
4. Run the existing item integration tests.

If an operation's output needs a field that the commit does not return (for example a created row's `id`), return it from `writes`. Do not read again.

**Verify:**

```bash
pnpm run generate:mcp
cd tests && pnpm exec vitest run integration/items
# Expected: generate:mcp succeeds with no contract change; tests pass
```

**Out of scope:** UI components (Task 33).

## Task 14: Quote operations through the commit engine

**Depends on:** 11
**Files:**

- Modify: `apps/erp/app/modules/sales/sales.server.ts`, `apps/erp/app/modules/sales/sales.service.ts`
- Modify: `apps/erp/app/modules/production/production.server.ts` — `updateQuoteOperationStepOrder` (8418)

**Steps:**

1. Repeat Task 13 step 1 for the 18 quote MCP operations and `deleteQuoteMaterialsAndReprice` / `deleteQuoteOperationsAndReprice`.
2. Move the reprice out of the transaction. Send the Inngest event `carbon/quote-line-reprice` with id `{rootId}:{revision}`.
3. Add a test in `tests/integration/sales/` (new file `quote-method-commit.test.ts`): a write to a Sent quote's method returns `method_not_editable`.

**Verify:**

```bash
pnpm run generate:mcp
cd tests && pnpm exec vitest run integration/sales
# Expected: pass
```

## Task 15: Job operations through the commit engine

**Depends on:** 11
**Files:**

- Modify: `apps/erp/app/modules/production/production.server.ts`, `production.service.ts`

**Steps:**

1. Repeat Task 13 step 1 for the 27 job MCP operations and the non-MCP deletes (`deleteJobMaterials`, `deleteJobOperations`).
2. Remove the per-function `requireJob` calls that the commit's parent check now covers.
3. Leave the execution writers in the inventory list (d) unchanged.
4. Mark each execution write to a job method table with the comment `// execution-state write`, for Task 18.

**Verify:**

```bash
pnpm run generate:mcp
cd tests && pnpm exec vitest run integration/production
# Expected: pass
```

## Task 16: Copy paths carry lineage, uses and stamps

**Depends on:** 11
**Files:**

- Modify: `apps/erp/app/modules/production/production.service.ts` — `getMethod` cases and the 3 child helpers
- Modify: `apps/erp/app/modules/items/items.service.ts` — `createMakeMethodVersion`
- Create: `tests/integration/production/method-lineage-copy.test.ts`

**Steps:**

1. In `insertOperationChildren`, `copyStepSlides` and `copyMaterialStepLinks`, select `lineageId` from each source row. Write it to each target row.
2. In each of the 12 `getMethod` cases, do the same for operation and material inserts. The case lines are in the inventory table (19071 … 24963).
3. Copy the `*MaterialUse` rows in each case, after the materials and steps. Remap `kitMaterialId` and the step id through the existing id maps.
4. At the end of each case, call `stampMethodRevision` on the target root with source `Copy` and summary `{ op: "copy", source: { type, id } }`.
5. For `itemToJob`, `itemToJobMakeMethod`, `itemToQuoteLine` and `itemToQuoteMakeMethod`, set `sourceSnapshotId`. Read it from `methodVersionSnapshot` by `makeMethodId`, or leave it null.
6. For `quoteLineToJob`, copy `sourceSnapshotId` from the quote root.
7. Test: an item to job copy gives each job operation the item operation's `lineageId`. A new version keeps every `lineageId`.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/production/method-lineage-copy integration/items/copy-method integration/production/step-links-copy
# Expected: pass
```

**Deviation (executed):** `sourceSnapshotId` (steps 5–6) moves to Task 20, where the snapshots exist. A configured bill of process that names one operation twice gives the repeat a fresh lineage (`uniqueLineage`), so the unique index holds. Rework and re-inspection steps copied into the same level take a fresh lineage.

## Task 17: Sync, import and change notice paths stamp

**Depends on:** 11
**Steps:**

1. Call `stampMethodRevision` (source `Sync`) in the same transaction as the write in each of these paths:
   - `syncMakeMethod`
   - the Onshape push paths (settings.service.ts:7663, 7781, 9299, 9316, 5597, 5672)
   - `createPartFromComponent` (packages/ee/src/paperless-parts/lib/lib.ts:2433)
   - `insertQuoteLines` (Paperless, lib.ts:3184)
   - `syncAssemblyInstructionToOperation`
   - `activateAssemblyInstructionVersion`
   - `cloneReworkOperations`
   - `insertCorrectionOperations`
   - `steps.inspection`
2. Call it with source `Copy` in `importMethods` / `writeGroup` and `saveBackMethod`.
3. Call it with source `Change Notice` in `createChangeNoticeDraftMethod` and `deleteChangeNoticeDrafts`.
4. If a path writes through the supabase client with no transaction, STOP and report that path. Do not add a second write after it.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/items integration/production
# Expected: pass
```

**Deviation (executed):** `createChangeNoticeDraftMethod` writes its rows through `getMethod`, so they are stamped `Copy`, not `Change Notice`. `deleteChangeNoticeDrafts` deletes the draft roots with their rows, so it takes no stamp (marked `// deleted with its method`). Sourcing cascades and repointed references (`cascadeSourcing…`, `updateDefaultRevision`, activation, inspection document activation) stamp every method they change with `stampMakeMethods`, locking the methods before their rows. `updateDefaultRevision` became one Kysely transaction. STOPPED, not stamped: the Onshape line push and release deletes (settings.service.ts), Paperless `createPartFromComponent` and `insertQuoteLines`, and the MES inspection steps route write through the Supabase client with no transaction.

## Task 18: Check `method-writes-through-commit`

**Depends on:** 13–17
**Files:**

- Create: `ci/checks/src/conformance/data-access/method-writes-through-commit.ts` and `.test.ts`
- Modify: `ci/checks/src/checks.ts` — register it
- Copy from (precedent): `ci/checks/src/conformance/data-access/no-db-client-in-service.ts` and its test

**Steps:**

1. Flag a line that writes one of the 24 method tables. The forms are `insertInto("<t>")`, `updateTable("<t>")`, `deleteFrom("<t>")` and `.from("<t>").insert|update|upsert|delete`.
2. Allow it when the enclosing function body contains `commitMethodChange(`, `stampMethodRevision(` or `applyMethodWrites(`.
3. Also allow it when the line above has `// execution-state write`.
4. Test 4 cases: a bare write fails; a write in a function that stamps passes; a marked execution write passes; a `.tsx` client write fails.

**Verify:**

```bash
pnpm --filter @carbon/checks test -- method-writes-through-commit
pnpm --filter @carbon/checks conformance
# Expected: tests pass; conformance reports 0 new violations
```

## Task 18 (continued): the 11 writes with no transaction

**Decision (user):** convert each site to one Kysely transaction. The transaction writes the rows and stamps the method together. An Onshape push becomes all-or-nothing per assembly.

**Why a package move:** `packages/ee` (Paperless) cannot import `apps/erp`. The stamp must live in a package.

**Steps:**

1. Move `stampMethodRevision`, `stampMakeMethods`, `insertMethodRevision` and `getRevisionRootId` to `packages/database/src/method-revision.ts`. Export them as `@carbon/database/method-revision`. `items.service.ts` re-imports them. It keeps no copy.
2. Onshape (`settings.service.ts`):
   1. In `pushOnshapeAssembly`, put the line updates (~7694) and the line removals (~7812) in the transaction that already runs `insertOwnedMethodLines` and `stampOnshapePush`.
   2. In `pushOnshapeRelease`, put the two `methodMaterial` deletes (~9330, ~9347) in one transaction per release with `stampOnshapePush`.
   3. On a failed transaction, add one line to `summary.errors` for the assembly. Do not record partial lines.
3. Paperless (`packages/ee/src/paperless-parts/lib/lib.ts`):
   1. Add a `db: Kysely<KyselyDatabase>` argument to `createPartFromComponent` and `insertQuoteLines`.
   2. Write the `methodOperation`/`methodMaterial` and `quoteOperation`/`quoteMaterial` inserts with Kysely in one transaction.
   3. Stamp each make method or quote line root in that transaction, with source `Sync`.
   4. Pass `getJobDatabaseClient()` (or the caller's `db`) from each caller.
4. MES (`apps/mes/app/routes/x+/steps.inspection.tsx`): move the `jobOperationStep` insert into an MES service with the MES Kysely client. Stamp the job root in the same transaction.
5. Add one integration test per path: a failed write leaves no rows and no `methodRevision`. A good write makes exactly 1 `Sync` revision.
6. Register the check and commit Task 18 with the gate at 0 new violations.

**Verify:**

```bash
cd ci/checks && pnpm run gate
cd tests && pnpm exec vitest run integration/integrations integration/mes integration/items
pnpm exec turbo run typecheck --filter=erp --filter=mes --filter=@carbon/ee
# Expected: 0 new violations; tests and typechecks pass
```

## Task 19: Snapshot builder and hash

**Depends on:** 7
**Steps:**

1. Add the pure `buildMethodSnapshot(doc)`. It keeps only content fields: no `id`, `createdAt` or `updatedAt`. It sorts each array by `lineageId` and keeps `order`.
2. Add `hashMethodSnapshot(snapshot)`, a SHA-256 of a canonical JSON with sorted keys. Use `node:crypto`.
3. Test: the same rows in a different read order give the same hash; a changed step name gives a new hash.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts -t snapshot
# Expected: pass
```

## Task 20: Snapshot on activation, `sourceSnapshotId` on copy, backfill job

**Depends on:** 16, 19
**Files:**

- Modify: `apps/erp/app/modules/shared/shared.service.ts` — `convertDocument`, case `methodVersionToActive`, after line ~9791
- Create: `packages/jobs/src/inngest/functions/scheduled/method-snapshot-backfill.ts`
- Modify: `packages/jobs/src/inngest/index.ts`, `packages/lib/src/events.ts`
- Copy from (precedent): `packages/jobs/src/inngest/functions/integrations/onshape-revision-sync.ts:290`

**Steps:**

1. In the activation transaction, after the status update, call `readMethodDocument(trx, …)` and `buildMethodSnapshot`. Insert into `methodVersionSnapshot`.
2. Use `ON CONFLICT ("makeMethodId", "companyId") DO NOTHING`, so a retry is safe.
3. Add an Inngest function `method-snapshot-backfill`, triggered by event `carbon/method-snapshot-backfill`. It runs one `step.run` per company. It snapshots every Active version without a snapshot.
4. Extend `make-method-version.test.ts`: activation writes 1 snapshot, and its hash equals a rebuilt hash.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/items/make-method-version
# Expected: pass
```

## Task 21: History reads and lineage diff

**Depends on:** 19
**Files:**

- Modify: `items.service.ts`, `items.server.ts`, `items.service.test.ts`

**Steps:**

1. Add an option `pairBy?: "lineageId"` to `diffMethod`. When it is set, pair rows on `lineageId` and skip `correlate`. Use a `Map`, not `Array.find`.
2. Add `getMethodCommits(db, root, { cursor, limit: 25 })`. It selects the commit fields without `changes` and orders by `revision DESC`. Paginate by keyset on `revision`.
3. Add `getMethodCommit(db, root, revision)`, which includes `changes`.
4. Add `diffMethodSnapshots(db, fromSnapshotId, toSnapshotId)`. It reads 2 rows and calls `diffMethod` with `pairBy`.
5. Add read operations with `@mcp read`, gated like Task 11.
6. Test: `pairBy` pairs a renamed step as modified, not as removed and added.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts -t diffMethod
pnpm run generate:mcp
# Expected: pass
```

## Task 22: Draft service

**Depends on:** 11
**Steps:**

1. Add `saveMethodDraft(db, input, userId, companyId)`. It upserts on the unique `(userId, root)` index and sets `updatedAt = now()`.
2. Add `discardMethodDraft`.
3. Add `getMethodDrafts(db, root, companyId)`. It returns `userId`, the user's name and `updatedAt` for drafts updated in the last 15 minutes, other than the caller's.
4. Add operations `saveMethodDraft`, `discardMethodDraft` and `getMethodDraft`. Do not tag `saveMethodDraft` `@mcp`: a draft is a UI concern.
5. `commitMethodChange` deletes the caller's draft when the source is `Editor` (Task 11, step 10).

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/items/method-commit -t draft
# Expected: pass (add 2 tests: a save is private to its user; a commit removes the draft)
```

## Task 23: API resource routes

**Depends on:** 11, 21, 22
**Files:**

- Create, under `apps/erp/app/routes/api+/methods+/`:
  - `$rootType.$rootId.document.ts`
  - `$rootType.$rootId.draft.ts`
  - `$rootType.$rootId.commits.ts`
  - `$rootType.$rootId.commits.$revision.ts`
  - `make.$id.diff.ts`
- Copy from (precedent): `apps/erp/app/routes/api+/inventory.stock-transfer.move.ts`

**Steps:**

1. In each file, call `authorize(request)`, then `api.items.<operation>`.
2. Return `Response.json(data, { status })`. Map the error category to the status with `ERROR_STATUS`.
3. Shape every error body as `{ error: { type, message, details } }`.
4. In `commits.ts` POST, read the `Idempotency-Key` header. Refuse a missing key with 400.
5. Add `path.to.api.method*` helpers in `apps/erp/app/utils/path.ts`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no new errors (main agent only)
```

## Task 24: `mergeMethodUpgrade`

**Depends on:** 20
**Steps:**

1. Add the pure `mergeMethodUpgrade(base: Snapshot, theirs: Snapshot, ours: MethodDocument)`. It returns `{ changes: MethodChange[], conflicts: UpgradeConflict[] }`.
2. Pair rows on `lineageId` across all 3 inputs. Use maps.
3. A field that only `theirs` changed becomes an `update`. A field that both sides changed to different values is a conflict.
4. A row that only exists in `theirs` becomes a `create`. A row `theirs` deleted that `ours` did not change becomes a `delete`.
5. Run `planMethodChange` on the result with the job's `recorded` data. Turn each refusal into a conflict.
6. Test 6 cases: a clean field, a both-sides conflict, an add, a delete, a delete refused by records, a move.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/items.service.test.ts -t mergeMethodUpgrade
# Expected: pass
```

## Task 25: Rollout read

**Depends on:** 24
**Steps:**

1. Add `getMethodRollout(db, snapshotId, { cursor, limit: 25 }, companyId)`.
2. Select the open jobs (not in `locked`) whose root `sourceSnapshotId` is an older snapshot of the same item. Also select the same item's jobs with a null `sourceSnapshotId`, as "No upgrade base".
3. Read the 2 snapshots once.
4. Read the page's job documents with one query per table, `jobMakeMethodId IN (…)`.
5. Classify each job with `mergeMethodUpgrade`: Ready (no production), Ready (no touched work), Needs review, No upgrade base.
6. Add the operation `getMethodRollout` (`production` View).

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/production/method-upgrade -t rollout
# Expected: pass (create the file in Task 26; write the rollout tests here)
```

## Task 26: Upgrade operation and Inngest function

**Depends on:** 25
**Files:**

- Modify: `production.server.ts` — `upgradeJobMethod`
- Create: `packages/jobs/src/inngest/functions/method-upgrade.ts`
- Modify: `packages/jobs/src/inngest/index.ts`, `packages/lib/src/events.ts`
- Create: `tests/integration/production/method-upgrade.test.ts`

**Steps:**

1. Add `upgradeJobMethod({ jobId, snapshotId, expectedRevision, resolutions })`. It sends `carbon/method-upgrade` with id `upgrade:{jobId}:{snapshotId}` and returns 202.
2. Inngest function `method-upgrade`:
   - Set `idempotency: "event.data.id"`, `retries: 3` and `concurrency: { key: "event.data.jobId", limit: 1 }`.
   - Step 1 reads and merges.
   - Step 2 calls `commitMethodChange` with source `Upgrade` and key `upgrade:{jobId}:{snapshotId}`.
   - Step 2 sets `sourceSnapshotId`, `version`, `fromSnapshotId`, `toSnapshotId` and `exceptions`.
3. If the commit returns `conflict`, record the job as Needs review and end. Do not retry.
4. Test: a clean upgrade keeps every shared row id. A second run with the same event id is a no-op. A job with records on a removed step needs review.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/production/method-upgrade
# Expected: pass
```

## Task 27: Points of use in scrap and MES

**Depends on:** 10, 16
**Files:**

- Modify: `packages/database/src/scrappable-parts.ts` (`getScrappableParts`, :65)
- Modify: `apps/mes/app/services/operations.service.ts` (`getJobMaterialsByOperationId`, :1772)
- Modify: `apps/mes/app/components/JobOperation/components/Materials.tsx` (:464)

**Steps:**

1. In `getScrappableParts`, list each part at most once:
   1. Parts with `jobOperationId = op`, unless every use of the part is on another operation.
   2. Kit parts with a `jobMaterialUse` on a step of `op`.
   3. Parts with no operation and no use, as today.
2. In `getJobMaterialsByOperationId`, add the kit parts used at the operation's steps. Mark them `via: { kitMaterialId, kitOperationId }`.
3. In `Materials.tsx`, show "via Kit {readableId} (issued at op {n})" for those rows.
4. Test (`tests/integration/inventory/scrap-points-of-use.test.ts`): a kit part used at op 30 shows at op 30, not at op 10. A scrap at op 30 relieves it once.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/inventory/scrap-points-of-use
pnpm exec turbo run typecheck --filter=mes
# Expected: pass
```

## Task 28: Issue fixes

**Depends on:** 5
**Files:**

- Modify: `apps/erp/app/modules/inventory/inventory.service.ts` (`issueJobOperationMaterials`, :29334)

**Steps:**

1. De-duplicate `materialsToIssue` by `jobMaterial.id` after the kit children are added (:29392–29418). Use a `Map`.
2. For a kit child, multiply its `quantity` by the kit line's `quantity`, not by the operation's units. Keep the `estimatedQuantity` cap.
3. Add 2 tests to `tests/integration/production/job-material-issue-concurrency.test.ts`: a part linked to its kit's operation issues once; a kit of quantity 2 issues 2 × the per-kit quantity.
4. Keep `issueJobOperationMaterials` in `ci/checks/guarded-code.json`.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/production/job-material-issue-concurrency
# Expected: pass
```

## Task 29: Editor store

**Depends on:** 23
**Files:**

- Create: `apps/erp/app/modules/items/ui/MethodEditor/store.ts`, `context.tsx`, `apply-changes.ts`, `apply-changes.test.ts`
- Copy from (precedent): `apps/erp/app/modules/workflows/ui/Builder/store.ts` and `context.tsx`; `apps/erp/app/modules/production/ui/Schedule/Kanban/drag-lifecycle.ts` (a pure reducer with a test)

**Steps:**

1. Add the pure `applyChanges(doc, changes)`. It returns the working document with dirty marks per row: `added | changed | moved | deleted`.
2. Create the store with `createStore`. State: `head`, `changes`, `baseValues`, `selection`, `conflicts`. Actions: `apply`, `undo`, `discard`, `rebase(head, conflicts)`, `setHead`.
3. Run a debounced (2 s) `fetch PUT …/draft` inside the `apply` action. Use no `useEffect`.
4. Add `useMethodEditor(selector)` with `useStore` and a shallow variant.
5. Test `applyChanges`: a move marks 1 row moved, and a create under a new operation shows nested.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor
# Expected: pass
```

## Task 30: Outline, detail panel and commands

**Depends on:** 29
**Files:**

- Create, in `apps/erp/app/modules/items/ui/MethodEditor/`:
  - `MethodEditor.tsx`
  - `Outline.tsx`
  - `OutlineOperationRow.tsx`
  - `OutlineStepRow.tsx`
  - `DetailPanel.tsx`
  - `MoveToOperationDialog.tsx`
  - `SaveBar.tsx`
- Copy from (precedent):
  - the field inputs and step editors in `apps/erp/app/modules/items/ui/Item/BillOfProcess.tsx` (`OperationForm` :1181, `AttributesListItem` :2717): reuse the inputs, not the forms
  - drag and drop: `production/ui/Schedule/Kanban/Kanban.tsx` and `components/ColumnCard.tsx`

**Steps:**

1. Load the `carbon-design` skill before you write the UI.
2. `MethodEditor` is a resizable 2-pane layout: the outline on the left, the detail panel on the right, and the header and save bar on top.
3. `Outline` uses `DndContext` with one `SortableContext` per operation. A drop between operations dispatches `move`.
4. Each row shows its dirty mark, counts and times. Add Expand all and Collapse all.
5. `DetailPanel` edits fields in place. Each edit dispatches `update` to the store. Show no Save button per field.
6. Commands: multi-select with Shift and Cmd, "Move to op…", Cmd+X and Cmd+V, and Cmd+Enter to open the review.
7. Block navigation with `useBlocker` (React Router) while `changes.length > 0`.
8. `SaveBar` shows "{n} unsaved changes", Discard, and Review & save.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no new errors (main agent only)
```

## Task 31: Review, conflicts and history panel

**Depends on:** 30
**Files:**

- Create: `MethodEditor/ReviewDialog.tsx`, `MethodEditor/ConflictBanner.tsx`, `MethodEditor/HistoryPanel.tsx`
- Copy from (precedent): `apps/erp/app/modules/items/ui/ChangeNotice/ChangeNoticeDiffViewer.tsx`

**Steps:**

1. In `ReviewDialog`, run `diffMethod` with `pairBy: "lineageId"` on head and working copy. Render it with `ChangeNoticeDiffViewer` (`bare`). Add a required message field.
2. Submit to `POST …/commits` with a fresh `Idempotency-Key`.
3. On a 409, call `rebase` with the returned head and conflicts. Show `ConflictBanner`: per later commit, author, time and message, with a link to its diff.
4. Mark each conflicting field in the review, with "Keep mine" and "Take theirs". Disable Save until no conflict is open.
5. On a 422, list the refusals with their reasons and keep the review open.
6. `HistoryPanel` is a drawer. It lists commits 25 per page with infinite scroll. A click loads one commit's changes into the diff viewer.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no new errors
```

## Task 32: Where-used matrix

**Depends on:** 31
**Files:**

- Create: `MethodEditor/WhereUsedMatrix.tsx`, `MethodEditor/where-used.ts`, `where-used.test.ts`
- Copy from (precedent): the Kanban drag code from Task 30

**Steps:**

1. Add the pure `buildWhereUsed(doc)`. Rows are parts and tools. Columns are operations. Each cell holds the quantity and the step names. Kit parts show at their point of use with `via`. Totals count supply points only.
2. Render it as a tab beside the outline. Drag a cell to another column to dispatch `move` (a part or a tool) or a use `update`.
3. Test: a kit part with uses at op 20 and op 30 shows in both cells, and its total stays the per-kit quantity.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/where-used.test.ts
# Expected: pass
```

## Task 33: Wire the editor into item, quote and job routes; remove the old editor

**Depends on:** 32
**Files:**

- Modify: `apps/erp/app/routes/x+/part+/$itemId.make.$makeMethodId.tsx`, `tool+/…`, `service+/…`, `quote+/$quoteId.$lineId.make.$methodId.tsx`, `job+/$jobId.make.$methodId.tsx`
- Delete: `items/ui/Item/BillOfProcess.tsx`, `BillOfMaterial.tsx`, `sales/ui/Quotes/QuoteBillOfProcess.tsx`, `QuoteBillOfMaterial.tsx`, `production/ui/Jobs/JobBillOfProcess.tsx`, `JobBillOfMaterial.tsx`
- Delete: the route files under `x+/items+/methods+/`, `x+/quote+/methods+/` and `x+/job+/methods+/` that only these components called
- Modify: `apps/erp/app/utils/path.ts` — remove unused helpers

**Steps:**

1. In each route loader, replace the separate method reads with `api.items.getMethodDocument({ root })`. Keep the other reads (tags, manufacturing, corrections).
2. Render `<MethodEditor root={…} document={…} />` in place of the 2 cards.
3. Before you delete a route file, grep its `path.to` helper. Delete only the files with no caller left.
4. Keep `JobOperationsTable.tsx`, but send its structural edits through `commitMethod`. Mark its execution edits `// execution-state write`.

If a deleted component is imported anywhere else, STOP and report.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm --filter @carbon/checks conformance
# Expected: no errors; 0 new violations
```

## Task 34: Rollout screen

**Depends on:** 26, 33
**Files:**

- Create: `apps/erp/app/routes/x+/items+/methods+/version.$id.rollout.tsx`, `MethodEditor/RolloutTable.tsx`
- Modify: `apps/erp/app/modules/items/ui/Item/MakeMethodTools.tsx` — a "Roll out to jobs" item in `versionMenu` for Active versions
- Copy from (precedent): an existing ERP table with selection and infinite scroll (`table-infinite-scroll` rule)

**Steps:**

1. List jobs from `getMethodRollout`, with state chips and selection. Ready jobs with no production are selected by default.
2. "Upgrade selected" calls `upgradeJobMethod` once per job.
3. "Review" on a Needs review job opens `ReviewDialog` in upgrade mode. Each conflict there offers "Keep job's" or "Skip job".
4. The list refreshes the job states from the server.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no new errors
```

## Task 35: Guides, spec and product docs

**Depends on:** 33, 34
**Files:**

- Modify: `apps/erp/app/modules/items/AGENTS.md`, `apps/erp/app/modules/items/docs/revision-system.md`
- Create: `apps/erp/app/modules/items/docs/method-commits.md`, and list it in the items `AGENTS.md`
- Modify: `.ai/specs/2026-12-09-methods-editor-redesign.md` — lineage is `id('lin')`; bulk writers stamp; Changelog
- Modify: the product docs for the method editor under `docs/content/` (use the `carbon-docs` skill)

**Steps:**

1. In `method-commits.md`, write the commit engine rules, the lock order, the stamps and the check, in STE-80.
2. In the items `AGENTS.md`, add `commitMethodChange` under "Where to start reading". Add "Never write a method table outside the commit engine" under Never.
3. Do the STE-80 review pass on each changed guide and on the spec.

**Verify:**

```bash
pnpm --filter @carbon/checks conformance
# Expected: 0 new violations (feature-doc-linked passes)
```

## Task 36: Full verification

**Depends on:** all
**Steps:**

1. Run `pnpm run generate:mcp`.
2. Run the `erp` typecheck once (main agent only).
3. Run `pnpm --filter erp test`, `pnpm --filter @carbon/checks test` and the integration folders `items`, `production`, `sales`, `inventory`.
4. Run `pnpm run lint` and `pnpm run format`.
5. Add `tests/e2e/items/method-editor.e2e.ts`. It edits 3 steps on 2 operations, commits once and reloads, then checks that all 3 changes are there.
6. Run `pnpm --filter @carbon/tests e2e --changed-since origin/main`.
7. Run `/test` in the browser for each spec acceptance criterion with a UI part. With the user's permission, use the `auth` skill first.
8. Delete `.ai/plans/…` and `.ai/research/…` before the PR is ready.

**Verify:**

```bash
pnpm run generate:mcp && pnpm exec turbo run typecheck --filter=erp && pnpm --filter erp test
# Expected: all succeed
```

## Acceptance criteria coverage

| Spec criterion | Tasks |
|---|---|
| Edit 3 steps on 2 operations, commit once | 30, 31, 36 |
| New operation with steps and a tool in one commit | 8, 30 |
| Dirty marks, unsaved count, navigation block | 29, 30 |
| Draft survives a browser close | 22, 29 |
| A and B conflict, rebase, r5 | 11, 31 |
| Two parallel commits make one revision | 12 |
| Same idempotency key, one revision | 12 |
| MCP write makes one revision with source API | 13 |
| Step move takes tools and parts | 9 |
| Shared part refused | 9 |
| Reorder records one move | 8 |
| Commit refused on Active, Sent quote, Completed job | 11, 12, 14 |
| Step with records: delete refused, text edit kept | 10, 12 |
| Snapshot hash matches a rebuild | 19, 20 |
| Rollout states | 25 |
| Upgrade keeps row ids, history entry | 26 |
| Kit part at 2 steps, demand and issue unchanged | 27, 28 |
| Scrap relieves once, not listed at op 10 | 27 |
| Uses over quantity refused | 10 |
| Issue once with a kit link | 28 |
| History list and one commit, one query each | 21 |
