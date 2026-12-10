# Production Record: Edit document

Status: **Implemented** (on main; approved in autonomous mode)
Date: 2026-12-04
Parent spec: `.ai/specs/implemented/2026-11-26-production-record.md`
Research: `.context/research-document-edit.md` (local, codebase survey), plus `.ai/specs/implemented/2026-11-04-per-document-edits.md` (the engine this builds on).

## TL;DR

- A job's Production Record gets **Edit document**, like invoices and orders: change the wording, hide columns or whole sections, add sections, then Save or Download.
- **Changed 2026-12-04: always editable, one edit per job.** The job owns one edit. The live record and every version print with it. Nothing locks it. See "Changed 2026-12-04" below.
- Values never change: quantities, lots, dates, people and ids print exactly as recorded.
- To support this, the record PDF becomes a **template document**. It also appears in Settings → Document Templates with company-wide wording.
- The two "title" and "subtitle" fields in Settings → Production go away. The template's title replaces them.
- The page, CSV and JSON do not change.

## Changed 2026-12-04: always editable, one edit per job

The user reversed the per-version rule: "edit pdf will always be visible and always be editable." This section replaces every reversed decision below. A struck-through line marks each one.

| Topic | Before | Now |
|---|---|---|
| Owner of the edit | One saved version (`documentId` = `productionRecord.id`) | The job (`documentId` = `job.id`) |
| Lock | Editable only while Reviewed | Never locked (`isLocked: () => false`) |
| Menu item | Saved versions only | The live record and every version |
| Printing | Confirmed and Superseded print `productionRecord."printedTemplate"` | Every version and the live record print the company template with the job's edit (`getPrintedTemplate`) |
| Confirm | Stores `printedTemplate` | Writes no template; the column is gone |
| Correction | Copies the edit and the notes | Copies nothing; the job has one edit |
| Notes | `productionRecord."notes"` and a built-in `notes` block | Gone; a user adds a Rich Text section |
| Editor title | "Editing J000021 v2 only" (`label` on `DocumentEditRecord`) | "Editing J000021 only" (`readableId` `jobId`; `label` removed) |
| Job delete | Not needed | Trigger `delete_production_record_document_edit` on `job` deletes the edit |

- `DOCUMENT_EDIT_RECORDS.productionRecord`: `table: "job"`, `readableId: "jobId"`, `isLocked: () => false`, `notesColumn: null`. The permission stays `production.jobs: Edit`.
- The editor preview renders the live record of the job (`getLiveProductionRecordPrintSource`).
- `resolveTemplate` keeps the non-hideable rule. `validateDocumentEdit` keeps its checks.
- Migration `20261204060000_production-record.sql` has no `notes` and no `printedTemplate` column. Migration `20261204063604_production-record-document-edit.sql` adds the delete trigger.

## Reading of the request

- **What:** an "Edit document" option before downloading the record PDF, with Save, matching the other documents.
- **Why:** a user needs to adjust how the printed record reads (wording, which columns and sections show) before it is signed.
- **Where:** the record page's Download menu; the shared document editor; the PDF renderer.
- **Who:** people with Edit on Jobs, the same people who can Review.

## Problem

The record PDF is hand-built (`packages/documents/src/pdf/ProductionRecordPDF.tsx`). Its words are fixed in code, and nothing lets a user change how one record prints. Every other printed document uses the template engine, which gives Edit document for free once the document is a template type.

## Goals

1. Edit document on the job's record, live and every version: wording, hidden columns, hidden sections and added sections, with Save and Download.
2. ~~The edit is frozen once the version is Confirmed.~~ Reversed 2026-12-04: the edit is always editable. The values of a version never change.
3. A company template for the record in Settings → Document Templates.
4. The values on the PDF always match the record.

## Non-goals

| Not in this change | Why |
|---|---|
| Editing values (a quantity, a lot, a person) | The record is evidence. The PDF must match the record. Every record value is a locked merge field. |
| "Preview with a real record" in the template editor | The template editor shows the sample. The record page already previews real data. |
| Changing the page, the CSV or the JSON | Only the PDF prints from the template. |
| Reordering or adding blocks per version | A job has one edit, which can add and reorder sections (`2026-12-04-edit-document-add-reorder.md`); a version has none of its own. |

## Design

### Template type `productionRecord`

The PDF becomes a block-driven document, like the job traveler. Registration points (research §1A): `documentTemplateTypeSchema`, `DEFAULT_TEMPLATES`, `DOCUMENT_CATALOG` (group with the job traveler, fixed palette), `TEXT_CATALOG` (`texts/productionRecord.ts`), `MERGE_FIELDS`, `DOCUMENT_PDFS` with a sample that prints every text, a block registry, and `MERGE_FIELD_NAMES`.

New block types, one per part of the record. Each is used only by this document; every other registry maps it to `() => null`:

| Block type | Prints | Hideable | Texts (catalog keys) |
|---|---|---|---|
| `recordIdentification` | The identification rows (company, job, item, quantity, location, dates, duration, custom fields), the superseded notice, the correction reason | No | One label per row; "Correction reason"; the superseded sentence |
| `recordMaterials` | The Materials table | Yes | Heading; one column text per column; "Nothing recorded." |
| `recordSteps` | The Steps table | Yes | Same pattern |
| `recordScrap` | The Scrap table | Yes | Same pattern |
| `recordOutput` | The Output table | Yes | Same pattern |
| `recordPurchases` | The Material Purchases table | Yes | Same pattern |
| `recordSignOff` | The two signature boxes | No (the request needs two signature blocks) | "Reviewed by", "Confirmed by", the name/date/signature captions |

- Columns are `column` kind texts, so each can be renamed or hidden. The first column of each table is its main column and cannot be hidden. The auto layout respects hidden columns (traveler precedent `columnWidths(…, t.shows, …)`).
- Section numbers ("1. Materials") count visible sections only, in code.
- Document-level texts: `title` ("Production Record"), `subtitle` (empty by default), `page`, `of`. The footer keeps the job id, version, lock date and "Page X of Y" on every page (parent spec requirement). It is built in code from locked values.
- Header and footer use the company's template sections (`documentChrome`), like every other templated document.
- Merge fields: every record value is `locked` (`mergeFields.ts` helper), so the editor offers no value pencil and `validateDocumentEdit` refuses value edits. Rows therefore need no ids.

### Edit type `productionRecord`

- `DOCUMENT_EDIT_TYPES` gains `productionRecord`. `DOCUMENT_EDIT_RECORDS.productionRecord` (changed 2026-12-04):
  - `table: "job"`, keyed by the job's row id.
  - `isLocked: () => false`.
  - `notesColumn: null`.
  - The label is the job's `jobId`. ~~An optional `label` on `DocumentEditRecord`~~ is gone.
- Permission is derived: `production.jobs: Edit` (the production page owns `productionRecord`).
- `renderDocumentWithEdit` gains a `productionRecord` arm. It calls the same `renderProductionRecordPdf` the file route uses.
- Read rule: `documentEdit` rows of type `productionRecord` are readable with any page of `production`.

### Data

- `productionRecord` (this branch's own migration, not yet on main): drop `companySettings.productionRecordTitle` / `productionRecordSubtitle` from the same migration. Neither column has shipped, so no data needs copying. ~~`"notes"` and `"printedTemplate"`~~ are gone (changed 2026-12-04).
- New migration: widen the `documentEdit_documentType_check` CHECK with `productionRecord`. It also adds the trigger `delete_production_record_document_edit` on `job`, which passes `'productionRecord'` to `delete_document_edit`. The trigger has its own name because `delete_document_edit` on `job` already passes `'jobTraveler'`.

### Lifecycle

Changed 2026-12-04:

```text
Save edit                 locks the job row; never refused for its status
Review / Review again     no effect on the edit
Confirm                   no effect on the edit; stores no template
Review (correction)       no copy; the job keeps its one edit
Download PDF (page)       live and every version: company template + the job's edit
```

### UI

- `ProductionRecordView`: in the Download menu, after PDF, an "Edit document" item on the live record and on every version (`useDocumentEditModal("productionRecord", jobId)`), for a user with Edit on Jobs. The modal renders outside the menu.
- Settings → Production loses the title and subtitle fields. Settings → Document Templates lists "Production Record".

## Design Decisions

| Decision | Choice | Why |
|---|---|---|
| What an edit may change | Wording, hidden columns/sections, added sections | User's answer. Values are evidence. |
| Who owns an edit | The job (changed 2026-12-04; was one saved version) | User's answer: always visible, always editable. |
| Saved or download-only | Save and Download | User's answer, matching invoices. |
| Title/subtitle settings | Replaced by template texts | User's answer. |
| Section shape | One block type per section | User's answer. Each section hides and rewords on its own. |
| Notes storage | None (changed 2026-12-04); a Rich Text section | The job edit has no notes column. |
| Label | The job's `jobId` (changed 2026-12-04) | The edit belongs to the job. |
| Value edits | None; every record merge field is locked | Follows the first decision; rows have no ids. |

## Autonomous Decisions

High-stakes first.

- [x] **Schema: the dropped settings columns go in the branch's own `productionRecord` migration, not a new one.** **Autonomous:** edit `20261204060000_production-record.sql`, because neither the table nor the columns are on main (`git log origin/main` shows no commit for that file). No add-then-drop churn reaches main. Local databases get rebuilt (the user allowed it). Rung 2 (codebase). Changed 2026-12-04: the migration adds no `notes` column.
- [x] **Title/subtitle values are not copied into templates.** **Autonomous:** this narrows the user's "a migration copies each company's current values": the columns never shipped, so no company has values to copy. Rung 1 + 2.
- [x] **New block types (7).** **Autonomous:** add them, since the user chose one block per section. The repo asks before adding block types, and that answer was the approval. Rung 1.
- [x] **Public contract:** `DocumentEditType` gains `productionRecord`; the `documentEdit` CHECK widens; `getProductionRecord`'s output does not change. **Autonomous:** additive only. Rung 2.
- [x] **RLS:** `documentEdit` of type `productionRecord` is read with `anyPageOf("production")`. **Autonomous:** this matches who can read the record. Rung 2.
- [x] ~~Correction copies the previous version's edit and notes. **Autonomous:** the user's answer said "starts from the previous version's edit"; notes follow the same rule. Rung 1.~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] ~~Re-review keeps the edit and notes. **Autonomous:** same row, and the wording is not data. Rung 5.~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] ~~Confirm does not hash the edit. **Autonomous:** the edit changes no value, and the row lock freezes it from Confirm on. Rung 5.~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] The sign-off and identification blocks cannot be hidden. **Autonomous:** the request requires both signature blocks and the identification. Rung 1.
- [x] No "Preview with a real record" arm. **Autonomous:** YAGNI; the sample covers the template editor. Rung 5.
- [x] Section numbers count visible sections only. **Autonomous:** a hidden section must not leave a gap. Rung 5.
- [x] The footer stays code-built from locked values. **Autonomous:** the request requires id, version, lock date and page X of Y on every page. Rung 1.
- [x] **Autonomous (plan): record values print from code, not from catalog texts.** Table cells, identification values, and the sign-off names and dates print from the PDF code. Only labels, headings, column names, "Nothing recorded.", the correction reason label and the superseded notice are catalog texts. A locked merge field refuses a value edit, but it does not refuse a reworded text, so a cell text such as `{material.quantity}` could drop a recorded value. The document therefore has no `LINE_MERGE_FIELDS` entry and no `values.row` call. The value test in `preview-documents.test.ts` skips a document that has no editable value. Rung 2 (codebase).
- [x] **Autonomous (plan): no `subtitle` catalog text.** `texts.test.ts` refuses an empty default ("has unique keys and a non-empty default in every block"). A company that needs a line under the title adds a Rich Text block under the Header block. Rung 2.
- [x] **Autonomous (plan): the template reuses the built-in `header` block** for the letterhead and the title, as the job traveler does. The seven new block types stay as the spec lists them. Rung 2.
- [x] **Autonomous (plan): only the tracking label registry maps the new block types to `() => null`.** The other registries are `Partial` and list no block type of another document (the job traveler registry has no `issueDetails`). Rung 2.
- [x] ~~**Autonomous (plan): the Edit document preview loads a version by its row id** through a new building block, `getProductionRecordPrintSource`. The renderer reads `productionRecord.notes` itself, so the output of `getProductionRecord` does not change. Rung 2.~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] **Autonomous (plan): the local database resets right after the migration edits.** `generate:types` reads the live schema, and an edited migration that already ran does not run again. Rung 2.
- [x] **Autonomous (execute): Task 3 booted the services without the apps.** `crbn reset` wiped the stack, but its `up` needs a terminal for the portless proxy (sudo). `crbn up --no-apps --no-portless` applied the migrations instead. The user starts the apps again with `crbn up`. Rung 2.
- [x] **Autonomous (execute): Task 4 ran `authz check` as `supabase_admin`.** As `postgres` it fails with "permission denied for schema util". `crbn migrate` runs authz as `supabase_admin` too. Rung 2.
- [x] **Autonomous (execute): Task 13 calls `useDocumentEditModal` after the `data` destructure.** The plan placed it after `confirmModal`, but `selected` is declared on the next line. A call there throws a ReferenceError. Rung 2 (codebase).
- [x] **Autonomous (execute): the Production Record has no `job.quantity` merge field.** `validate.test.ts` makes a field named `*quantity` a figure. It also requires a default text to print every figure. Record values print from code, so no text prints the quantity. The identification row still prints it. Rung 2 (codebase).
- [x] ~~**Autonomous (execute): the Notes block prints its own heading, styled like a table title.** With the `Note` title, the heading stayed alone at the foot of page 1 in the sample. The heading now has `minPresenceAhead`, so it moves to the next page with its first line. Rung 5.~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] **Autonomous (execute): the Header block has no `mb-6` wrapper.** Today's PDF prints the identification right under the header. The wrapper would add a gap. Rung 1 (keep today's look).
- [x] **Autonomous (execute): Task 7 expects 4 layout tests, not 8.** The moved `ProductionRecordPDF.test.ts` has 4 tests at `HEAD`. Rung 2.
- [x] **Autonomous (execute): Task 14 runs its test files by paths that start at `integration/`.** Vitest runs from `tests/`. The plan's `tests/…` paths matched no file, and the run passed with 0 tests. Rung 2.
- [x] **Autonomous (execute): Task 14 marked the new test file intent-to-add for `license-headers`.** The script reads `git ls-files --cached` only. `git reset` put the file back to untracked. Rung 2.
- [x] **Autonomous (execute): Task 15 translated the 4 new merge field names directly and merged only the new entries.** 48 short strings did not need a Haiku fan-out; each reuses the locale's existing words. Only the 4 new msgids and the 4 that Task 12 removed change in the `erp.po` files, with no reference churn. Rung 2.
- [x] **Autonomous (execute): the docs point a line under the title to a Rich Text block under the Header block.** The template has no subtitle text, and the Production Record registry renders the shared Rich Text block. Rung 2 (codebase).

- [x] ~~**Autonomous (review fix): Confirm freezes the printed template.** The review found that a company template change rewrote every Confirmed PDF, against Goal 2. `confirmProductionRecordVersion` now stores the resolved template (company template plus the saved edit) in `productionRecord."printedTemplate"`, in the same UPDATE that sets Confirmed. A version with a stored template prints with it and ignores the current template and edit. Goal 2 stays; acceptance criterion 7 now names Reviewed versions only. Rung 1 (spec Goal 2).~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] ~~**Autonomous (review fix): the letterhead content stays live.** The stored template keeps the header and footer section ids. The section content is the company's letterhead, read at print time, as before this change. Rung 5.~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] ~~**Autonomous (review fix): the seeded Confirmed version has no stored template.** The seed lives in `@carbon/database`, and `@carbon/documents` depends on `@carbon/database`, so the seed cannot build a template. A version without one prints the company template with its edit. Rung 2 (codebase).~~ Reversed 2026-12-04: one edit per job, never locked, no stored template, no notes.
- [x] **Autonomous (review fix): the server refuses hiding a block that must print.** `validateDocumentEdit` gives a `notHideable` problem for `visible: false` on a block whose `BLOCK_META` says it is not hideable, for every document type. A save refuses it; `editToPrint` refuses it on Download, as it does every other text problem. Rung 1 (spec: the sign-off and identification cannot be hidden).

- [x] A block that cannot be hidden always prints, even if a company template hides it. **Autonomous (review fix):** `resolveTemplate` makes a non-hideable block visible. No template can print a record without its identification or sign-off. Rung 1: the request requires both signature blocks.

## Acceptance criteria

Changed 2026-12-04.

1. On the live record and on every version, Download → Edit document opens the editor titled "Editing J000021 only". Renaming the Materials heading, hiding the Scrap section and the Unit column, then Save: the PDF of the live record and of every version shows all three changes.
2. Download in the editor without saving prints the draft.
3. The edit saves on a Completed job, on a Closed job, and after Confirm.
4. A correction makes version N+1. Its PDF prints the same job edit.
5. A value edit sent to the save route is refused, and every value prints as recorded.
6. Settings → Document Templates lists Production Record. Renaming a column there changes the live record and every version without the job's own edit of that text.
7. Settings → Production has no title or subtitle fields. The PDF title comes from the template.
8. A job delete deletes its Production Record edit.
9. `generate:mcp`, the `erp` and `@carbon/documents` typechecks, the document snapshot tests and the document-edit integration tests pass.

## Open Questions (resolved)

- [x] What may an edit change? — **Answer:** wording, hidden columns and sections. No values. Notes are a Rich Text section (changed 2026-12-04).
- [x] Which record owns an edit? — **Answer (changed 2026-12-04):** the job. Always visible, always editable. ~~One saved version, frozen at Confirm, copied forward on a correction.~~
- [x] Save, or download only? — **Answer:** Save and Download.
- [x] Title/subtitle settings? — **Answer:** move into the template.
- [x] One block or one per section? — **Answer:** one block type per section.
- [x] The remaining questions — **Autonomous:** see Autonomous Decisions.

## Changelog

- 2026-12-04: written; the user switched to autonomous mode after the five answers above.
- 2026-12-04: review fixes. Confirm stores the printed template; the server refuses hiding a block that must print.
- 2026-12-04: the user reversed the per-version rule. One edit per job, always editable; no stored template, no notes column, no correction copy.
