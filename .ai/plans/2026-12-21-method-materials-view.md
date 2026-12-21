# Method materials view — implementation plan

**Spec:** .ai/specs/2026-12-21-method-materials-view.md
**Research:** .ai/research/method-materials-consumption.md
**Closest sibling:** the Where used tab of the method editor (`ui/MethodEditor/WhereUsed.tsx`, `where-used.ts`)
**Branch:** dane/adoring-ptolemy-x4l7gi

Paths below are relative to the repo root. `ME` means `apps/erp/app/modules/items/ui/MethodEditor`.

## Progress

- [x] Task 1: Add `materialConsumption` to `@carbon/lib`
- [x] Task 2: Add item tracking and loose kit to the method labels
- [x] Task 3: Read the lots and serials a job line consumed
- [x] Task 4: Hold kit points of use in the editor model
- [x] Task 5: Build the materials list as a pure function
- [x] Task 6: Add the Materials tab
- [x] Task 7: Show the consumption block in the part panel
- [x] Task 8: Edit kit points of use in the step panel
- [x] Task 9: Mark consumption on the Flow part chips
- [x] Task 10: Pin `materialConsumption` to the completion backflush
- [x] Task 11: Update the product docs and the module guide
- [x] Task 12: Translate, check, verify in the browser and commit

## Dependencies

- Tasks 1, 2, 3 and 4 are independent.
- Task 5 needs Tasks 1, 2, 3 and 4.
- Tasks 6, 7 and 9 need Task 5. Task 8 needs Task 4.
- Task 10 needs Task 1.
- Task 11 needs Tasks 6 to 9. Task 12 runs last.

---

## Task 1: Add `materialConsumption` to `@carbon/lib`

**Depends on:** none
**Files:**

- Create: `packages/lib/src/production/consumption.ts`
- Create: `packages/lib/src/production/consumption.test.ts`
- Modify: `packages/lib/package.json` — export `./production/consumption` if the package lists exports one by one.
- Copy from (precedent): `packages/lib/src/production/required-scans.ts`

**Steps:**

1. Run `pnpm --filter @carbon/checks license-headers` after you create each file.
2. Export this input type:

   ```ts
   export type ConsumptionLine = {
     itemType: string;               // methodMaterial.itemType
     methodType: string;             // "Purchase to Order" | "Pull from Inventory" | "Make to Order"
     itemTrackingType: string | null; // item.itemTrackingType; null reads as "Inventory"
     kit: boolean;                   // methodMaterial.kit
     storageUnitIds: string[];       // methodMaterial.storageUnitIds
     operationId: string | null;     // methodOperationId or jobOperationId
   };
   ```

3. Export the `MaterialConsumption` type exactly as the spec, §1, writes it.
4. Export `materialConsumption(line, firstOperationId: string | null): MaterialConsumption`.
5. Decide `consumption` in this order:
   1. `itemType` not in `["Material", "Part", "Consumable"]` gives `notIssued`.
   2. `methodType === "Make to Order"` gives `made`.
   3. Tracking `Serial` or `Batch` gives `scan`.
   4. Tracking `Non-Inventory` gives `noStock`.
   5. Anything else gives `backflush`.
6. Set `source`: `Make to Order` gives `{ type: "make", issuesPartsHere: kit }`. `Purchase to Order` gives `buy`. Else `pick`.
7. Set `at`: the line's `operationId` with `byDefault: false`. With none, use `firstOperationId` with `byDefault: true`. Use null when both are null.
8. Export the predicate `isBackflushed(line)`: true when `consumption.type` is `backflush` or `noStock`.
9. Write a comment above the function. Name `backflush_job_materials` (migration `20261202123102`) and `unissuedTrackedMaterials` as the code it must agree with.
10. Write 8 unit tests, one per row of the spec table "What the shop floor does today".

**Verify:**

```bash
pnpm --filter @carbon/lib exec vitest run src/production/consumption.test.ts
# Expected: 8 passed
pnpm exec turbo run typecheck --filter=@carbon/lib
# Expected: 1 successful
```

**Out of scope:** Do not change `planStepBackflush`, the SQL backflush or any MES code. Task 10 pins the SQL with a test.

## Task 2: Add item tracking and loose kit to the method labels

**Depends on:** none
**Files:**

- Modify: `apps/erp/app/modules/items/items.utils.ts` — `MethodLabels.items` entries get `itemTrackingType: string | null` and `looseKit: boolean`.
- Modify: `apps/erp/app/modules/items/items.service.ts` — the item label query near line 13555 selects `itemTrackingType` and `looseKit`. Fill both into `labels.items`. Search for every other `labels.items[...] =` write (lines near 13272 and 13675) and fill both there too.
- Modify: every test fixture that builds `labels.items` (`ME/*.test.ts`, `ME/state/*.test.ts`). Add `itemTrackingType: "Inventory", looseKit: false`.

**Steps:**

1. Run `grep -n "labels.items\[" apps/erp/app/modules/items/items.service.ts` to list every write.
2. Change each write so it sets the two new fields.
3. If `labels` feeds `buildMethodSnapshot` or a `contentHash`, STOP and report. Do not improvise.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items
# Expected: all files pass
```

**Out of scope:** Do not add the fields to `methodMaterial`. They stay on the item.

## Task 3: Read the lots and serials a job line consumed

**Depends on:** none
**Files:**

- Modify: `apps/erp/app/modules/items/items.utils.ts` — `MethodRecorded` gets `trackedIssued: Map<string, { readableId: string; quantity: number }[]>`, keyed by job material id.
- Modify: `apps/erp/app/modules/items/items.service.ts` — the function that returns `MethodRecorded` (near line 13730).
- Copy from (precedent): `issuedByJobMaterial` in `packages/lib/src/production/required-scans.ts:125`. It reads the `"Job Material"` key of `activityAttributes`.

**Steps:**

1. Find the tables that record a scan into a job material: `grep -rn "Job Material" apps/mes/app/services packages/database/supabase/migrations | head`.
2. Add one query to the existing `Promise.all`. It reads the consumed tracked entities where `activityAttributes->>'Job Material'` is any of the job's material ids.
3. Scope the query by `companyId`.
4. Join the tracked entity for its readable id (serial number or batch number).
5. Group the rows by job material id into `trackedIssued`.
6. If the scan tables do not store the job material id, STOP and report.

**Verify:**

```bash
packages/dev/bin/heavy-lock pnpm exec turbo run typecheck --filter=erp   # main agent only
# Expected: 2 successful
```

**Out of scope:** No query in a loop. No change to the MES issue code.

## Task 4: Hold kit points of use in the editor model

**Depends on:** none
**Files:**

- Modify: `ME/state/model.ts`
- Modify: `ME/state/model.test.ts`
- Modify: `ME/where-used.ts` — read the model's points of use, not `head.materialUses`.
- Copy from (precedent): the `materialStep` links in `model.ts` (`links`, `baseLinks`, `linkStep` at line 853, `unlinkStep` at line 875, the link loop in `toChangeset` near line 1100, `loadLink` near line 1196).

**Steps:**

1. Add `uses: Map<RowKey, readonly KitUse[]>` and `baseUses` to `MethodModel`, keyed by step.
2. Define `KitUse = { kit: RowKey; itemId: string; quantity: number }`. `kit` is the kit line's material row key.
3. Fill both from `doc.materialUses` in `buildModel`.
4. Add `addKitUse(m, step, use)`, `removeKitUse(m, step, kit, itemId)` and `setKitUseQuantity(m, step, kit, itemId, quantity)`. Each returns a `Command` through `Recorder`, as `linkStep` does.
5. In `toChangeset`, emit `materialUse` create, update and delete changes. Use the shape the commit engine reads at `items.utils.ts:1885`: `fields: { kitMaterial: ref(kit), itemId, quantity }`, `parent: ref(step)`. Use the lineage id `${kitLineage}:${itemId}:${stepLineage}`, as `items.utils.ts:1044` builds it.
6. In `loadModel`, apply a saved draft's `materialUse` changes.
7. Export the pure check `kitUseRefusals(m, step)`. It returns the codes `use_not_in_kit`, `use_upstream` and `use_over_quantity`, with the rules of `items.utils.ts:2391-2431`.
8. Count a points-of-use change in `countChanges` and in change size as the commit engine sizes it. Check `items.utils.ts` for the size of a `materialUse` change.
9. Write tests: add, change the quantity, remove, undo, a draft that reloads, and each refusal.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor
# Expected: all pass
```

**Out of scope:** No UI in this task.

## Task 5: Build the materials list as a pure function

**Depends on:** 1, 2, 3, 4
**Files:**

- Create: `ME/materials-list.ts`
- Create: `ME/materials-list.test.ts`
- Copy from (precedent): `ME/where-used.ts` and `ME/where-used.test.ts`

**Steps:**

1. Export `buildMaterialsList(model, head, recorded?)`. It returns groups in routing order.
2. Give each group `{ operation: RowKey | null; label: string | null; name: string | null; byDefault: boolean; rows: MaterialRow[] }`. Take labels from `operationLabels(model)`.
3. Give each `MaterialRow` these fields: `key`, `itemId`, `quantity`, `unit`, `consumption` (from Task 1), `steps` (`{ step, number, quantity }[]`), `kitParts`, `issued`.
4. Fill `kitParts` for a kit line: each part of `head.kitContents`, its points of use from Task 4, and `unplaced`. `unplaced` is the quantity per kit less the sum of its uses.
5. Fill `issued` on a job only: `recorded.materialIssued` and `recorded.trackedIssued` from Task 3.
6. Put a line with no operation in the group of the first operation, with `byDefault` true on its consumption.
7. Leave out deleted rows (`isGone`) and invisible lines (`isOff`). Mark invisible lines `off: true` and keep them, if `where-used.ts` keeps them.
8. Write tests with the FS-1000 shape: 6 lines, a kit with 2 uses, a line with no operation, and a job with issue data.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/materials-list.test.ts
# Expected: all pass
```

**Out of scope:** No React in this file.

## Task 6: Add the Materials tab

**Depends on:** 5
**Files:**

- Create: `ME/MaterialsView.tsx`
- Modify: `ME/MethodTree.tsx` — near lines 126 and 799: add the view `materials`. Render `MaterialsView`. Map `?view=where-used` to `materials` with Grid selected.
- Modify: `ME/WhereUsed.tsx` — no change of behavior. `MaterialsView` renders it as Grid.
- Copy from (precedent): `ME/WhereUsed.tsx` for the pane frame and the URL view. Copy the row look from the part rows in `ME/MethodTree.tsx`.

**Steps:**

1. Rename the tab label "Where used" to "Materials".
2. Add a `List | Grid` toggle in the tab header. Use the same `ToggleGroup` the tab bar uses. Keep the choice in the URL as `?materials=grid`.
3. Render each group with the operation chip (`Op 1a`) and name, as the tree does.
4. Render the 6 columns of the spec, §3. Put the columns in a container query grid (`@container`, `@md:`), not viewport breakpoints.
5. Render a kit row as a disclosure. List its parts with "→ Op {label} · {step name}" and the unplaced line.
6. On a job, add the Issued column: "{issued} of {required} {unit}". List lots or serials below it.
7. Selecting a row selects the material in the editor (`?node=`), as the tree does.
8. Write every string with Lingui.

**Verify:**

```bash
packages/dev/bin/heavy-lock pnpm exec turbo run typecheck --filter=erp   # main agent only
# Expected: 2 successful
```

Then load FS-1000 at `?view=materials`. Expected: 6 parts under Op 1a, Op 2, Op 3 and Op 4.

**Out of scope:** Do not delete `where-used.ts`. Grid still uses it.

## Task 7: Show the consumption block in the part panel

**Depends on:** 5
**Files:**

- Modify: `ME/InspectorRows.tsx` — `PartFields` at line 379.
- Copy from (precedent): the property rows of `OperationFields` in the same file, and `Section` in `ME/InspectorForm.tsx`.

**Steps:**

1. Add a `Section` at the top of `PartFields`. Show Source, Tracking and Consumed as property rows.
2. Under Consumed, show the sentence of the spec, §2.
3. Rename the label "Method type" to "Source". Keep its values.
4. Rename the label "Kit" to "Issue its parts into this job". Show it only when `methodType` is `Make to Order`.
5. If the item's `looseKit` is true, show a muted line "Loose kit: a tote of parts".
6. Update the e2e helper if it finds a field by the label "Method type" or "Kit": `grep -rn "Method type\|\"Kit\"" tests/e2e`.

**Verify:** select FS-2002 on FS-1000. Expected: "Backflush at Op 2" and the 3-sentence explanation.

**Out of scope:** No new editable field.

## Task 8: Edit kit points of use in the step panel

**Depends on:** 4
**Files:**

- Modify: `ME/InspectorStep.tsx` — add the section "Kit parts used here" after "Tools and parts" (line 143).
- Copy from (precedent): `StepLinks` at line 278 of the same file.

**Steps:**

1. List the step's points of use: part, kit, quantity, and a remove button.
2. Add "Add" with a two-level picker. First pick a kit supplied at or before this step's operation. Then pick a part from that kit's contents.
3. Edit the quantity with the same number control `StepLinks` uses.
4. Show each code of `kitUseRefusals` inline, under the row it names.
5. Disable the controls when the method is locked, as `StepLinks` does.

**Verify:** add FS-2004 ×1 at an Op 3 step on FS-1000. Review and save. Expected: the review lists the point of use, and the Materials tab shows it.

**Out of scope:** Points of use still move no stock.

## Task 9: Mark consumption on the Flow part chips

**Depends on:** 5
**Files:**

- Modify: `ME/flow-input.ts` — each part gets `consumption` from Task 1.
- Modify: `ME/MethodFlowNodes.tsx` — the part chips near line 340.
- Modify: `ME/flow-layout.ts`, `ME/MethodFlow.tsx`, `ME/MethodFlowEdges.tsx` — a dotted edge kind `use`, from a kit's box to each later box that holds a point of use.
- Modify: `ME/flow-layout.test.ts`

**Steps:**

1. Add one icon per consumption: `LuScanLine` scan, `LuArrowDownToLine` backflush, `LuFactory` made, `LuMinus` noStock and notIssued.
2. Give each icon a tooltip with the label of the spec, §2.
3. Draw a `use` edge with the dotted style of `exit`. Give it no label. Route it with xyflow's step path.
4. Add one layout test: a kit at op 10 with a point of use at op 30 gives one `use` edge.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/flow-layout.test.ts
# Expected: all pass
```

**Out of scope:** No material lanes.

## Task 10: Pin `materialConsumption` to the completion backflush

**Depends on:** 1
**Files:**

- Create: `tests/integration/production/material-consumption.test.ts`
- Copy from (precedent): the nearest job completion test. Find it with `grep -rln "backflush_job_materials\|completeJob" tests/integration | head`.

**Steps:**

1. Make a job with 5 lines: a Part, a Make to Order part, a Batch part, a Non-Inventory part and a Tool.
2. Complete the job.
3. For each line, compare `quantityIssued > 0` with `isBackflushed` from Task 1.
4. Expect the Batch line unissued, since nobody scanned it.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/production/material-consumption.test.ts
# Expected: 1 file passed
```

**Out of scope:** Do not change the SQL function.

## Task 11: Update the product docs and the module guide

**Depends on:** 6, 7, 8, 9
**Files:**

- Modify: `docs/content/docs/reference/methods.mdx` — replace the Where used text with the Materials tab. Add the 5 consumption labels.
- Modify: `apps/erp/app/modules/items/AGENTS.md` — name `materials-list.ts` and `consumption.ts`, if the guide lists editor files.

**Steps:**

1. Run `grep -rn "Where used" docs/content apps/erp/app/modules/items/AGENTS.md apps/erp/app/modules/items/docs`.
2. Change each hit that names the tab.

**Verify:** `grep -rn "Where used" docs/content` prints nothing that names the tab.

**Out of scope:** No changelog entry.

## Task 12: Translate, check, verify in the browser and commit

**Depends on:** all
**Steps:**

1. Run the `erp` typecheck: `packages/dev/bin/heavy-lock pnpm exec turbo run typecheck --filter=erp`.
2. Run `cd apps/erp && pnpm exec vitest run app/modules/items`.
3. Run `pnpm --filter @carbon/checks exec vitest run src/run.test.ts`.
4. Run `pnpm --filter @carbon/tests e2e items/`.
5. Run `/translate`.
6. In the browser, check every acceptance criterion of the spec on FS-1000, on its Draft and on a job.
7. Commit with `/check-and-commit`, then push.

**Verify:** each command prints its pass line. Each acceptance criterion box in the spec is ticked.
