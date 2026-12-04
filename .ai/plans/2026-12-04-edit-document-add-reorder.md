# Edit document: add sections, reorder, header parts — implementation plan

**Spec:** .ai/specs/2026-12-04-edit-document-add-reorder.md (read its "Plan decisions" first)
**Research:** .context/research-edit-add-reorder.md
**Closest sibling:** none. This adds no record type. The template editor's own template mode is the precedent for every UI change: it already adds, drags and removes blocks.
**Branch:** feat/production-record

> **Changed 2026-12-04: always editable, one edit per job.** The user reversed the per-version rule. A Production Record edit belongs to the job (`documentId` = `job.id`) and is never locked. The live record and every version print the company template with it. Confirm stores no template, a correction copies nothing, and `productionRecord` has no `notes` or `printedTemplate` column. The tasks below that lock, freeze, copy or store notes are history: the spec's "Changed 2026-12-04" section is the current design.

> **Heavy commands.** A subagent never runs the `erp` typecheck, `pnpm run generate:mcp`, or raw `tsc` in `apps/erp`. Only the main agent runs them, once, in Task 11. A subagent may run the `@carbon/documents` typecheck and any `vitest` run.
>
> **No migration.** The three new keys live in the `documentEdit.settings` JSON. Do not create a migration. Do not rebuild the database.
>
> **Commits.** Do not commit unless the user asks.

## Progress

- [x] Task 1: Write the engine's unit tests first (red)
- [x] Task 2: Add `added`, `order` and `headerOptions` to the engine (green)
- [x] Task 3: Merge the header parts in `documentChrome`, left-align the shared Header, prove both in the render tests
- [x] Task 4: Keep header parts out of a company template on the server
- [x] Task 5: Add the editor's pure helpers and their tests
- [x] Task 6: Turn on the Add menu, drag and Remove in the editor's rail for one document
- [x] Task 7: Show the added section's content panel and the header switches
- [x] Task 8: Add the integration tests: save and print a layout, the correction copy, the Confirm freeze
- [x] Task 9: Update the docs and the guides
- [x] Task 10: Add the translations for the new UI strings
- [x] Task 11: Final verification (main agent only)
- [x] Task 12: Browser verification

## Dependencies

| Task | Needs | Can run beside |
|---|---|---|
| 1 | none | none |
| 2 | 1 | none |
| 3 | 2 | 4, 5, 8 |
| 4 | 2 | 3, 5, 8 |
| 5 | 2 | 3, 4, 8 |
| 6 | 5 | 7, 8 |
| 7 | 5 | 6, 8 |
| 8 | 2 | 3–7 |
| 9 | 2–8 | 10 |
| 10 | 5–7 | 9 |
| 11 | 1–10 | none |
| 12 | 11 | none |

Tasks 3, 4, 5 and 8 are independent of each other after Task 2. Tasks 6 and 7 change different files and are independent of each other.

## Rules this plan encodes

| Rule | Where |
|---|---|
| The header prints first. | `orderedBlocks` in `edit.ts` (Task 2) |
| The Summary prints directly after the Line Items. | `keepSummaryWithLineItems`, called last in `orderedBlocks` |
| A template block that `order` does not name prints after its template neighbour. | `orderedBlocks` |
| The watermark position does not matter: it prints behind the page. | no code |
| The job traveler's Materials table is not a block, so it prints last. | no code |
| A block that `BLOCK_META` marks not hideable always prints. | `resolveTemplate` and `hiddenBlockProblems`, unchanged |
| A Confirmed Production Record prints its `printedTemplate`, the `applyDocumentEdit` output at Confirm. | unchanged; Task 8 proves it keeps the new keys |

---

## Task 1: Write the engine's unit tests first (red)

**Depends on:** none
**Files:**

- Modify: `packages/documents/src/template/edit.test.ts`
- Copy from (precedent): the `validateDocumentEdit` test "refuses hiding a block that must print, and still hides one that may" (`edit.test.ts:261`), and "prints what the editor showed once applied to the template" (`edit.test.ts:156`).

**Steps:**

1. Read `.claude/rules/testing.md`.
2. Add `describe("a document's own layout", …)` with these 6 tests on `applyDocumentEdit`. Use `resolveTemplate("purchaseOrder", null)` as the template unless the test says otherwise. Use a Rich Text block `{ id: "added", type: "richText", visible: true, content: { type: "doc", content: [] } }` as the added block.
   1. "prints a section added to one document after the template's blocks": `settings.added` only. The printed ids equal the template ids plus `"added"` at the end.
   2. "prints the blocks in the document's order, with the header first": `order` is `["added", ...templateIds]`. The printed ids equal `["header", "added", ...templateIds without "header"]`.
   3. "puts a block the template gained later after its template neighbour": `order` is the template ids without `"terms"`. The printed ids have `"terms"` directly after `"summary"`.
   4. "keeps the Summary after the Line Items whatever the order": an `order` that puts `"summary"` before `"lineItems"`. The printed ids have `"summary"` directly after `"lineItems"`.
   5. "ignores an ordered id the template no longer has": an `order` with `"gone"`. The printed ids do not hold `"gone"`.
   6. "carries the header parts into the printed settings": `settings.headerOptions: { showLogo: false }`. `printed.settings.headerOptions` equals `{ showLogo: false }`.
3. Add 4 tests under `describe("diffDocumentEdit", …)`:
   1. "keeps an added section whole, and no order when it is only appended": the draft is the template blocks plus the added block at the end. The diff equals `{ blocks: {}, settings: { added: [addedBlock] } }`.
   2. "keeps the order when the draft moved a block": the draft moves `"notes"` after `"terms"`. `diff.settings.order` equals the draft ids.
   3. "keeps the header parts the draft sets": the draft settings have `headerOptions: { showCompanyDetails: false }`. `diff.settings.headerOptions` equals `{ showCompanyDetails: false }`.
   4. "prints the editor's layout once applied to the template": a draft with an added block and a moved block. `applyDocumentEdit(base, diff).blocks` ids equal the draft ids.
4. Add 5 tests under `describe("validateDocumentEdit", …)`:
   1. "refuses an added block of a built-in type": a `productionRecord` template and `added: [{ id: "x", type: "recordMaterials", visible: true }]`. Expect one problem with `code: "invalidLayout"`, `blockId: "x"`, `field: "added"`.
   2. "refuses an added block whose id the document already has": an added block with `id: "notes"`, then 2 added blocks with the same id. Expect `code: "invalidLayout"` for each.
   3. "refuses an order with an unknown or repeated id": `order: ["header", "header", "nope"]`. Expect 2 problems with `code: "invalidLayout"`, `blockId: "document"`, `field: "order"`.
   4. "refuses an added block a text-only document cannot print": document type `"trackingLabel"`, `resolveTemplate("trackingLabel", null)`, an added Rich Text block. Expect `code: "invalidLayout"`. An added `{ id: "f", type: "field", visible: true, value: "Hi" }` gives no problem.
   5. "reports an unknown variable in an added block": an added `field` block with `value: "{nope}"`. Expect one problem with `blockId` of that block and `code: "unknownVariable"`.
5. Add 1 test under `describe("a stored template", …)`: "never carries header parts". Copy "never carries changed values" (`edit.test.ts:408`). Pass `settings: { headerOptions: { showLogo: false } }`. Expect `template?.settings.headerOptions` to be `undefined`.

**Verify:**

```bash
pnpm --filter @carbon/documents exec vitest run src/template/edit.test.ts
# Expected: the 16 new tests fail; every test that passed before still passes
```

**Out of scope:** the engine code (Task 2). The render tests (Task 3).

---

## Task 2: Add `added`, `order` and `headerOptions` to the engine (green)

**Depends on:** 1
**Files:**

- Modify: `packages/documents/src/template/schema.ts` — `headerPartsSchema`, `documentSettingsSchema.headerOptions`, `toDocumentTemplate`
- Modify: `packages/documents/src/template/texts/validate.ts` — the `invalidLayout` code
- Modify: `packages/documents/src/template/edit.ts` — schema, apply, diff, validate
- Copy from (precedent): how `valueEdits` moves through `documentSettingsSchema`, `toDocumentTemplate`, `applyDocumentEdit` and `diffDocumentEdit`; `hiddenBlockProblems` (`edit.ts:318`) for a refusal.

**Steps:**

1. In `schema.ts`, directly after `headerOptionsSchema` (line 59), add:

   ```ts
   /** The header parts one document may show or hide (`documentEdit.settings.headerOptions`). */
   export const headerPartsSchema = z.object({
     showLogo: z.boolean().optional(),
     showCompanyDetails: z.boolean().optional(),
     showDocumentTitle: z.boolean().optional()
   });
   export type HeaderParts = z.infer<typeof headerPartsSchema>;
   ```

2. In `documentSettingsSchema`, after `valueEdits`, add `headerOptions: headerPartsSchema.optional()`. Comment it: `/** One document's header parts; a company template never keeps them (toDocumentTemplate). */`.
3. In `toDocumentTemplate`, change the destructure to `const { valueEdits: _, headerOptions: __, ...settings } = …`. Extend the comment above it to name header parts.
4. In `texts/validate.ts`, add `| "invalidLayout"` to the `code` union of `TextProblem`.
5. In `edit.ts`, import `blockSchema` and `headerPartsSchema` from `./schema`, and `extensionSupport` and `keepSummaryWithLineItems` from `./defaults`.
6. In `documentEditSchema.settings`, add 3 keys after `valueEdits`:

   ```ts
   /** Sections only this document has, whole. */
   added: z.array(blockSchema).optional(),
   /** Every block id in print order; set only when it differs from the template's. */
   order: z.array(z.string()).optional(),
   headerOptions: headerPartsSchema.optional()
   ```

7. Above `applyDocumentEdit`, add this function:

   ```ts
   /** The template's blocks and this document's added ones, in this document's order. */
   function orderedBlocks(
     templateBlocks: DocumentBlock[],
     { added = [], order }: Pick<DocumentEdit["settings"], "added" | "order">
   ): DocumentBlock[] {
     const all = [...templateBlocks, ...added];
     if (!order) return all;
     const byId = new Map(all.map((block) => [block.id, block]));
     const result = [...new Set(order)].flatMap((id) => byId.get(id) ?? []);
     const placed = new Set(result.map((block) => block.id));
     templateBlocks.forEach((block, index) => {
       if (placed.has(block.id)) return;
       // A block the template gained after this order was saved: after its template neighbour.
       const before = templateBlocks
         .slice(0, index)
         .reverse()
         .find((b) => placed.has(b.id));
       const at = before ? result.findIndex((b) => b.id === before.id) + 1 : 0;
       result.splice(at, 0, block);
       placed.add(block.id);
     });
     for (const block of added) if (!placed.has(block.id)) result.push(block);
     const header = result.find((block) => block.type === "header");
     const body = result.filter((block) => block !== header);
     return keepSummaryWithLineItems(header ? [header, ...body] : body);
   }
   ```

8. In `applyDocumentEdit`, change `template.blocks.map(` to `orderedBlocks(template.blocks, edit.settings).map(`.
9. In the `settings` that `applyDocumentEdit` returns, add `headerOptions: edit.settings.headerOptions` after `valueEdits`.
10. In `diffDocumentEdit`, after the `valueEdits` lines, add:

    ```ts
    const templateIds = new Set(base.blocks.map((block) => block.id));
    const added = edited.blocks.filter((block) => !templateIds.has(block.id));
    if (added.length > 0) settings.added = added;
    const draftIds = edited.blocks.map((block) => block.id);
    const defaultIds = [...base.blocks, ...added].map((block) => block.id);
    if (JSON.stringify(draftIds) !== JSON.stringify(defaultIds)) {
      settings.order = draftIds;
    }
    const headerOptions = Object.fromEntries(
      Object.entries(edited.settings.headerOptions ?? {}).filter(
        ([key, value]) =>
          value !== undefined &&
          value !== base.settings.headerOptions?.[key as keyof HeaderParts]
      )
    );
    if (Object.keys(headerOptions).length > 0) {
      settings.headerOptions = headerOptions;
    }
    ```

11. Add `layoutProblems` below `hiddenBlockProblems`:

    ```ts
    /** The editor adds only what the document prints, in a valid order; a crafted save is refused too. */
    function layoutProblems(
      documentType: DocumentTemplateType,
      template: Pick<DocumentTemplate, "blocks">,
      edit: DocumentEdit
    ): TextProblem[] {
      const { added = [], order } = edit.settings;
      const textOnly = extensionSupport(documentType) === "text";
      const ids = new Set(template.blocks.map((block) => block.id));
      const problem = (blockId: string, field: string, message: string) => ({
        blockId,
        field,
        code: "invalidLayout" as const,
        message
      });
      const problems: TextProblem[] = [];
      for (const block of added) {
        const { label, isBuiltIn } = BLOCK_META[block.type];
        if (isBuiltIn) {
          problems.push(problem(block.id, "added", `${label}: cannot be added to one document`));
        } else if (textOnly && block.type !== "field") {
          problems.push(problem(block.id, "added", `${label}: this document cannot print it`));
        }
        if (ids.has(block.id)) {
          problems.push(problem(block.id, "added", `${block.id}: another section has this id`));
        }
        ids.add(block.id);
      }
      const seen = new Set<string>();
      for (const id of order ?? []) {
        if (!ids.has(id) || seen.has(id)) {
          problems.push(problem("document", "order", `${id}: not a section of this document, or listed twice`));
        }
        seen.add(id);
      }
      return problems;
    }
    ```

12. In `validateDocumentEdit`, return `layoutProblems(documentType, template, edit)` first, before `hiddenBlockProblems`.
13. In `editTextProblems`, directly before `const change = edit.blocks[blockId];`, add:

    ```ts
    // A section this document added is the edit's own: each of its problems counts.
    if (edit.settings.added?.some((block) => block.id === blockId)) return true;
    ```

14. Run `pnpm run format` on the 3 files.

If `import { blockSchema } from "./schema"` makes a circular import error at test time, STOP and report. Do not improvise.

**Verify:**

```bash
pnpm --filter @carbon/documents exec vitest run src/template
pnpm exec turbo run typecheck --filter=@carbon/documents
# Expected: every test passes, the 16 new ones included; the typecheck passes
```

**Out of scope:** `editToPrint`, `withoutLockedValues`, `isEmptyDocumentEdit` (they need no change). `resolveTemplate`. `BLOCK_META`.

---

## Task 3: Merge the header parts in `documentChrome`, left-align the shared Header, prove both in the render tests

**Depends on:** 2
**Files:**

- Modify: `packages/documents/src/pdf/blocks/documentChrome.ts` — `headerOptions`
- Modify: `packages/documents/src/pdf/components/Header.tsx` — the details column
- Modify: `packages/documents/src/pdf/preview-documents.test.ts` — 3 tests
- Modify, only if step 6 says so: `packages/documents/src/pdf/__snapshots__/preview-documents.test.ts.snap`
- Copy from (precedent): the test "prints a custom field block's own value from a document edit" (`preview-documents.test.ts:406`).

**Steps:**

1. Write the 3 tests first (step 2). Run them and see them fail.
2. Add these tests to `preview-documents.test.ts`, each with a 30000 ms timeout:
   1. "prints a section one document added where its order puts it": `base = resolveTemplate("salesInvoice", null)`. Add a Rich Text block `"added"` whose content is one paragraph "Added before the lines". Set `order` to `base.blocks.flatMap((b) => b.id === "lineItems" ? ["added", b.id] : [b.id])`. Expect the printed text to hold the sentence, at an index lower than `"# Description Qty"`.
   2. "leaves out the header parts one document hides": `settings: { text: { title: "Pro Forma" }, headerOptions: { showCompanyDetails: false, showDocumentTitle: false } }` on `salesInvoice`. Expect no `"1 Industrial Way"` and no `"Pro Forma"`. With `headerOptions` left out, expect both.
   3. "numbers a production record's tables in its order, and not an added section": `base = resolveTemplate("productionRecord", null)`. Use order `header, recordIdentification, recordOutput, recordMaterials, recordSteps, added, recordScrap, recordPurchases, notes, recordSignOff`. The added Rich Text prints "Checked by QA". Expect `"1. Output"`, `"2. Materials"`, `"3. Steps"`, `"4. Scrap"`, `"5. Material Purchases"`. Expect "Checked by QA" between `"3. Steps"` and `"4. Scrap"`.
3. In `documentChrome.ts`, add a third spread to `headerOptions`, after the section config:

   ```ts
   // One document's header parts (Edit document) win over the company's header.
   ...settings.headerOptions
   ```

4. In `Header.tsx` line 74, change `"flex flex-col grow items-center text-[9px] text-gray-800"` to `"flex flex-col grow items-start text-[9px] text-gray-800"`. Keep `items-center` on the row at line 58: it centers the details against the logo's height.
5. Run the test file.
6. The snapshot test "prints the %s sample" records text in content order, not positions. If it still passes, leave the snapshot file unchanged. If it fails, read the diff. If every changed line is in a header (company name, address, title, number), run the update command below. If any other line changed, STOP and report.

   ```bash
   pnpm --filter @carbon/documents exec vitest run src/pdf/preview-documents.test.ts -u
   ```

**Verify:**

```bash
pnpm --filter @carbon/documents test
pnpm exec turbo run typecheck --filter=@carbon/documents
# Expected: every test passes, the 3 new ones included; the typecheck passes
```

**Out of scope:** the RFQ letterhead (`blocks/purchasingRfq/HeaderBlock.tsx`): it does not use the shared Header and keeps its right-aligned contact block. The `ProductionRecordPDF` numbering code: it already counts tables in visible order.

---

## Task 4: Keep header parts out of a company template on the server

**Depends on:** 2
**Files:**

- Modify: `apps/erp/app/modules/settings/settings.server.ts` — `saveDocumentTemplate`
- Read only: `apps/erp/app/routes/api+/document-edit.$type.$id.ts`, `apps/erp/app/routes/api+/document-edit.$type.$id.preview.ts`, `apps/erp/app/modules/settings/settings.models.ts` (`documentEditValidator`), `saveDocumentEdit` in `settings.server.ts`, `saveDocumentEditRow` and `copyDocumentEdit` in `settings.service.ts`

**Steps:**

1. In `saveDocumentTemplate`, after `template.settings.valueEdits = undefined;`, add `template.settings.headerOptions = undefined;`.
2. Change the comment above those lines to: `// Changed values and header parts belong to one document, never to a company template.`
3. Confirm that no route needs a change. These are the facts to check:
   1. The save action and the preview action post the draft's whole `blocks` array, parsed with `blockSchema`. The diff finds the added blocks and the order in it.
   2. Both parse `settings` with `documentSettingsSchema`. That schema now keeps `headerOptions`.
   3. `saveDocumentEditRow` writes `edit.settings` as it is. `copyDocumentEdit` copies `settings` as it is.
4. If one of these facts is false, STOP and report. Do not improvise.

**Verify:**

```bash
git diff -- apps/erp/app/modules/settings/settings.server.ts | grep -c "headerOptions = undefined"
git diff --stat -- 'apps/erp/app/routes/api+/document-edit*'
# Expected: 1; no route file in the stat
```

**Out of scope:** the template preview route `x+/templates+/$type.preview.tsx`: the template editor never sets `headerOptions`, and the save strips it. The MCP digest: Task 11 regenerates it, because `saveDocumentTemplate`'s `settings` input changed.

---

## Task 5: Add the editor's pure helpers and their tests

**Depends on:** 2
**Files:**

- Modify: `apps/erp/app/components/DocumentTemplateEditor/context.tsx` — `isAddedBlock`, `withHeaderPart`, `invalidLayout` wording
- Modify: `apps/erp/app/components/DocumentTemplateEditor/context.test.ts`
- Copy from (precedent): `changedNotes` and its tests (`context.test.ts:23`).

**Steps:**

1. Write the 5 tests first in `context.test.ts`. Run them and see them fail.
   1. `describe("isAddedBlock")`: "is true only for a block the template does not have"; "is false outside document mode".
   2. `describe("withHeaderPart")`: "keeps a part that differs from the company's header"; "drops a part switched back to the company's"; "leaves nothing when no part differs".
2. In `context.tsx`, import the type `HeaderParts` from `@carbon/documents/template`.
3. After `changedPartNumberDisplay`, add:

   ```ts
   /** Whether one document added this block: the company template has no such id. */
   export function isAddedBlock(
     document: Pick<DocumentMode, "template"> | null,
     id: string
   ): boolean {
     return (
       document !== null && !document.template.blocks.some((b) => b.id === id)
     );
   }

   /** The header parts after one switch; a part equal to the company's header leaves no key. */
   export function withHeaderPart(
     parts: HeaderParts | undefined,
     company: HeaderOptions,
     key: keyof HeaderParts,
     value: boolean
   ): HeaderParts | undefined {
     const { [key]: _, ...rest } = parts ?? {};
     const next = value === company[key] ? rest : { ...rest, [key]: value };
     return Object.keys(next).length > 0 ? next : undefined;
   }
   ```

4. In `useDescribeProblem`, before the last `return`, add: `if (problem.code === "invalidLayout") return t\`This document cannot print this layout.\`;`.
5. In `refuseDraft`, change the condition to `if (first.code !== "valueLocked" && first.code !== "invalidLayout")`. A layout problem has no text to focus.
6. Read `resetToTemplate` (`context.tsx:415`). It sets `blocks` and `settings` to the template's. That removes the added blocks, the order and the header parts. Change nothing in it.

**Verify:**

```bash
pnpm --filter erp exec vitest run app/components/DocumentTemplateEditor/context.test.ts
# Expected: every test passes, the 5 new ones included
```

**Out of scope:** the store's `addBlock`, `reorder` and `removeBlock`. They already work in document mode.

---

## Task 6: Turn on the Add menu, drag and Remove in the editor's rail for one document

**Depends on:** 5
**Files:**

- Modify: `apps/erp/app/components/DocumentTemplateEditor/index.tsx` — `ControlRail`
- Modify: `apps/erp/app/components/DocumentTemplateEditor/BlockList.tsx` — `AddBlockMenu`, `BlockRow`, `StaticBlockRow`
- Copy from (precedent): the same components in template mode. They already show the menu, the drag handle and the Remove button.

**Steps:**

1. In `ControlRail` (`index.tsx:261`), add `const locked = useEditorStore((s) => s.document?.locked ?? false);`.
2. Change `action={isDocument ? undefined : <AddBlockMenu />}` to `action={locked ? undefined : <AddBlockMenu />}`.
3. In `AddBlockMenu`, add `const isDocument = useEditorStore((s) => s.document !== null);`.
4. Change the Shared sections condition to `!isTextOnly && !isDocument`. The modal does not load the company's section library, and its link leaves the modal.
5. Wrap the Custom fields separator, label and items in `(!isDocument || customFields.length > 0)`.
6. Show the Custom fields link only when `!isDocument`. Add the comment `{/* Leaving the modal would lose the draft. */}`.
7. In `BlockRow`, change `useSortable({ id, disabled: isDocument })` to `useSortable({ id, disabled: locked })`.
8. In `BlockRow`, change the handle condition `{isDocument ? (` to `{locked ? (`. Change its comment to `// A locked record's document keeps its order.`.
9. In `BlockRow` and in `StaticBlockRow`, add `const added = useEditorStore((s) => isAddedBlock(s.document, id));` before the `if (!block) return null;` line.
10. In both rows, change the Remove condition `meta.removable && !isDocument` to `meta.removable && !locked && (!isDocument || added)`.
11. Import `isAddedBlock` from `./context`.

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/components/DocumentTemplateEditor
pnpm --filter erp exec vitest run app/components/DocumentTemplateEditor
# Expected: no oxlint error; every test passes
```

**Out of scope:** `HeaderRow`, `HeaderLogoRow`, `FooterRow`: the header and the footer stay pinned and company-wide. The untranslated literals already in `AddBlockMenu` ("Text field", the option descriptions).

---

## Task 7: Show the added section's content panel and the header switches

**Depends on:** 5
**Files:**

- Modify: `apps/erp/app/components/DocumentTemplateEditor/BlockConfig.tsx` — `BlockConfig`, new `HeaderPartsConfig`
- Copy from (precedent): `PartNumberDisplaySelect` (`BlockConfig.tsx`) for a document-mode `RememberedSection` with `ReadOnlyWhenLocked`; `ToggleRow` (`configHelpers.tsx`) for a switch; the header layout switches in `SectionFormModal.tsx:195`.

**Steps:**

1. In `BlockConfig`, next to `const isDocument = …` (line 78), add `const isAdded = useEditorStore((s) => s.selectedId !== null && isAddedBlock(s.document, s.selectedId));`. It must sit above the first early `return`.
2. Change `{isDocument && ownEditFields(block.type).length > 0 && (` to `{isDocument && (ownEditFields(block.type).length > 0 || isAdded) && (`. An added Spacer then shows its options under Content.
3. Before `{block.type === "header" && (`, add `{isDocument && block.type === "header" && <HeaderPartsConfig />}`.
4. Add this component below `ReadOnlyWhenLocked`:

   ```tsx
   /** The header parts this document prints: the company's header, with its own switches on top. */
   function HeaderPartsConfig() {
     const { t } = useLingui();
     const company = useEditorStore((s) => s.headerConfig);
     const parts = useEditorStore((s) => s.settings.headerOptions);
     const setSetting = useEditorStore((s) => s.setSetting);
     const rows = [
       { key: "showLogo", label: t`Logo` },
       { key: "showCompanyDetails", label: t`Company details` },
       { key: "showDocumentTitle", label: t`Title` }
     ] as const;
     return (
       <RememberedSection
         id="document:header-parts"
         title={t`Show on this document`}
         className="-mx-3 border-t"
       >
         <ReadOnlyWhenLocked>
           <div className="flex flex-col gap-3">
             {rows.map(({ key, label }) => (
               <ToggleRow
                 key={key}
                 label={label}
                 checked={parts?.[key] ?? company[key]}
                 onChange={(value) =>
                   setSetting("headerOptions", withHeaderPart(parts, company, key, value))
                 }
               />
             ))}
           </div>
         </ReadOnlyWhenLocked>
       </RememberedSection>
     );
   }
   ```

5. Import `isAddedBlock` and `withHeaderPart` from `./context`.

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/components/DocumentTemplateEditor
pnpm --filter erp exec vitest run app/components/DocumentTemplateEditor
# Expected: no oxlint error; every test passes
```

**Out of scope:** `HeaderLogoConfig` and `ChromeConfig`: the logo variant, crop and height stay company-wide. The document number switch (`showDocumentId`): the spec names logo, company details and title only.

---

## Task 8: Add the integration tests: save and print a layout, the correction copy, the Confirm freeze

**Depends on:** 2
**Files:**

- Modify: `tests/integration/platform/document-edit.test.ts`
- Modify: `tests/integration/production/production-record-document-edit.test.ts`
- Copy from (precedent): "a locked record refuses a save and keeps what it had" (`document-edit.test.ts:20`); "a correction starts from the edit and notes of the version it corrects" and "a Confirmed version keeps printing the template it was confirmed with" (`production-record-document-edit.test.ts:157`, `:205`).

**Steps:**

1. In `document-edit.test.ts`, add the test "a document keeps its added section, order and header parts, and prints them". Take the `client` fixture too.
   1. Create a job with `createJob(company)`. Use `documentType: "jobTraveler"`.
   2. Save this edit with `saveDocumentEditRow`: `blocks: {}`, `settings.added` with one Rich Text block `"added"`, `order: ["header", "added", "jobDetails", "operations", "notes"]`, `headerOptions: { showLogo: false }`.
   3. Read it back with `getDocumentEdit(client, key)` from `@carbon/lib/document-edit.server`. Expect it to equal the saved edit.
   4. Read `getPrintedTemplate(client, key)`. Expect its block ids to equal the `order`. Expect `settings.headerOptions` to equal `{ showLogo: false }`.
2. In `production-record-document-edit.test.ts`, add a `LAYOUT` edit: `blocks: {}`, an added Rich Text block `"qa"`, `order` = `header, recordIdentification, recordOutput, recordMaterials, recordSteps, qa, recordScrap, recordPurchases, notes, recordSignOff`, `headerOptions: { showLogo: false }`.
3. Widen the `edit` parameter type of `save` from `typeof EDIT` to `DocumentEdit` (`@carbon/documents/template`).
4. Add the test "a correction starts from the added section, order and header parts of the version it corrects". Save `LAYOUT` on version 1, confirm it, review with a reason. Expect `(await editOf(f, v2.id))?.settings` to equal `LAYOUT.settings`.
5. Add the test "a Confirmed version keeps printing its added section, order and header parts". Save `LAYOUT`, confirm, then seed the company template as the existing frozen test does. Expect the confirmed template's block ids to equal the `LAYOUT` order. Expect its `settings.headerOptions` to equal `{ showLogo: false }`.

**Verify:**

```bash
crbn test --integration -- integration/platform/document-edit.test.ts integration/production/production-record-document-edit.test.ts
# Expected: every test passes, the 3 new ones included
```

Vitest runs from `tests/`, so a filter that starts with `tests/` finds no file and passes with "0 tests". On OrbStack, set `DOCKER_HOST=unix://$HOME/.orbstack/run/docker.sock`.

**Out of scope:** a test of the `saveDocumentEdit` refusal: Task 1 proves `validateDocumentEdit`, and the service function already calls it. The authz SQL tests: no table or policy changes.

---

## Task 9: Update the docs and the guides

**Depends on:** 2–8
**Files:**

- Modify: `docs/content/docs/reference/document-templates.mdx` — "Editing one document"
- Modify: `docs/content/docs/reference/production-record.mdx` — "Edit document"
- Modify: `packages/documents/docs/document-template-customizer.md` — "Document edit" term
- Modify: `packages/documents/AGENTS.md` — "Block-driven document" term

**Steps:**

1. Load the `carbon-docs` skill. Ground each sentence in the code of Tasks 2–7.
2. In `document-templates.mdx`, add 3 bullets to the list under "Editing one document":
   1. A section only this document has: a Rich Text, Key Value, Spacer or Text field block, or one of the record's custom fields. Remove takes it off again.
   2. The order of the sections. The header stays first, and the Summary stays under the line table.
   3. Which parts of the header print: the logo, the company details and the title.
3. In the same section, change the Reset sentence: **Reset to template** also removes the added sections, the order and the header switches.
4. Under "Editing a template", add one sentence: the header prints the company details left aligned, next to the logo.
5. In `production-record.mdx`, extend the first bullet under "Edit document": it also adds sections, changes their order and shows or hides the logo, company details and title. The tables renumber by their new order, and an added section has no number.
6. In `document-template-customizer.md`, extend the "Document edit" term with 3 sentences:
   1. `settings.added` holds the sections only this document has, whole; `settings.order` holds every block id in print order; `settings.headerOptions` holds the header parts.
   2. The `documentEdit` columns have no comment: `documentEditSchema` is where these keys are defined.
   3. The save refuses an added built-in block and an order with an unknown or repeated id (`validateDocumentEdit`).
7. In `packages/documents/AGENTS.md`, change the "Block-driven document" term: a company, or one document's edit, can reorder, hide and edit the blocks.

**Verify:**

```bash
pnpm --filter @carbon/content test
git grep -n "settings.order\|settings.added\|headerOptions" -- packages/documents/docs/document-template-customizer.md
# Expected: the content tests pass; git grep shows the new lines
```

**Out of scope:** a changelog entry. `.ai/specs/2026-11-04-per-document-edits.md`: it records the earlier design.

---

## Task 10: Add the translations for the new UI strings

**Depends on:** 5–7
**Files:**

- Modify: `packages/locale/locales/{en,es,de,it,ja,zh,fr,pl,pt,ru,hi,tr,ko}/erp.po`

The 3 new msgids are "Company details", "Show on this document" and "This document cannot print this layout.". "Logo", "Title" and "Remove block" are in the catalogs already.

**Steps:**

1. Copy the 13 `erp.po` files to `/tmp/po-base/<locale>/erp.po`. The branch already changes these files, so never revert them with git.
2. Check each string against the glossary from the repo root: `node .claude/skills/translate/scripts/glossary-lookup.mjs --scan "<string>" --locale <locale>`. If it names an approved term, use that term.
3. Insert each entry by hand, in the position shown, in all 13 files. For `en`, `msgstr` equals `msgid`.

   | msgid | Insert after the entry |
   |---|---|
   | `Company details` | `msgid "Company default updated"` |
   | `Show on this document` | `msgid "Show more"` |
   | `This document cannot print this layout.` | `msgid "This department has no work centers at this location. Pick another department or location."` |

4. Use these translations, unless step 2 named another term:

   | Locale | Company details | Show on this document | This document cannot print this layout. |
   |---|---|---|---|
   | es | Datos de la empresa | Mostrar en este documento | Este documento no puede imprimir este diseño. |
   | de | Firmendaten | Auf diesem Dokument anzeigen | Dieses Dokument kann dieses Layout nicht drucken. |
   | it | Dati aziendali | Mostra in questo documento | Questo documento non può stampare questo layout. |
   | ja | 会社情報 | この文書に表示 | この文書ではこのレイアウトを印刷できません。 |
   | zh | 公司信息 | 在此文档中显示 | 此文档无法打印此布局。 |
   | fr | Coordonnées de l'entreprise | Afficher sur ce document | Ce document ne peut pas imprimer cette mise en page. |
   | pl | Dane firmy | Pokaż w tym dokumencie | Ten dokument nie może wydrukować tego układu. |
   | pt | Dados da empresa | Mostrar neste documento | Este documento não pode imprimir este layout. |
   | ru | Сведения о компании | Показывать в этом документе | Этот документ не может напечатать этот макет. |
   | hi | कंपनी विवरण | इस दस्तावेज़ पर दिखाएँ | यह दस्तावेज़ यह लेआउट प्रिंट नहीं कर सकता। |
   | tr | Şirket bilgileri | Bu belgede göster | Bu belge bu düzeni yazdıramaz. |
   | ko | 회사 정보 | 이 문서에 표시 | 이 문서는 이 레이아웃을 인쇄할 수 없습니다. |

5. Copy the 13 edited files to `/tmp/po-edited/<locale>/erp.po`.
6. Run `pnpm run lingui:extract`. Read the `erp` row of each locale in its table.
7. If Missing is above 0, run `node .claude/skills/translate/scripts/extract-missing.mjs` to list the msgids. If one of the 3 new msgids is listed, fix its entry and go back to step 5. If none is listed, record the count in the hand-off and continue.
8. Copy `/tmp/po-edited/` back over the 13 catalogs. This reverts the extract's churn.
9. Delete `.ai/scratch/translate/` if step 7 made it.

**Verify:**

```bash
for l in en es de it ja zh fr pl pt ru hi tr ko; do diff /tmp/po-base/$l/erp.po packages/locale/locales/$l/erp.po | grep -c '^>'; done
# Expected: 6 for each of the 13 locales (3 msgid and 3 msgstr lines), and step 6 showed Missing 0
```

**Out of scope:** the `mes.po` catalogs (the editor is ERP only). The `nl` folder (in no language list). The untranslated literals already in `BlockList.tsx`.

---

## Task 11: Final verification (main agent only)

**Depends on:** 1–10
**Files:** none (generated files only: `apps/erp/app/routes/api+/mcp+/lib/tool-manifest.digest.json` and the files `generate:mcp` writes)

**Steps:**

1. Warning: only the main agent runs this task. No subagent may run step 2 or step 3.
2. Run `pnpm exec turbo run typecheck --filter=erp`. Run it once.
3. Run `pnpm run generate:mcp`. It is needed: `saveDocumentTemplate` takes `documentSettingsSchema`, which gained `headerOptions`.
4. Run `pnpm exec turbo run typecheck --filter=@carbon/documents`.
5. Run `pnpm run test`.
6. Run `pnpm run lint`.
7. Run `pnpm db:migrate`, then `pnpm db:check:datasets`.
8. Run the integration command of Task 8 again.
9. If a step fails, fix the cause in the task that owns the file. Then run this task again from step 2.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm run generate:mcp
pnpm run test
pnpm db:check:datasets
# Expected: the typecheck passes; generate:mcp ends without an error; every test passes; the dataset check passes
```

**Out of scope:** the e2e suite. Run `pnpm --filter @carbon/tests e2e` before a PR, and put its result in the PR's Evidence.

---

## Task 12: Browser verification

**Depends on:** 11
**Files:** none

**Steps:**

1. Ask the user for permission to drive the browser. If they decline, skip this task and report it as not verified.
2. Load the `auth` skill with `test@carbon.ms`, then the `test` skill. Set `AGENT_BROWSER_SESSION` to a name of your own. The ERP runs at http://localhost:3000.
3. Criterion 1: open a draft sales invoice. In Edit document, add Rich Text, type "Thank you, pay by wire." and drag it above Line Items. Save. Download the PDF and see the sentence above the lines.
4. Criterion 2: open Edit document again and see the section in place. Click its Remove button, then Save. The PDF has no sentence.
5. Criterion 3: open a Reviewed Production Record version. Add Rich Text between Steps and Scrap. Drag Output above Materials. Select Header and switch off Logo. Save. The PDF shows "1. Output", "2. Materials", and the text with no number. If the company has no logo, switch off Company details instead, and record the Logo check as not shown.
6. Criterion 4: Confirm that version. In Settings → Document Templates → Production Record, hide Notes and save. The confirmed version's PDF does not change.
7. Criterion 5: Review again with a reason. The new version's editor shows the added section, the order and the header switch.
8. Criterion 6: click Reset to template. The added section, the order and the header switch are gone.
9. Criterion 7: in the page, run a `fetch` POST to `/api/document-edit/salesInvoice/<id>` with the invoice's blocks plus `{"id":"x","type":"recordMaterials","visible":true}` and `settings` `{}`. The response holds "Materials: cannot be added to one document". If the response cannot be read, record criterion 7 as proven by Task 1.
10. Criterion 8: download a purchase order, a sales invoice and a job traveler PDF. The company details print left aligned.

**Verify:**

```bash
# Browser check; record each criterion as pass or fail in the hand-off message.
# Expected: criteria 1 to 8 pass
```

**Out of scope:** criterion 9 (Tasks 1, 3, 8 and 11 prove it).
