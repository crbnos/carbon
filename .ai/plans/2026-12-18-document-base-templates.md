# Every document prints from a base template — implementation plan

**Spec:** none. The scope comes from ENG-480 and the review of the template editor (2026-12-18).
**Research:** none.
**Closest sibling:** the quote document (priced lines and a total) for the service estimate. The stock transfer document for the internal documents.
**Branch:** `feat/document-base-templates`. Each phase is one PR. Start each later phase from `origin/main` after the earlier PR merges.

## Goal

1. Every printed page document prints from a base template, through the template engine.
2. A company edits each one in Settings → Templates, like the sales order.
3. Adding a document type is one definition, not edits in 10 files.
4. The template editor follows the repo rules and the React rules.

## Decisions

1. **D1.** A base template reproduces today's layout and words. Nothing a company prints changes until the company edits its template.
2. **D2.** The service estimate gets per-record edits, like the quote.
3. **D3.** The contract financing request, the batch list and the project reader get a company template only. They get no per-record edits.
4. **D4.** The labels (kanban, storage unit, product) keep their own path. They are the only exception to the new check.
5. **D5.** The shipped behavior stays. This includes per-record layout edits, `partNumberDisplay` on an edit, and the production record and rental agreement edit types. The specs and the guide change to state it.
6. **D6.** The template preview on a picked record also checks the record's module (Task 9). This changes a permission check. The user must approve it before Task 9 starts.
7. **D7.** Reset controls for a changed text are a new feature. They are out of scope.

## Progress

Phase 1 — the template editor (PR 1)

- [x] Task 1: One definition per document type in `@carbon/documents`
- [x] Task 2: One record definition per edit type in the ERP
- [x] Task 3: Remove every "Kind" name
- [x] Task 4: Validate the template routes' input and check every read
- [x] Task 5: Keep loader data out of the editor store
- [x] Task 6: One block row, and block facts in `BLOCK_META`
- [x] Task 7: Translate every editor string
- [x] Task 8: Store only changed texts, check the lock first, insert variables at the cursor
- [x] Task 9: Check the record's module on a picked-record preview (needs D6)
- [x] Task 10: Delete dead code and duplicate defaults
- [x] Task 11: Make the specs and the guide match the code
- [ ] Task 12: Verify phase 1

Phase 2 — the service estimate, ENG-480 (PR 2)

- [ ] Task 13: Add the check that every page document resolves a template
- [ ] Task 14: Let a service job carry a document edit
- [ ] Task 15: Make the service estimate a template document
- [ ] Task 16: Print the service estimate through its template
- [ ] Task 17: Edit one service job's estimate
- [ ] Task 18: Verify phase 2

Phase 3 — the other hand-built documents (PR 3)

- [ ] Task 19: Make the contract financing request a template document
- [ ] Task 20: Make the batch list a template document
- [ ] Task 21: Make the project reader a template document
- [ ] Task 22: Verify phase 3

## Deviations

- Task 1: a definition has no `type` field; its key is the type. The block layouts and merge-field arrays moved into `documents.ts`, because `schema.ts` builds its enum from it and must not import it in a cycle.
- Task 2: `DOCUMENT_EDIT_RECORDS` stays the client-safe facts (a client component imports it). The server half is `DOCUMENT_EDIT_PRINTERS` in `document-edit.pdf.tsx`. The label checks read `printsOnLabelStock`; the PO toggle reads `printsSupplierPartIds`.
- Task 4: the loader reads the stored template through `toDocumentTemplate`, as the guide requires. A preview POST without `blocks` or `theme` answers 422.
- Task 5, step 3: a version counter would mark a draft dirty after a change undone by hand. `selectIsDirty` compares field by field instead, and caches each object's JSON, so an unchanged field costs a reference check.
- Task 5, step 4: the values read moved from an effect to `useLoaderQuery` against the existing values route. The route did not move to `api+`.
- Task 5, step 5: the preview posts a draft and gets a PDF back, which neither a fetcher nor `useLoaderQuery` can read. The effect became the named hook `useDraftPdf` with one `status`.
- Task 6: `BLOCK_META` gains `category` and `hasOptions`. Switches that pick a component, or narrow the block union to read one type's fields, stay. The compound `BlockRow` also has `Icon`, `Toggle`, `Remove` and `Required` parts, which every old row repeated. The warning banner uses `Alert variant="warning"`; the preview selection uses the `ring` token, because dark `primary` is white on the white page.
- Task 8: `TextConfig`'s insert works on a contentEditable range, so the four plain inputs get `VariableInput` with the same handle. It adds no space before a variable, so barcode values such as `SN-{serial}` stay as typed.
- Task 7: `documentNames.ts` also holds `SECTION_PLACEMENT_NAMES`, because the section form shows the placement names. Raw literals stay where they are data, not text: block type keys, font family names, and the placeholder variables. `getDocumentLabel` has no callers now; Task 10 deletes it. "Issue Details" names the quality issue block, so each locale uses its glossary word for a nonconformance, not the stock-issue word.
- Task 10: `returnOrderBlocks` and `rfqBlocks` no longer exist after Task 1, so nothing merged. `getDocumentLabel` is deleted here too (Task 7 left it unused). The stacked TSDoc at `defaults.ts:585` was already gone.
- Task 12 (self-review): `useLoaderQuery` takes `retry: false`, so the printed values read tries once as the old fetch did; each try renders a PDF. `isBuiltIn` became `isBuiltInBlock(type)`, computed from `category`. The 404 test calls the values route, because the integration config cannot import the editor route's `.tsx` macros. Two small UI changes stay: the delete button is disabled while a delete runs (conformance requires it), and the Custom or Shared badge now shows on static rows too.

## Dependencies

- Tasks 2–11 need Task 1.
- Tasks 3, 4, 6, 7, 8 and 10 are independent of each other. Tasks 5 and 6 both change `context.tsx`: run them one after the other.
- Task 12 needs Tasks 1–11.
- Phase 2 needs PR 1 merged. Task 15 needs Task 14 (types). Task 16 needs Task 15. Task 17 needs Task 16.
- Phase 3 needs PR 2 merged. Tasks 19–21 are independent of each other.

## Rules for every task

- Read `packages/documents/AGENTS.md` and `packages/documents/docs/document-template-customizer.md` first.
- Preserve behavior unless the task says otherwise.
- Never run `tsc`, `tsrs` or the `erp` typecheck in a subagent. The main agent runs the `erp` typecheck once per phase.
- Write each new file's SPDX header with `pnpm --filter @carbon/checks license-headers`. Run `git add` on the file first.
- A new UI string needs its `.po` entries. Use the `translate` skill.

---

## Task 1: One definition per document type in `@carbon/documents`

**Depends on:** none
**Files:**

- Create: `packages/documents/src/template/documents.ts`
- Modify: `packages/documents/src/template/schema.ts` — derive `DOCUMENT_TEMPLATE_TYPES` from the definitions.
- Modify: `packages/documents/src/template/defaults.ts` — derive `DEFAULT_TEMPLATES` and `DOCUMENT_CATALOG` from the definitions.
- Modify: `packages/documents/src/template/mergeFields.ts` — derive the per-type merge field maps from the definitions.
- Modify: `packages/documents/src/template/texts/index.ts` — derive the per-type text catalogs from the definitions.
- Modify: `packages/documents/src/template/edit.ts` — derive `DOCUMENT_EDIT_TYPES` and `documentEditTemplateType` from the definitions.
- Copy from (precedent): `MERGE_FIELD_NAMES` in `apps/erp/app/components/DocumentTemplateEditor/mergeFieldNames.ts` for one typed map keyed by document type.

**Steps:**

1. In `documents.ts`, define `DocumentDefinition`. It holds `type`, `label`, `group`, `blocks` (the default block list), `texts` (the catalog), `mergeFields`, `lineMergeFields`, `extensions` and `editTypes`.
2. Export `DOCUMENT_DEFINITIONS` as `satisfies Record<DocumentTemplateType, DocumentDefinition>`. Fill it from the values that `defaults.ts`, `mergeFields.ts`, `texts/index.ts` and `edit.ts` hold today. Move each value. Do not copy it.
3. Make `DOCUMENT_TEMPLATE_TYPES` the keys of `DOCUMENT_DEFINITIONS`.
4. Make `DEFAULT_TEMPLATES` one `map` over the definitions. The 13 near-identical template literals at `defaults.ts:285` go.
5. Make `DOCUMENT_CATALOG` one `map` over the definitions. Type `type` as `DocumentTemplateType`. Type `group` as a union of the group names.
6. Make `getMergeFields`, `extensionSupport` and `getDocumentLabel` take `DocumentTemplateType`, not `string`. Remove their casts.
7. Make `DOCUMENT_EDIT_TYPES` and `documentEditTemplateType` derive from each definition's `editTypes`. The identity map at `edit.ts:130` goes.
8. Move the per-document keys out of `HEADER_TEXT_KEYS` (`texts/index.ts`) into each definition's `texts`.
9. Keep every exported name. Callers must not change in this task.

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/template src/pdf/preview-documents.test.ts
# Expected: all pass; no snapshot changes.
pnpm exec turbo run typecheck --filter=@carbon/documents
# Expected: 1 successful
```

**Out of scope:** the ERP side (Task 2), block renderers, any printed word.

## Task 2: One record definition per edit type in the ERP

**Depends on:** 1
**Files:**

- Modify: `apps/erp/app/modules/settings/settings.utils.ts` — `DOCUMENT_EDIT_RECORDS` becomes the one record definition per edit type.
- Modify: `apps/erp/app/modules/settings/settings.service.ts` — remove the `switch` statements at about lines 2569 and 2702. Call the record definition.
- Modify: `apps/erp/app/modules/settings/document-edit.pdf.tsx` — remove the `switch` at about line 158 (`buildPreviewProps`, the render case). Call the record definition.

**Steps:**

1. Extend each `DOCUMENT_EDIT_RECORDS` entry with three functions: `previewRows(client, companyId)`, `loadProps(client, companyId, id)` and `render(props)`.
2. Move each `case` body of the three switches into its entry's functions. Move the code. Do not rewrite it.
3. Replace each switch with one lookup in `DOCUMENT_EDIT_RECORDS`.
4. Replace the literal type checks at `index.tsx:272`, `index.tsx:466`, `previewClick.ts:289`, `$type.preview.tsx:107`, `$type.tsx:125` and `BlockConfig.tsx:757` with a field on the document definition or the record definition. Name the field for what it decides.
5. If a `case` body needs a value that only its route has, STOP and report. Do not add a parameter for one type.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/components/DocumentTemplateEditor app/modules/settings
# Expected: all pass
cd tests && pnpm exec vitest list integration/platform/document-edit
# Expected: the list prints; the main agent runs it in Task 12
```

**Out of scope:** adding a document type. Changing what any preview prints.

## Task 3: Remove every "Kind" name

**Depends on:** 1
**Files:**

- Modify: `packages/documents/src/template/texts/types.ts` — `TextKind` → `TextRole`, `kind` → `role`, `HIDEABLE_KINDS` → `HIDEABLE_ROLES`.
- Modify: every file that reads them (`git grep -n "TextKind\|HIDEABLE_KINDS\|\.kind\b" -- packages/documents/src apps/erp/app/components/DocumentTemplateEditor`).
- Modify: `packages/documents/src/template/schema.ts` — `DOCUMENT_FONTS[].kind` → `style` ("Sans" | "Serif" | "Mono").
- Modify: `apps/erp/app/components/DocumentTemplateEditor/BlockConfig.tsx` — split `ChromeConfig` into `HeaderChromeConfig` and `FooterChromeConfig`.

**Steps:**

1. Rename the types, fields and constants above.
2. Split `ChromeConfig({ kind })` into two components. Each one holds only its own branch of today's code.
3. If a stored template's JSON holds a `kind` key, STOP and report. A stored key needs a data migration.

**Verify:**

```bash
git grep -n -i "kind" -- packages/documents/src/template apps/erp/app/components/DocumentTemplateEditor | grep -v "\.test\."
# Expected: no output
cd packages/documents && pnpm exec vitest run src/template
# Expected: all pass
```

**Out of scope:** "kind" names outside these two folders.

## Task 4: Validate the template routes' input and check every read

**Depends on:** 1
**Files:**

- Modify: `apps/erp/app/routes/x+/templates+/$type.tsx`
- Modify: `apps/erp/app/routes/x+/templates+/$type.values.tsx`
- Modify: `apps/erp/app/routes/x+/templates+/$type.preview.tsx`
- Create: `apps/erp/app/routes/x+/templates+/shared.server.ts` — the render-and-drain helper that the preview and values routes share. If `shared.tsx` already holds the server helpers, put it there.
- Copy from (precedent): `requireDocumentEditRecord` in `apps/erp/app/modules/settings/document-edit.pdf.tsx` for a 404 on an unknown type.

**Steps:**

1. Replace `documentTemplateTypeSchema.parse(params.type)` with `safeParse`. Throw a 404 `Response` when it fails.
2. In `$type.preview.tsx`, read the form with `validator(schema).validate(formData)`. Put `blocks`, `theme`, `settings` and `headerConfig` in one zod schema with `z.string().transform` and a JSON parse guard. Remove the bare `JSON.parse` calls.
3. In `$type.tsx`, check the `error` of every read at lines 52–73. On an error, log it with a fixed sentence and throw a 500 `Response`.
4. Remove the `{ field?: T }` casts at `$type.tsx:99-127`. Select the columns the loader needs, typed by the client.
5. Move the shared render-and-drain code of the preview and values routes into the helper.

**Verify:**

```bash
grep -n "\.parse(\|JSON\.parse" "apps/erp/app/routes/x+/templates+/"*.tsx
# Expected: no output
cd apps/erp && pnpm exec vitest run app/components/DocumentTemplateEditor
# Expected: all pass
```

**Out of scope:** the permission checks (Task 9).

## Task 5: Keep loader data out of the editor store

**Depends on:** 1
**Files:**

- Modify: `apps/erp/app/components/DocumentTemplateEditor/context.tsx`
- Modify: `apps/erp/app/components/DocumentTemplateEditor/PreviewPages.tsx`
- Modify: `apps/erp/app/components/DocumentTemplateEditor/TemplatePreview.tsx`
- Modify: `apps/erp/app/components/DocumentTemplateEditor/index.tsx`
- Modify: every file that calls `useDocumentTemplate()` (39 calls in 10 files)
- Copy from (precedent): `.claude/rules/react-patterns.md` (loader data stays in the loader) and `useLoaderQuery` call sites in `apps/erp/app/`.

**Steps:**

1. Stop copying `sections`, `customFields`, `previewEntities` and `formats` into the zustand store (`context.tsx:430-442`). Serve them from the context value. Delete the resync effect at about line 609.
2. Delete `useDocumentTemplate` (`context.tsx:745`). At each call site, select only the fields it reads with `useEditorStore(selector)`.
3. Make `selectIsDirty` compare a version number that each draft change bumps. It must not stringify the draft on every store update.
4. Move the fetch in the effect at `context.tsx:723` to an `api+` route. Read it with `useLoaderQuery`.
5. In `TemplatePreview.tsx`, replace the inline effect and the hand-kept `isLoading` with a fetcher or `useLoaderQuery`.
6. In `PreviewPages.tsx`, stop copying the `file` prop into state. Derive from the prop.
7. In `index.tsx:201`, set the pane in the event handler. Delete the effect.
8. Give `addField` and `focusText` an options object in place of their positional booleans.
9. Merge the four `add*` functions at `context.tsx:475-507` into one `addBlock(type)`.

**Verify:**

```bash
git grep -n "useDocumentTemplate\b" -- apps/erp/app
# Expected: no output
cd apps/erp && pnpm exec vitest run app/components/DocumentTemplateEditor
# Expected: all pass
```

**Out of scope:** the block rows (Task 6), the strings (Task 7).

## Task 6: One block row, and block facts in `BLOCK_META`

**Depends on:** 5
**Files:**

- Modify: `packages/documents/src/template/blockMeta.ts` — add each block type's `category` and `options`. Replace `removable` with the built-in variant.
- Modify: `apps/erp/app/components/DocumentTemplateEditor/BlockList.tsx` — one row as compound parts.
- Modify: `apps/erp/app/components/DocumentTemplateEditor/BlockConfig.tsx` — read the block facts from `BLOCK_META`.
- Modify: `apps/erp/app/components/DocumentTemplateEditor/previewText.ts`, `packages/documents/src/template/texts/validate.ts`, `packages/documents/src/template/edit.ts`, `apps/erp/app/components/DocumentTemplateEditor/context.tsx` — replace their block-type switches with `BLOCK_META` reads.
- Copy from (precedent): `.claude/rules/react-composition.md`. Use `IconButton` and `Badge` from `@carbon/react`.

**Steps:**

1. Keep the block icon in the ERP: add an `apps/erp`-side map from block type to icon. `@carbon/documents` imports no icons.
2. Replace `BlockRow`, `StaticBlockRow`, `HeaderLogoRow` and `ChromeRow` with one `BlockRow` and its parts (`BlockRow.Handle`, `BlockRow.Label`, `BlockRow.Actions`).
3. Replace each icon-only `<button>` (`BlockList.tsx:455-625`, `696`, `786`) with `IconButton` and an `aria-label`.
4. Replace the hand-rolled badge at `BlockList.tsx:480-487` with `Badge`.
5. Replace the hard-coded colours at `index.tsx:348` and `PreviewPages.tsx:109` with theme tokens.
6. Replace the switches on block type with `BLOCK_META` reads.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/components/DocumentTemplateEditor
# Expected: all pass
grep -n "amber-\|blue-500" apps/erp/app/components/DocumentTemplateEditor/*.tsx
# Expected: no output
```

**Out of scope:** adding a block type (ask first: `packages/documents/AGENTS.md`).

## Task 7: Translate every editor string

**Depends on:** 1
**Files:**

- Modify: `BlockConfig.tsx`, `BlockList.tsx`, `labelConfigs.tsx`, `contentConfigs.tsx`, `SectionFormModal.tsx`, `FontConfig.tsx` in `apps/erp/app/components/DocumentTemplateEditor/`
- Modify: `apps/erp/app/routes/x+/templates+/_index.tsx`, `$type.tsx`
- Create: `apps/erp/app/components/DocumentTemplateEditor/documentNames.ts` — `msg` tables for block labels and document labels and groups.
- Copy from (precedent): `apps/erp/app/components/DocumentTemplateEditor/mergeFieldNames.ts`.

**Steps:**

1. Wrap every user-visible literal in `<Trans>` or `t`.
2. Print block labels and document labels through the new `msg` tables. Do not print `BLOCK_META.label` or `DOCUMENT_CATALOG` labels as raw strings.
3. Run `pnpm run lingui:extract`. Fill the new entries with the `translate` skill.

**Verify:**

```bash
pnpm exec linguito check
# Expected: exit 0
```

**Out of scope:** the words a PDF prints (they come from the catalogs).

## Task 8: Store only changed texts, check the lock first, insert variables at the cursor

**Depends on:** 1
**Files:**

- Modify: `apps/erp/app/components/DocumentTemplateEditor/TextConfig.tsx` — at about line 226, drop a key whose value equals the default.
- Modify: `apps/erp/app/modules/settings/settings.server.ts` — `saveDocumentTemplate` (about line 2548) removes texts that equal the default. `saveDocumentEdit` (about line 2484) checks the lock before it validates.
- Modify: `apps/erp/app/components/DocumentTemplateEditor/contentConfigs.tsx` (about line 241) and `labelConfigs.tsx` (about lines 37, 75, 282) — insert a variable at the cursor.
- Modify: `tests/integration/platform/document-edit.test.ts` — add the two tests below.

**Steps:**

1. Write the failing tests first:
   - "a template stores no text that equals its default"
   - "a save on a locked record is refused as locked, before validation"
2. In `saveDocumentTemplate`, remove each text key whose value equals the catalog default. Do it on the server, so every client gets it.
3. In `TextConfig`, delete the key when the typed value equals the default.
4. In `saveDocumentEdit`, read the lock first. Refuse with "This document is locked." before validation.
5. Use the cursor insert that `TextConfig` uses in the four append sites.

**Verify:**

```bash
cd tests && pnpm exec vitest list integration/platform/document-edit
# Expected: the two new titles are listed; the main agent runs them in Task 12
```

**Out of scope:** removing keys from templates already stored. A later save cleans each one.

## Task 9: Check the record's module on a picked-record preview

**Depends on:** 2. **Do not start before the user approves D6.**
**Files:**

- Modify: `apps/erp/app/modules/settings/document-edit.pdf.tsx` — `templatePreviewProps`.

**Steps:**

1. When `previewId` is set, also authorize the record's own permission (`documentEditPermissions[type]`, through the record definition).
2. Write the integration test first: "a template preview on a record needs the record's own permission".

**Verify:**

```bash
cd tests && pnpm exec vitest list integration/platform/document-edit
# Expected: the new title is listed
```

**Out of scope:** any other permission.

## Task 10: Delete dead code and duplicate defaults

**Depends on:** 1
**Files:**

- Modify: `packages/documents/src/template/defaults.ts` — delete `migrateBlocks` (about line 436) and `supported`. Merge `returnOrderBlocks` and `rfqBlocks` if they are still equal after Task 1.
- Modify: `apps/erp/app/routes/x+/templates+/_index.tsx` — delete the "Coming soon" branch (lines 96–127).
- Modify: `packages/documents/src/template/schema.ts` — make the `DEFAULT_*` constants the only source of the zod `.default()` values. Make the font enum (about line 426) derive from `DOCUMENT_FONTS`.
- Modify: `apps/erp/app/components/DocumentTemplateEditor/previewClick.ts` — build regexes once outside loops (lines 74, 405, 537). Replace `indexOf` in loops (455, 460) and map-then-find (171–184) with one pass.
- Modify: `packages/documents/src/template/edit.ts` — replace `.find` in loops (lines 359, 455, 559) with a `Map`.
- Modify: the stacked or orphaned TSDoc at `defaults.ts:89`, `defaults.ts:585` and `edit.ts:28`. Modify `logger.error("Error")` in `TemplatePreview.tsx` to a fixed sentence.

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/template && cd ../../apps/erp && pnpm exec vitest run app/components/DocumentTemplateEditor
# Expected: all pass
```

**Out of scope:** any change to what a template prints.

## Task 11: Make the specs and the guide match the code

**Depends on:** 1–10
**Files:**

- Modify: `packages/documents/docs/document-template-customizer.md`
- Modify: `.ai/specs/implemented/2026-11-04-editable-block-content.md`
- Modify: `.ai/specs/implemented/2026-11-04-per-document-edits.md`

**Steps:**

1. State D5 in the per-document-edits spec changelog: per-record layout edits, `partNumberDisplay`, the production record and rental agreement edit types.
2. In editable-block-content, mark "Click-to-edit on the PDF preview" as built.
3. In the guide, name `requireDocumentEditRecord` for the preview route's checks. Add `terms: ["content"]` to `OWN_EDIT_FIELDS`. Add `partNumberDisplay`. Add `DOCUMENT_DEFINITIONS` and `DOCUMENT_EDIT_RECORDS` under "Where to start reading". Rename "Kind" terms.
4. Write in STE-80 (`.claude/rules/writing-ste.md`).

**Verify:**

```bash
pnpm --filter @carbon/checks test -- src/conformance/guides
# Expected: all pass
```

**Out of scope:** other guides.

## Task 12: Verify phase 1

**Depends on:** 1–11
**Steps:**

1. Run the checks below.
2. Run the `test` skill on Settings → Templates: open the sales order template, change a text, add a block, save, reload.
3. Run `self-review`, then open PR 1 with the `pr` skill.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/documents
pnpm exec turbo run typecheck --filter=erp
# Expected: each successful
crbn test --integration -- platform/document-edit production/production-record-document-edit
# Expected: all pass
pnpm --filter @carbon/tests e2e --changed-since origin/main
# Expected: all pass
```

---

## Task 13: Add the check that every page document resolves a template

**Depends on:** PR 1 merged
**Files:**

- Create: `ci/checks/src/conformance/ui/pdf-resolves-template.ts` and its test beside it.
- Modify: `ci/checks/src/checks.ts` — add it to `CHECKS`.
- Copy from (precedent): a `rule()` over `files` check in `ci/checks/src/conformance/ui/`. Read `ci/checks/AGENTS.md` first.

**Steps:**

1. The rule: each `packages/documents/src/pdf/*PDF.tsx` renders `DocumentPage` from `./blocks/DocumentPage`. Every template document on main does this today.
2. Exempt `KanbanLabelPDF.tsx`, `StorageUnitLabelPDF.tsx` and `ProductLabelPDF.tsx` (D4). The check's comment says why.
3. Put the four hand-built documents in a `pending` list in the rule: `ServiceJobEstimatePDF`, `ContractFinancingRequestPDF`, `BatchListPDF`, `ProjectReaderPDF`. Each later task deletes its line.
4. Write the test titles as the rule: "flags a page document that does not resolve a template", "does not flag a label".

**Verify:**

```bash
cd ci/checks && pnpm exec vitest run src/conformance/ui/pdf-resolves-template src/provenance.test.ts
# Expected: all pass
```

**Out of scope:** the email templates.

## Task 14: Let a service job carry a document edit

**Depends on:** 13
**Files:**

- Create: a migration with `pnpm db:migrate:new service-job-estimate-document-edit`.
- Modify: `packages/database/src/authz/manifest.ts` — add a `documentEditReader` branch for `serviceJobEstimate`.
- Copy from (precedent): `packages/database/supabase/migrations/20261204063604_production-record-document-edit.sql`.

**Steps:**

1. In the migration, replace `documentEdit_documentType_check`. Copy the newest list from `20261217193231_rental-invoice-sending-and-templates.sql` and add `'serviceJobEstimate'`.
2. Add the trigger: `AFTER DELETE ON "serviceJob" FOR EACH ROW EXECUTE FUNCTION public.delete_document_edit('serviceJobEstimate')`. Guard it with `DROP TRIGGER IF EXISTS`. Wrap the DDL in `SET lock_timeout = '5s'` and `RESET lock_timeout`.
3. In `manifest.ts`, add `and(where documentType = 'serviceJobEstimate', inCompany("companyId", anyPageOf("service")))`. If the service module key is not `service`, STOP and report.
4. Run `pnpm --filter @carbon/database authz migration service-job-estimate-document-edit-reads`.
5. Run `pnpm db:migrate`, then `pnpm run generate:types`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/database
# Expected: 1 successful
pnpm --silent --filter @carbon/checks migration-order origin/main
# Expected: exit 0 (after commit)
```

**Out of scope:** `documentTemplate` (its `documentType` has no CHECK).

## Task 15: Make the service estimate a template document

**Depends on:** 14
**Files:**

- Create: `packages/documents/src/pdf/blocks/serviceJobEstimate/{HeaderBlock,PartiesBlock,LineItemsBlock,SummaryBlock,NotesBlock}.tsx`, `index.ts`, `registry.tsx`, `types.ts`, `vars.ts`
- Create: `packages/documents/src/template/texts/serviceJobEstimate.ts`
- Create: `packages/documents/src/pdf/serviceJobEstimate.samples.ts`
- Modify: `packages/documents/src/template/documents.ts` — add the `serviceJobEstimate` definition (label "Service Estimate", group with the sales documents).
- Modify: `packages/documents/src/pdf/preview-documents.tsx` — register it in `DOCUMENT_PDFS`.
- Modify: `packages/documents/src/pdf/ServiceJobEstimatePDF.tsx` — take a `template` prop and render `DocumentPage` with the block registry, like `QuotePDF.tsx`.
- Copy from (precedent): `packages/documents/src/pdf/blocks/quote/` and `packages/documents/src/pdf/QuotePDF.tsx`.

**Steps:**

1. Map today's layout to blocks:
   - the header (title "Estimate", the job id)
   - the facts row (Customer, Unit, Warranty, Date) as `PartiesBlock`
   - the lines table (Work, Quantity, Unit Price, Amount; hours on Labor lines) as `LineItemsBlock`
   - the total as `SummaryBlock`
   - the closing note as `NotesBlock`
2. Put every printed word in the catalog: "Estimate", "Customer", "Unit", "Warranty", "Labor: {…}", "Parts: {…}", "Serial {…}", "Date", the column headers, "Total", "None", "An estimate, not an invoice. The invoice bills the work done."
3. Print values from catalog texts with variables. Add the merge fields in the definition.
4. Wrap the table rows in `data.values.row(…)`.
5. Write samples that reach every catalog text.
6. Keep the default template's words and order equal to today's PDF (D1).

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/pdf/preview-documents.test.ts src/template
# Expected: pass; one new snapshot for serviceJobEstimate whose words equal today's estimate
pnpm exec turbo run typecheck --filter=@carbon/documents
# Expected: 1 successful
```

**Out of scope:** the email body (`ServiceJobEstimateEmail.tsx`).

## Task 16: Print the service estimate through its template

**Depends on:** 15
**Files:**

- Modify: `apps/erp/app/modules/service/service.pdf.tsx` — read the template with `getPrintedDocument` (`documentType: "serviceJobEstimate"`, `documentId`: the job id).
- Modify: `apps/erp/app/modules/settings/settings.utils.ts` — add the `serviceJobEstimate` record definition (table `serviceJob`, readable id `serviceJobId`, permission `{ service: "update" }` or the key the service routes use).
- Modify: `ci/checks/src/conformance/ui/pdf-resolves-template.ts` — delete `ServiceJobEstimatePDF` from `pending`.
- Copy from (precedent): the quote render in `apps/erp/app/modules/sales/sales.pdf.tsx` (the `getPrintedDocument` call at about line 129).

**Steps:**

1. Pass the resolved template and formats to `ServiceJobEstimatePDF`.
2. Keep the data load as it is. The email and the Preview route both call `renderServiceJobEstimatePdf`, so both print the template.

**Verify:**

```bash
cd ci/checks && pnpm exec vitest run src/conformance/ui/pdf-resolves-template
# Expected: pass
```

**Out of scope:** the estimate's data.

## Task 17: Edit one service job's estimate

**Depends on:** 16
**Files:**

- Modify: `apps/erp/app/modules/service/ui/ServiceJob/ServiceJobHeader.tsx` — add "Edit document".
- Create: `tests/integration/service/service-job-estimate-document-edit.test.ts`
- Create: `tests/e2e/service/service-job-estimate-template.e2e.ts`
- Copy from (precedent): the "Edit document" action in `apps/erp/app/modules/sales/ui/Quotes/QuoteHeader.tsx`. The test: `tests/integration/production/production-record-document-edit.test.ts`.

**Steps:**

1. Add the action exactly as the quote header does.
2. Integration test titles:
   - "a service job's estimate prints the company template with the job's edit"
   - "deleting a service job deletes its estimate edit"
3. Browser test: edit the Service Estimate template's "Estimate" heading in Settings, then open a job's estimate and see the new heading.

**Verify:**

```bash
crbn test --integration -- service/service-job-estimate-document-edit
# Expected: all pass
```

**Out of scope:** sending changes.

## Task 18: Verify phase 2

**Depends on:** 13–17
**Steps:**

1. Run the checks below.
2. Run the `test` skill: edit the Service Estimate template, open a job's estimate, send it, and read the attached PDF.
3. Open PR 2 with the `pr` skill. The body says "Closes ENG-480".

**Verify:**

```bash
pnpm run generate:mcp
pnpm exec turbo run typecheck --filter=@carbon/documents
pnpm exec turbo run typecheck --filter=erp
crbn test --integration --generate
pnpm --filter @carbon/tests e2e --changed-since origin/main
# Expected: each passes
```

---

## Task 19: Make the contract financing request a template document

**Depends on:** PR 2 merged
**Files:**

- Create: `packages/documents/src/pdf/blocks/contractFinancingRequest/` (header, identification, sections, events)
- Create: `packages/documents/src/template/texts/contractFinancingRequest.ts`, `packages/documents/src/pdf/contractFinancingRequest.samples.ts`
- Modify: `packages/documents/src/template/documents.ts`, `packages/documents/src/pdf/preview-documents.tsx`, `packages/documents/src/pdf/ContractFinancingRequestPDF.tsx`
- Modify: `apps/erp/app/routes/file+/contract+/financing.$requestId[.]pdf.tsx` — read the company template with `getCompanyTemplate`.
- Modify: `ci/checks/src/conformance/ui/pdf-resolves-template.ts` — delete `ContractFinancingRequestPDF` from `pending`.
- Copy from (precedent): Task 15's estimate files.

**Steps:**

1. Map the SF 1443 and PBP layouts to blocks. The form's line numbers and labels are catalog texts. The values print from code, like the production record: no edit may change a federal form's values.
2. Give the definition no `editTypes` (D3).

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/pdf/preview-documents.test.ts
# Expected: one new snapshot whose words equal today's request
```

**Out of scope:** the WAWF entry steps.

## Task 20: Make the batch list a template document

**Depends on:** PR 2 merged
**Files:**

- Create: `packages/documents/src/pdf/blocks/batchList/`, `packages/documents/src/template/texts/batchList.ts`, `packages/documents/src/pdf/batchList.samples.ts`
- Modify: `packages/documents/src/template/documents.ts`, `packages/documents/src/pdf/preview-documents.tsx`, `packages/documents/src/pdf/BatchListPDF.tsx`
- Modify: `apps/erp/app/routes/file+/batch+/$id[.]pdf.tsx` — read the company template.
- Modify: `ci/checks/src/conformance/ui/pdf-resolves-template.ts` — delete `BatchListPDF` from `pending`.
- Copy from (precedent): `packages/documents/src/pdf/blocks/stockTransfer/`.

**Steps:**

1. Map the layout to blocks: header, facts (process, work center, status), members table with thumbnails, notes.
2. Keep `BatchListPDF.test.ts` passing unchanged.
3. Give the definition no `editTypes` (D3).

**Verify:**

```bash
cd packages/documents && pnpm exec vitest run src/pdf/BatchListPDF.test.ts src/pdf/preview-documents.test.ts
# Expected: pass
```

**Out of scope:** the batch builder.

## Task 21: Make the project reader a template document

**Depends on:** PR 2 merged
**Files:**

- Create: `packages/documents/src/pdf/blocks/projectReader/`, `packages/documents/src/template/texts/projectReader.ts`, `packages/documents/src/pdf/projectReader.samples.ts`
- Modify: `packages/documents/src/template/documents.ts`, `packages/documents/src/pdf/preview-documents.tsx`, `packages/documents/src/pdf/ProjectReaderPDF.tsx`
- Modify: `apps/erp/app/routes/file+/project+/$id[.]pdf.tsx` — read the company template.
- Modify: `ci/checks/src/conformance/ui/pdf-resolves-template.ts` — delete `ProjectReaderPDF` from `pending`. Delete the empty `pending` list.
- Copy from (precedent): `packages/documents/src/pdf/blocks/stockTransfer/`.

**Steps:**

1. Map the layout to blocks: header, then one sections block that prints each element in tree order. Keep "the head of a section never splits across pages".
2. Give the definition no `editTypes` (D3).

**Verify:**

```bash
cd ci/checks && pnpm exec vitest run src/conformance/ui/pdf-resolves-template
# Expected: pass with no pending entries
```

**Out of scope:** the project Reader screen.

## Task 22: Verify phase 3

**Depends on:** 19–21
**Steps:**

1. Run the checks below.
2. Run the `test` skill: print each of the three documents before and after a template edit.
3. Update `packages/documents/AGENTS.md`: a page document always resolves a template; only labels are hand-built.
4. Open PR 3 with the `pr` skill.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=@carbon/documents
pnpm exec turbo run typecheck --filter=erp
crbn test --integration --generate
pnpm --filter @carbon/tests e2e --changed-since origin/main
# Expected: each passes
```
