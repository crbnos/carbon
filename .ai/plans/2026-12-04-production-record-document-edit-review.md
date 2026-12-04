# Thermo-nuclear review: Production Record "Edit document"

> **Changed 2026-12-04: always editable, one edit per job.** The user reversed the per-version rule. A Production Record edit belongs to the job (`documentId` = `job.id`) and is never locked. The live record and every version print the company template with it. Confirm stores no template, a correction copies nothing, and `productionRecord` has no `notes` or `printedTemplate` column. The tasks below that lock, freeze, copy or store notes are history: the spec's "Changed 2026-12-04" section is the current design.

Target: the uncommitted working-tree changes on `feat/production-record` (`git diff HEAD` plus the untracked files). Spec: `.ai/specs/2026-12-04-production-record-document-edit.md`. Plan: `.ai/plans/2026-12-04-production-record-document-edit.md`.

Excluded: `.ai/`, `.context/`, `packages/database/src/types.ts`, `packages/database/src/swagger-docs-schema.ts`, `packages/locale/**/*.po`, `tool-manifest.digest.json`, `packages/jobs/manifests/*`.

What I ran:

- `SUPABASE_DB_URL=… pnpm exec vitest run integration/production/production-record-document-edit.test.ts` (in `tests/`): 3 of 3 passed.
- A scratch vitest file outside the repo (`/tmp/tnr/check.test.ts`) that calls `validateDocumentEdit` and `applyDocumentEdit`. The output is in Blocker 2.
- `pnpm db:check:backups`: "restorable".
- `EXPLAIN ANALYZE` and `pg_indexes` on `documentEdit` and `productionRecord`.
- I did not run the `erp` typecheck, `generate:mcp` or e2e. The task forbids the first two.

## Blockers

### 1. A company template change rewrites every Confirmed record PDF

**Status: fixed (fix 1, freeze at Confirm).** The spec records it as "Autonomous (review fix)"; the plan adds Task 18.

- `packages/database/supabase/migrations/20261204060000_production-record.sql`: new column `productionRecord."printedTemplate" JSONB`.
- `packages/lib/src/document-edit.server.ts`: `getPrintedTemplateIn` reads the company template and the edit through Kysely, inside the caller's transaction.
- `apps/erp/app/modules/production/production.service.ts`: `confirmProductionRecordVersion` reads that template after the row lock and stores it in the UPDATE that sets Confirmed. `getProductionRecordTemplate` returns the stored template when there is one, else the company template with the edit.
- `apps/erp/app/modules/production/production.pdf.tsx`: `renderProductionRecordPdf` reads its template and notes through `getProductionRecordTemplate`. The page PDF, the locked editor preview and its Download all print the stored template.
- Tests: "a Confirmed version keeps printing the template it was confirmed with" (`tests/integration/production/production-record-document-edit.test.ts`), and the read order under the lock in `production.production-record.test.ts`. The integration test fails when the stored column is not written.
- Left as is: the seeded Confirmed version has no stored template, because `@carbon/database` cannot import `@carbon/documents`. The read-only editor panel of a locked version still lists the company template with the edit; only its PDF shows the stored template. The letterhead section content stays live.

- Spec Goal 2 says: "A confirmed PDF never changes." The code does not do this.
- `renderProductionRecordPdf` (`apps/erp/app/modules/production/production.pdf.tsx:473`) prints a saved version through `getPrintedTemplate` (`packages/lib/src/document-edit.server.ts:89`). That function reads the company template at print time and puts the version's edit on top.
- `BLOCK_META` makes the five tables hideable (`packages/documents/src/template/defaults.ts:214-249`). So an admin who hides Scrap in Settings → Document Templates removes the Scrap table from every Confirmed and Superseded PDF. The section numbers change too. Nothing records that the PDF changed.
- The product doc says so (`docs/content/docs/reference/production-record.mdx:79`, "a confirmed version included"). Spec acceptance criterion 7 also wants it. But Goal 2 and the "record is evidence" premise say the opposite. Before this change, only the title and subtitle could change after Confirm. Now whole sections can.
- Fix (pick one and write it in the spec):
  1. At Confirm, freeze the template. In `confirmProductionRecordVersion`, write the version's `documentEdit` as the full resolved template (blocks, texts, hidden lists), under the row lock you already take. A Confirmed version then prints what was signed.
  2. Or keep the behavior and delete Goal 2. Then refuse a company-level hide of a record table, so a template change can only reword.

### 2. A crafted save can hide the identification and both signature boxes

**Status: fixed.** `validateDocumentEdit` (`packages/documents/src/template/edit.ts`) gives a `notHideable` problem for `visible: false` on a block whose `BLOCK_META` is not hideable, for every document type. A save refuses it. `editToPrint` refuses it on Download, as it does every other text problem. The check is in `validateDocumentEdit`, not `validateTemplateText`: `resolveTemplate` appends a missing built-in block hidden, so a company template check could refuse templates that are valid today. Test: "refuses hiding a block that must print, and still hides one that may" (`packages/documents/src/template/edit.test.ts`).

- The spec and the doc say these always print (`docs/content/docs/reference/production-record.mdx:87`). Only the editor UI enforces it, through `BLOCK_META.hideable: false` (`defaults.ts:207-211`, `:252-257`).
- `validateDocumentEdit` (`packages/documents/src/template/edit.ts:304`) checks texts and values only, never block visibility. `validateTemplateText` does not check it either. `saveDocumentEdit` (`apps/erp/app/modules/settings/settings.server.ts:2186-2196`) runs only that check.
- Proof. This edit gives no problems, and both blocks come out hidden:

  ```text
  edit = { blocks: { recordSignOff: { visible: false }, recordIdentification: { visible: false } } }
  validateDocumentEdit → problems: []
  applyDocumentEdit → hidden: ["recordIdentification", "recordSignOff"]
  ```

- Anyone with Edit on Jobs can POST that to `/api/document-edit/productionRecord/<id>` while the version is Reviewed. The edit freezes at Confirm. The signed PDF then has no sign-off boxes and no identification.
- Fix: in `validateTemplateText` (so both the company template and a document edit go through it), add a `notHideable` problem for each block where `visible === false` and `BLOCK_META[type].hideable === false`. It uses the same pattern as the text check at `packages/documents/src/template/texts/validate.ts:267-276`. Add a case to `edit.test.ts` next to "refuses a value edit on a production record". The check fixes this for every document type at once.

## Code-judo / simplification

### The identification rows have two sources, and the old one is now dead code

- `productionRecordHeader` (`packages/database/src/production-record/sections.ts:126`) lists the identification rows and skips an empty address, tax id or VAT number. Its only consumer was the old file route. `git grep productionRecordHeader` now finds only its definition and its re-export (`packages/database/src/production-record.ts:26`).
- The change builds the same list again in 3 places:
  1. The 11-field `ProductionRecordIdentification` object (`production.pdf.tsx:527-539`).
  2. `SKIPPED_WHEN_EMPTY` (`packages/documents/src/pdf/blocks/productionRecord/IdentificationBlock.tsx:23`).
  3. A second `values` map (`IdentificationBlock.tsx:44-56`).
- Simpler: give each field of `productionRecordHeader` a `key` (the catalog key: `company`, `job`, `duration`, and the others). The renderer then passes `rows: { key, value }[]`, already formatted, and `IdentificationBlock` prints `t(row.key)`. That deletes `ProductionRecordIdentification`, `SKIPPED_WHEN_EMPTY`, the `values` map and the dead export. Which rows print and which skip then has one owner. `buildProductionRecordVars` reads the 5 values it needs from `record.job` instead.

### `getProductionRecordPrintSource` is a second "load one version for display"

- `getProductionRecordPrintSource` (`apps/erp/app/modules/production/production.service.ts:32247`) reads the job, the versions and the snapshot, then finds `selected` and `supersededBy`. `getProductionRecord` (`production.server.ts`, the `run` above `reviewProductionRecord`) does the same steps for a saved version.
- Simpler: extract one building block, for example `getProductionRecordVersionView(db, companyId, jobId, selected)`. It returns `{ jobReadableId, record, selected, supersededBy }`, and both callers use it. Then the "print the same thing the page shows" rule cannot drift between the page and the preview.

### Rendering to a Buffer is written by hand again

- `production.pdf.tsx:594-619` copies the 12-line stream-to-Buffer promise. `renderPdfToBuffer` (`packages/lib/src/document-data.server.ts:24`) already does this. `.claude/rules/pdf-generation-patterns.md` names it.
- Use `const body = await renderPdfToBuffer(<ProductionRecordPDF … />)`.

### Two maps lead from a section to a block

- `PRODUCTION_RECORD_TABLES` (`production.pdf.tsx:435`) maps `csvSection` to a table key. `PRODUCTION_RECORD_TABLE_BLOCKS` (`packages/documents/src/pdf/blocks/productionRecord/types.ts:25`) maps the block type to the same table key. The renderer then needs a cast (`production.pdf.tsx:562`).
- Simpler: key `tables` by block type (`recordMaterials`, and the other 4). The renderer maps `csvSection` to the block type once. `RecordTableBlock` then reads `data.tables[block.type]`. That deletes `ProductionRecordTableKey`, one map and the cast.

## Performance

- The download path, which every user hits, gains 3 reads: `documentTemplate`, `documentEdit`, and `productionRecord.notes`. It also gains `resolveSections`. The Edit document preview adds one read of `productionRecord` by id before its 3 parallel reads.
- Each read is a keyed lookup with a unique index: `documentEdit_companyId_documentType_documentId_key` and `productionRecord_pkey (id, companyId)`.
- Measured on the demo seed only (2 `documentEdit` rows, 3 `productionRecord` rows): a sequential scan, 0.008 ms and 0.007 ms. This is not evidence at scale. Each read is a keyed lookup of 1 row on a unique index, so I expect no growth with row count. I did not verify this on seeded volume.
- The table render work did not change. It moved from the route into the blocks.

## Risks / questions

- **The superseded warning can be blanked before Confirm.** `supersededNotice` is a plain `text` (`packages/documents/src/template/texts/productionRecord.ts:30`). A Reviewed version's edit can change it to "" or to any other sentence. The edit freezes at Confirm. When a later correction supersedes this version, its PDF prints that text, or an empty box, instead of "Superseded by version N". The footer still says "superseded" because code builds it. Question: should this text be locked, or checked to keep its two variables?
- **The renamed migration does not upgrade a database that ran the old one.** A database that applied `20261202122501_production-record.sql`, such as a teammate's local stack or a preview database, sees `20261204060000` as new. `CREATE TABLE IF NOT EXISTS` then skips, so `notes` is never added and Save fails. That database also keeps the two `companySettings` columns. A reset fixes it. Tell anyone who checked out the branch earlier.
- **The backup manifest is stale until commit.** `packages/jobs/manifests/schema.json` still lists `productionRecordTitle` and `productionRecordSubtitle`, and it does not have `productionRecord.notes`. `pnpm db:check:backups` says "restorable". The pre-commit hook rewrites the file with `--stage`.
- **No test runs Save and Confirm on two connections.** Both take `FOR UPDATE` on the version row (`saveDocumentEditRow`, `settings.service.ts:10388-10394`; Confirm, `production.service.ts` about line 32420). The ordering is sound by reading, but no test proves it. Other document types share the same save path.
- **Test realism.** The integration tests run as the system context. The Kysely save path also runs as the system context, so this is the real caller. The RLS read of a `productionRecord` edit is tested as the `authenticated` role (`tests/integration/sql/document-edit-authz.test.sql`). No unit or integration test covers `renderProductionRecordPdf` or the `productionRecord` arm of `renderDocumentWithEdit`. Only the browser check covers them.
- **Each revert has a test that catches it.** Removing `copyDocumentEdit` fails "a correction starts from the edit…". Removing the `notes` copy fails the same test. Widening `isLocked` fails the lock test.
- **Tenant scope (checked).** The preview arm reads through `getDatabaseClient()` (no RLS). Every read is scoped by `companyId`: the row lookup (`production.service.ts:32253-32258`), `getProductionRecordJob`, `getProductionRecordVersions` and `getProductionRecordSnapshot`. The route first runs `requireDocumentEditRecord`. That needs Edit on Jobs and reads the row through the user's RLS client. I found no leak.
- **Not run:** the `erp` typecheck and `generate:mcp` (the task forbids them), and e2e.

## Suggested improvements

- **Cleared notes print a lone "Notes" heading.** `NotesBlock` returns nothing only for a falsy value (`packages/documents/src/pdf/blocks/productionRecord/NotesBlock.tsx:26`). A save with `notes: null` stores `{}` (`settings.service.ts:10437`). `{}` is truthy, so the heading prints over empty content. Use `hasContent` (`packages/documents/src/pdf/blocks/resolveTerms.ts:10`), as `purchasingRfq/NotesBlock.tsx` does.
- **A new record column prints with no header.** `ProductionRecordPrintColumn.key` is a plain `string` (`blocks/productionRecord/types.ts:40`). `makeText` returns "" for an unknown key. So a column added to `productionRecordSections` without a catalog text prints with an empty header, and no check fails. Type `key` as the catalog key union, or add a test that every section's column keys exist in its block's texts.
- **Dead branch.** `text()` formats `"days"` with English words (`production.pdf.tsx:521`). No table column uses the `days` format. The identification now prints the duration through the `day` and `days` texts. Delete the branch.

## Docs freshness

- `packages/documents/docs/document-template-customizer.md:55` says a new block type needs "the key in every document's `registry.tsx`". This change adds the 7 keys only to the tracking label registry, which is the only `Record`. Every other registry is `Partial`, and none lists another document's blocks. Fix the guide line to say this.
- Spec Goal 2 (`.ai/specs/2026-12-04-production-record-document-edit.md:31`) contradicts acceptance criterion 7 (`:161`) and the product doc (`production-record.mdx:79`). Settle it with Blocker 1.
- `productionRecordHeader` is exported (`packages/database/src/production-record.ts:26`), but nothing imports it. Delete it, or reuse it as the code-judo item says.
- The other guide updates match the code: `apps/erp/app/modules/production/AGENTS.md`, `packages/documents/AGENTS.md`, `document-template-customizer.md` and both `.mdx` pages.

## TLDR

### Blockers

1. **A signed production record can change after Confirm.**
   - A Confirmed version prints with the company's current template (`packages/lib/src/document-edit.server.ts:89`). If an admin hides the Scrap section or renames a column in Settings → Document Templates, every confirmed record changes.
   - An auditor who downloads the record again gets a different PDF from the one that was signed. The spec promises this cannot happen.
2. **A user can hide the signature boxes and the job details on a record.**
   - The editor hides the switch, but the server never checks it (`packages/documents/src/template/edit.ts:304`). A hand-made save request with `visible: false` is accepted.
   - The record is then confirmed and frozen with no sign-off and no identification.

### Code-judo / simplification

- **The job details on the PDF come from two lists.** The old list (`productionRecordHeader`, `sections.ts:126`) is now unused. A new one is built across `production.pdf.tsx:527` and `IdentificationBlock.tsx:23-56`. Add keys to the old list and delete the new one.
- **The preview loads a record version its own way.** `getProductionRecordPrintSource` (`production.service.ts:32247`) repeats what the record page's loader does. Share one building block, so the preview and the page cannot drift.
- **The PDF buffer code is copied.** `production.pdf.tsx:594-619` repeats `renderPdfToBuffer` (`packages/lib/src/document-data.server.ts:24`).
- **Two lookup maps do one job.** Section → table key → block type needs a cast (`production.pdf.tsx:435`, `:562`). Key the tables by block type.

### Performance

- **Downloads do 3 more small reads.** Each is a 1-row lookup on a unique index. I measured them on demo data only.

### Risks / questions

- **The "Superseded" warning can be wiped out ahead of time.** Its text is editable (`texts/productionRecord.ts:30`). A version edited before Confirm can later print a blank warning when a correction replaces it. The footer still says superseded.
- **An older local database breaks after the migration rename.** It skips the renamed table migration, so the `notes` column is missing and Save fails until a reset.
- **The backup list is out of date until commit.** The pre-commit hook rewrites it. `db:check:backups` already passes.
- **No test races Save against Confirm.** Both lock the row, but nothing proves it on two connections.
- **No automated test covers the PDF render or the preview arm.** Only the browser check covers them.

### Suggested improvements

- **Clearing the notes leaves an empty "Notes" heading on the PDF.** `NotesBlock.tsx:26` treats a stored `{}` as notes. Use `hasContent`.
- **A new record column would print with a blank header and no warning.** The column key is a plain string (`types.ts:40`).
- **Some leftover code is never used.** The `"days"` branch at `production.pdf.tsx:521` has no caller.

### Docs freshness

- **A guide gives a block-type rule the code does not follow.** See `document-template-customizer.md:55`.
- **The spec contradicts itself and the product doc** about Confirmed PDFs (`spec:31` vs `spec:161`, `production-record.mdx:79`).
- **An unused export is left behind.** `productionRecordHeader` (`production-record.ts:26`) has no importer.

## Verdict

**Block.** There are 2 Blockers. Blocker 1 needs a decision written into the spec: freeze the template at Confirm, or drop Goal 2. Blocker 2 is a small server check that fixes this hole for every document type.

---

# Round 2

Target: the updated uncommitted diff. Since Round 1 it adds `productionRecord."printedTemplate"`, the Confirm write that stores it, `getProductionRecordTemplate`, `getPrintedTemplateIn`, `hiddenBlockProblems`, the new tests and the doc updates.

What I ran:

- `vitest run integration/production/production-record-document-edit.test.ts` (in `tests/`): 4 of 4 passed.
- `vitest run src/template/edit.test.ts` (`packages/documents`): 34 of 34 passed.
- `vitest run app/modules/production/production.production-record.test.ts` (`apps/erp`): 11 of 11 passed.
- `pnpm db:check:backups`: "restorable". The live schema has both `notes` and `printedTemplate`.
- Two scratch vitest files outside the repo (`/tmp/tnr2`), deleted afterwards. Their output is in Blocker R2-1.
- I did not run the `erp` typecheck, `generate:mcp` or e2e. The task forbids the first two.

## Round 1 Blocker 1 (template frozen at Confirm): fixed

- `confirmProductionRecordVersion` locks the Job, then the version row (`FOR UPDATE`). Then it reads the template and the edit through the same transaction (`production.service.ts:32508`, `getPrintedTemplateIn` at `packages/lib/src/document-edit.server.ts:121`). It writes `printedTemplate` in the UPDATE that sets Confirmed.
- **Save racing Confirm: safe.** `saveDocumentEditRow` takes the same row lock before it writes (`settings.service.ts:10388-10394`). No code in `packages/api/src/service-fn.server.ts` or `packages/database/src/client*.ts` sets an isolation level, so Postgres runs READ COMMITTED. Each statement then sees every commit that came before it. There are 2 orders:
  1. The save commits first. Confirm gets the lock after that commit, and its `documentEdit` read sees the saved edit.
  2. Confirm locks first. The save waits, then reads `Confirmed` and returns `locked`.
- The unit test checks the order of the SQL: the lock comes before the `documentTemplate` and `documentEdit` reads (`production.production-record.test.ts`).
- **Superseded versions keep the frozen template.** The update to Superseded sets only `status`, `updatedBy` and `updatedAt`. `check_production_record_lock` allows Confirmed → Superseded only when every other column stays the same (`20261204060100_production-record-rls.sql`, `p_new - 'status' - 'updatedBy' - 'updatedAt' IS NOT DISTINCT FROM …`). So `printedTemplate` cannot change, and the version keeps printing it. No test covers a Superseded version directly. The code and the trigger prove it.
- **What still follows the company.** The template keeps only the ids of its header and footer sections. `resolveSections` reads their current content at print time, and `getCompany` reads the current logo. The product doc now says so ("The letterhead sections of the template still print as they are today", `production-record.mdx:79`). I accept that.

## Round 1 Blocker 2 (hidden required blocks): partly fixed

- A per-version edit is now refused: `hiddenBlockProblems` (`packages/documents/src/template/edit.ts:318`). Scratch run: `validateDocumentEdit` gives `["notHideable", "notHideable"]` for a hidden identification and sign-off.
- The company template path is still open. That is Blocker R2-1.

## Blockers

### R2-1. The company template can still hide the sign-off and the identification, and Confirm now makes that permanent

- `saveDocumentTemplate` (`apps/erp/app/modules/settings/settings.server.ts:2231`) is published with `@mcp`. It checks only `validateTemplateText` (`:2249`), which never looks at block visibility.
- Scratch run on the `productionRecord` template:

  ```text
  recordSignOff visible:false   → validateTemplateText problems: []  → resolveTemplate keeps it hidden
  recordSignOff and recordIdentification left out of blocks
                                → problems: []  → resolveTemplate appends both with visible: false
  ```

- The second case comes from `resolveTemplate` (`packages/documents/src/template/defaults.ts:742`, line 48 of the function). It appends a missing built-in block hidden unless `BLOCK_META[type].showWhenAppended` is set. The two record blocks do not set it.
- Effect: anyone with Edit on Document Templates can do this through the MCP tool, or with a crafted save. The live record and every Reviewed version then print with no sign-off boxes and no identification. Before the fix, the next template save could undo it. Now Confirm copies the hidden blocks into `printedTemplate`, and `check_production_record_lock` forbids any change afterwards. The signed PDF stays that way.
- The fixer kept the check out of `validateTemplateText`, because it could refuse stored templates of other document types. That is a fair reason. But this document type is new and has no stored templates, so a fix scoped to it costs nothing.
- Fix: make the 2 blocks impossible to hide, whatever the stored template says.
  1. Set `showWhenAppended: true` on `recordIdentification` and `recordSignOff` in `BLOCK_META` (`defaults.ts:207-211`, `:252-257`).
  2. In `saveDocumentTemplate`, refuse `visible: false` on a non-hideable block. Scope it to `productionRecord`, or to every type whose stored templates already pass. Reuse `hiddenBlockProblems`: pass it the default template, and the submitted blocks as the change.
  3. Add a case to `edit.test.ts`, or to a template-save test, that submits each of the two shapes above and expects a refusal.
  - A simpler option that also works: force `visible: true` on non-hideable blocks once, in `getPrintedTemplateIn` before the freeze and in `ProductionRecordPDF` before render. Then no stored data can hide them.

## Code-judo / simplification

- **Two readers build "the template one document prints".** `getPrintedTemplateIn` (`document-edit.server.ts:121`) rebuilds `getCompanyTemplate` plus `getDocumentEdit` in Kysely. It shares only `parseStoredEdit`. Pull out one pure core, `printedTemplateOf(type, storedTemplateRow, storedEditRow)`, and have both readers call it. Then the template a Confirm freezes and the template a download prints cannot drift.
- Still open from Round 1: the dead `productionRecordHeader` and the second identification list, the hand-written stream-to-Buffer code (`production.pdf.tsx`, `renderPdfToBuffer` exists), and the two section maps.

## Risks / questions

- **Confirm freezes an edit the confirmer may not have seen.** The edit is not in the hash the confirmer approves (spec: "Confirm does not hash the edit"). Another user with Edit on Jobs can hide Scrap seconds before Confirm, and that layout is then permanent. This was a small risk while edits stayed changeable. The freeze makes it lasting. Question: should Confirm also compare a hash of the printed template?
- **The read-only editor shows other words than the PDF.** On a Confirmed version the editor loads the current company template plus the edit (`settings.server.ts:2079`). The preview prints the frozen template. After a later template change, the text panel and the preview disagree. Nothing can be saved, so this only confuses the reader.
- **Demo Confirmed versions have no frozen template.** The dataset inserts a Confirmed v1 without `printedTemplate` (`packages/database/src/datasets/tiers/06-production.ts:969`). It prints the current company template, unlike a real confirmed record. The docs describe this fallback, but the demo shows the behavior a customer will not get.
- **The stored template is cast, not parsed.** `getProductionRecordTemplate` passes `printedTemplate as unknown as DocumentTemplate` to `resolveTemplate` (`production.service.ts:32319`). A company template row goes through `toDocumentTemplate` first. I did not check what `resolveTemplate` does with a malformed value.
- **The unit test replays a scripted queue.** The new Confirm assertions add 2 more fixed responses to the existing `database([...])` fake (`production.production-record.test.ts`). `.claude/rules/testing.md` forbids such fakes. The file already used the pattern before this change. The real proof is the integration test.
- Still open from Round 1: the blankable superseded notice, the renamed-migration upgrade gap, and the lone "Notes" heading for `{}` (`NotesBlock.tsx:26` still checks `!notes`).

## Suggested improvements

- `getProductionRecordTemplate` is a building block in `production.service.ts`, but it throws on a failed read, with no context (`production.service.ts:32312`). `conventions-services.md` asks a building block to return `{ data, error }`, and `coding-conventions.md` asks for a log with context. Return the error and let `renderProductionRecordPdf` log and throw.

## Docs freshness

- `production-record.mdx:79` and `:111`, `document-template-customizer.md:48` and `apps/erp/app/modules/production/AGENTS.md:41` describe `printedTemplate` correctly.
- After R2-1 is fixed, add to `production-record.mdx:87` that the company template cannot hide these blocks either.

## TLDR (Round 2)

### Blockers

1. **A template admin can still remove the signature boxes, and every record confirmed afterwards keeps that forever.**
   - The Document Templates save (also an MCP tool) never checks block visibility (`settings.server.ts:2231`, `:2249`). Leaving the blocks out works too, because the template loader adds them back hidden (`defaults.ts:742`).
   - Confirm now freezes that layout into the version (`production.service.ts:32508`), and the record lock forbids fixing it. The signed PDF has no sign-off and no job details.

### Code-judo / simplification

- **Two copies of "which template a document prints".** `getPrintedTemplateIn` (`document-edit.server.ts:121`) repeats the Supabase readers in Kysely. Share one pure core, so a frozen PDF and a download cannot differ.

### Risks / questions

- **A colleague can change the layout just before Confirm, and it stays.** The edit is not in the hash the confirmer approves.
- **The read-only editor on a confirmed record shows the current words, but the PDF shows the frozen ones** (`settings.server.ts:2079`).
- **Demo confirmed records still follow the live template** (`06-production.ts:969`). Real ones do not.
- **The frozen template is read without a parse** (`production.service.ts:32319`).
- **The new unit-test lines extend a scripted fake that the testing rule forbids.**
- **Earlier items are still open:** the blankable "Superseded" warning, the migration-rename upgrade gap, and the lone "Notes" heading.

### Suggested improvements

- **A failed read of the record's template throws with no log context** (`production.service.ts:32312`).

### Docs freshness

- **The doc should say that the company template cannot hide the sign-off either**, once R2-1 is fixed (`production-record.mdx:87`).

## Verdict (Round 2)

**Block.** 1 Blocker remains (R2-1). Round 1 Blocker 1 is fixed: Confirm stores the template under the row lock, a racing save cannot slip in, and Superseded versions keep the stored template. Round 1 Blocker 2 is fixed for a per-version edit only. The company template path is still open, and the freeze now makes that hole permanent.

## Round 2 fix

- **R2-1: fixed.** `resolveTemplate` (`packages/documents/src/template/defaults.ts`) now prints every block that `BLOCK_META` marks not hideable. This holds when a stored company template hides the block and when it leaves the block out. Every path reads templates through `resolveTemplate`: the PDF, the editor, the edit preview and the Confirm freeze. So none of them can drop the identification or the sign-off.
- Test: `template.test.ts`, "prints a block the editor cannot hide, even when a stored template hides or drops it". The documents tests pass (347 of 347). The `@carbon/documents` typecheck passes.
