# Method materials view: show how each part is used

> Status: draft
> Author: Dane Albaugh
> Date: 2026-12-21

## TLDR

The method editor shows where a part sits. It does not show what happens to the part. Phase 1 makes that visible and changes no shop-floor behavior. One pure function, `materialConsumption`, derives three facts for each material line: its source, its tracking and its consumption. A **Materials** tab replaces the **Where used** tab. It lists each part under the operation that consumes it, with the steps that use it. A kit shows where it is supplied and which later steps use its parts. On a job, each line also shows the quantity issued and the lots and serials consumed. The editor can now set the points of use of kit parts. The part panel replaces the one **Kit** checkbox with two named settings. The Flow view marks each part chip with its consumption. Phase 2 (consumption across operations, per-part kit issue) gets its own spec after phase 1 ships.

Research: `.ai/research/method-materials-consumption.md`. Prior specs: `.ai/specs/2026-12-09-methods-editor-redesign.md` (supply point and point of use, §7) and `.ai/specs/2026-12-10-method-flow-view.md` (part chips on the left side of a box).

## Overview diagram

```mermaid
flowchart LR
    L["Material line"] --> F["materialConsumption"]:::new
    I["Item tracking and type"] --> F
    F --> S["Source"]:::new
    F --> T["Tracking"]:::new
    F --> C["Consumption and where"]:::new
    C --> M["Materials tab"]:::new
    C --> P["Part panel"]:::hot
    C --> FL["Flow part chips"]:::hot
    J["Job issue data"] --> M
    classDef hot stroke-width:3px
    classDef new stroke-dasharray:4 3
```

## Problem Statement

An engineer cannot answer 5 questions from the method editor:

1. **How is this part consumed?** The answer follows from `methodType`, `item.itemTrackingType` and `itemType`. The editor shows none of them as a consumption.
2. **Where is it consumed?** A part with no operation goes to the first operation. Nothing on screen says so.
3. **Is it tracked?** Lot and serial tracking live on the item. The part row does not show them.
4. **What happens to a kit?** A kit is supplied at one operation. Its parts can have points of use at later steps (`methodMaterialUse`). The editor cannot set them. It shows them only in the Where used grid.
5. **What does "Kit" mean here?** One checkbox reads "Kit". `methodMaterial.kit` means "issue the made kit's parts into this job". `item.looseKit` means a tote of loose parts. The checkbox mixes the two.

The FS-1000 demo method shows the gap. Op 1b "Kit bearing, weights and finger caps" has no parts. The finger cap kit FS-1200 is supplied at Op 3. Its two parts have points of use at Op 3 steps. Nothing on screen connects them.

### What the shop floor does today

The function `materialConsumption` must give the same answer as this table. Each row names the code that decides it.

| Line | What the floor does | Code |
| --- | --- | --- |
| Item `Serial` or `Batch` | The operator scans the lot or serial at the line's operation. The operation cannot record output until the scan. | `unissuedTrackedMaterials`, `packages/lib/src/production/required-scans.ts:25` |
| `Make to Order` | Never issued from stock. Its own make method produces it in the job. | `backflush_job_materials` filter, `methodType != 'Make to Order'` |
| `Make to Order` with `kit` true | Its child materials are issued into this job at the kit line's operation. | `isKitComponent`, `operations.service.ts:1645` |
| Item `Non-Inventory` | Marked issued. No stock moves and no ledger row is written. | `backflush_job_materials`, migration `20261202123102`, line 270 |
| `itemType` not Material, Part or Consumable | Never issued. | `backflush_job_materials` filter |
| Untracked, with an operation | Backflushed at that operation. It draws stock for each unit the operation records (`issueJobOperationMaterials`). If a step links the line, recording that step draws its share first (`planStepBackflush`). Job completion draws what is left. | `inventory.service.ts:30849`, `step-backflush.ts:52`, `backflush_job_materials` |
| Untracked, no operation | Backflushed at the first open operation of its make method, by the same rules. | `firstOpenOperationIds`, `required-scans.ts:75`; `ownsLooseMaterial` |
| Kit part with a point of use | Issued with its kit at the kit's operation. The point of use changes only what the MES shows and where the part can be scrapped. | `operations.service.ts:1639` |

## Proposed Solution

### 1. One function derives the facts

`materialConsumption` is a pure function in `packages/lib/src/production/consumption.ts`. It takes one material line and its item. It returns this shape:

```ts
type MaterialConsumption = {
  source:
    | { type: "pick"; storageUnitIds: string[] }
    | { type: "buy" }
    | { type: "make"; issuesPartsHere: boolean };
  tracking: "Serial" | "Batch" | "Inventory" | "Non-Inventory";
  consumption:
    | { type: "scan" }
    | { type: "backflush" }
    | { type: "made" }
    | { type: "noStock" }
    | { type: "notIssued" };
  /** The operation that consumes it; `byDefault` when the line names none. */
  at: { operationId: string; byDefault: boolean } | null;
};
```

`planStepBackflush` and `unissuedTrackedMaterials` call the same predicates, so the editor and the floor cannot disagree. The SQL completion backflush cannot call TypeScript. An integration test therefore completes a job and compares each line's issue with the function's answer.

### 2. Consumption words

The research found that each ERP names a consumption mode per line (Oracle supply types, Dynamics 365 flushing principle). Carbon uses these words. They are derived; the user cannot set them in phase 1.

| `consumption` | Label | Sentence in the part panel |
| --- | --- | --- |
| `scan` | Scan at Op {n} | The operator scans the {lot or serial} at Op {n}. Op {n} records no output until then. |
| `backflush` | Backflush at Op {n} | Carbon draws stock as Op {n} records units. A linked step draws its share when it is recorded. Job completion draws what is left. |
| `made` | Made in this job | Its own method makes it in this job. No stock is drawn. |
| `noStock` | No stock movement | Non-Inventory: Carbon marks it issued and moves no stock. |
| `notIssued` | Not issued | A {itemType} is not issued to a job. |

If `at.byDefault` is true, the label adds "(first operation, none set)". The existing `part-no-operation` flow warning stays.

### 3. The Materials tab

The Materials tab replaces the Where used tab of the list pane. It keeps the Where used grid as a **Grid** toggle inside the tab.

The default **List** groups parts by the operation that consumes them, in routing order. Operations that run together keep their labels (Op 1a, Op 1b). A line with no operation is listed last under the first operation that is on, and its Consumed label adds "(first operation, none set)".

Each part row shows 6 columns:

| Column | Content |
| --- | --- |
| Part | Readable ID and name |
| Quantity | Quantity per parent and unit of measure |
| Source | Pick from {Pull From bin}, Pick from stock when no bin is set, Buy to order, or Made in this job |
| Tracking | Badge: Serial, Batch, or none. Non-Inventory shows "Non-Inventory". |
| Consumed | The label from §2 |
| Used at | The linked steps, each with its share: "Step 2 ×3" |

A kit row expands. Each kit part shows its points of use: "FS-2004 ×1 → Op 3 · Press top finger cap". If the points of use add up to less than the quantity per kit, a last line reads "1 not placed: issued with the kit, used at no step". This line makes a kit that passes through visible.

A **Make to Order** row links to its own method's flow, as the Flow view does today.

On a job, each row adds **Issued**: "2 of 3 EA". A tracked line also lists the lots or serials consumed. The tab reads job data and posts nothing.

### 4. The part panel

1. The panel shows the three facts from §1 as one block, above the fields: source, tracking and the consumption sentence.
2. The **Kit** checkbox becomes "Issue its parts into this job". It shows only on a Make to Order line, as today.
3. A line whose item is a loose kit shows the label "Loose kit: a tote of parts" from the item. No setting changes it here.
4. The raw **Method type** select keeps its values. Its label becomes **Source**.

### 5. Points of use for kit parts

The step panel gets a section "Kit parts used here". It lists the step's points of use. **Add** opens a picker of the kits supplied at or before this step's operation, then the parts of the chosen kit. Each point of use has a quantity.

The editor model gets `materialUse` rows as a link type, beside `materialStep` and `toolStep`. The commit engine already accepts `materialUse` changes and enforces 3 rules: `use_not_in_kit`, `use_upstream` and `use_over_quantity`. The editor checks the same rules before save, so the user sees a refusal at once.

### 6. The Flow view

1. Each part chip on a box gets a small mark for its `consumption`: a scan icon, a draw icon, a make icon or a dash.
2. A kit chip draws a thin dotted line from its box to each later box that holds a point of use of its parts.
3. A Make to Order chip keeps its "Open flow" link.

### Design Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Scope of phase 1 | Show the facts. No change to how the floor consumes material. | User decision. A clear view first shows what phase 2 must change. |
| Where the view lives | A Materials tab replaces Where used. The grid stays as a toggle. | User decision. One place answers every material question. |
| Source of truth | One pure function shared with the step backflush and the scan check. An integration test pins it to the SQL completion backflush. | The research warns against more than one place that decides the mode. |
| Consumption words | Scan at, Backflush at, Made in this job, No stock movement, Not issued | Research vocabulary, fitted to the five cases Carbon has. "Backflush" is the glossary term. |
| Line with no operation | Show "(first operation, none set)" and keep the flow warning. Saving and release do not change. | User decision. Blocking release changes behavior and belongs in phase 2. |
| Kit points of use | Editable in the step panel. Still display only for stock. | User decision. The table and the commit rules exist. Only the editor was missing. |
| Kit naming | "Issue its parts into this job" for `methodMaterial.kit`. "Loose kit: a tote of parts" for `item.looseKit`. | User decision. Each name says what happens on the floor. |
| Job actuals | On a job, show issued against required and the lots and serials consumed. Read only. | User decision. The job already stores both. |
| Flow view | Consumption marks on part chips, and a dotted line from a kit to its points of use. No material lanes. | User decision. The research found no tool with material lanes. |
| 1. Multi-tenancy | No new table. | Phase 1 reads existing rows. `methodMaterialUse` already has `companyId`. |
| 2. Service shape | The job read of issue data is a building block in `items.service.ts` that takes `db`. It returns `{data, error}` through the existing method document read. | `conventions-services`. |
| 3. RLS | No new table or policy. | Nothing new is stored. |
| 4. Permissions | Unchanged: item `parts` Edit, quote `sales` Edit, job `production` Edit. | The same pages guard the method editor today. |
| 5. Form pattern | The panels keep `useRowForm` and the draft. No new route form. | Edits go into the draft and the commit, as today. |
| 6. Module layout | `consumption.ts` in `packages/lib/src/production`. Editor files in `ui/MethodEditor`. | `@carbon/lib` already holds `step-backflush.ts` and `required-scans.ts`. |
| 7. Backward compatibility | No schema, operation, route or event changes. The `?view=where-used` URL opens the Materials tab on Grid. | Old links keep working. |

## Data Model Changes

None. Phase 1 reads these existing columns:

| Table | Columns |
| --- | --- |
| `methodMaterial` and the quote and job copies | `methodType`, `itemType`, `methodOperationId`, `kit`, `storageUnitIds`, `materialMakeMethodId` |
| `item` | `itemTrackingType`, `looseKit` |
| `methodMaterialStep` | `quantity` |
| `methodMaterialUse` | `kitMaterialId`, `itemId`, `methodOperationStepId`, `quantity` |
| `jobMaterial` | `estimatedQuantity`, `quantityIssued` |
| tracked entity consumption of a job line | read with `issuedByJobMaterial`, `required-scans.ts:125` |

## API / Service Changes

| Change | Where |
| --- | --- |
| New pure `materialConsumption` and its predicates | `packages/lib/src/production/consumption.ts` |
| `planStepBackflush` and `unissuedTrackedMaterials` call the shared predicates | `step-backflush.ts`, `required-scans.ts` |
| `MethodDocument` labels get each item's `itemTrackingType` and `looseKit` | `items.utils.ts`, `items.service.ts` |
| The job-root document gets `issued` per material line: quantity issued and the tracked entities consumed | `items.service.ts`, one query per document, no query in a loop |
| The editor model gets `materialUse` links with create, update and delete | `ui/MethodEditor/state/model.ts` |

No operation changes its contract. `generate:mcp` must still pass.

## Closest Sibling

The **Where used** tab of the same editor: `ui/MethodEditor/WhereUsed.tsx` and `where-used.ts`. The Materials tab copies its place in the list pane, its URL parameter and its reading of the model. It differs in 2 ways, each a Design Decision above: it lists by consumption, not as a grid, and it shows job issue data.

The part panel copies the existing Part section in `InspectorRows.tsx`. The "Kit parts used here" section copies the step panel's tool and part links in `InspectorStep.tsx`.

## UI Changes

Archetype: the document workspace (`carbon-design`, `page-archetypes.md`), the same as the method editor.

### Materials tab, List (FS-1000 v2.0.0 Draft)

```
 Operations   Materials   Flow                                   [ List | Grid ]
 ─────────────────────────────────────────────────────────────────────────────
 Op 1a  Deburr and clean body by hand
   FS-1100  Body, machined        1 EA   Made in this job      —      Made in this job      Step 1
 Op 2   Press bearing and weights on the arbor
   FS-3001  Retaining compound    1 EA   Pick from stock      —      Backflush at Op 2     Step 1
   FS-2002  Bearing, 608-2RS      1 EA   Pick from stock      —      Backflush at Op 2     Step 2
   FS-2003  Weight, brass 22 mm   3 EA   Pick from stock      —      Backflush at Op 2     Step 3 ×3
 Op 3   Fit finger caps and spin test
 ▾ FS-1200  Finger cap kit        1 EA   Made in this job      —      Made in this job
     FS-2004 ×1  → Op 3 · Press top finger cap
     FS-2005 ×1  → Op 3 · Press bottom finger cap
 Op 4   Inspect and pack
   FS-3002  Box and label         1 EA   Pick from stock      —      Backflush at Op 4     Step 2
```

### Part panel, consumption block

```
 FS-2002 · Bearing, 608-2RS
 ┌──────────────────────────────────────────────────────────┐
 │ Source     Pick from stock                               │
 │ Tracking   None                                          │
 │ Consumed   Backflush at Op 2                             │
 │            Carbon draws stock as Op 2 records units.     │
 │            Step 2 draws its share when it is recorded.   │
 │            Job completion draws what is left.            │
 └──────────────────────────────────────────────────────────┘
```

### Job: Materials tab adds Issued

```
   FS-2003  Weight, brass 22 mm   3 EA   …   Backflush at Op 2   Step 3 ×3   Issued 6 of 9 EA
   SN-0420  Controller (Serial)   1 EA   …   Scan at Op 4                    Issued 1 of 1 · S/N 0042
```

## Acceptance Criteria

- [ ] For each of the 8 cases in "What the shop floor does today", a unit test gives `materialConsumption` that line and checks the label.
- [ ] An integration test completes a job with one line of each case. Each line's issue matches `materialConsumption`.
- [ ] On FS-1000, the Materials tab lists 6 parts under Op 1a, Op 2, Op 3 and Op 4. FS-1200 expands to 2 points of use at Op 3.
- [ ] A line with no operation reads "Backflush at Op 1a (first operation, none set)". The flow shows the `part-no-operation` warning.
- [ ] `?view=where-used` opens the Materials tab with Grid selected.
- [ ] In the step panel, the user adds a point of use for FS-2004 at an Op 3 step, saves, and the Materials tab shows it.
- [ ] A point of use that breaks `use_over_quantity` shows the refusal before save.
- [ ] On a job with 6 of 9 units issued, the line reads "Issued 6 of 9 EA".
- [ ] On a job, a Serial line lists the serial numbers consumed.
- [ ] The part panel shows "Issue its parts into this job" on a Make to Order line, and no "Kit" label.
- [ ] Each Flow part chip shows its consumption mark. FS-1200 draws a dotted line to each box with a point of use.
- [ ] The e2e tests for `items/` pass, and every new string is translated.

## Risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| The SQL completion backflush and `materialConsumption` drift apart. | High | The integration test fails when they disagree. A comment in each names the other. |
| A long BOM makes the List tall. | Medium | Groups collapse. The Grid toggle stays for a dense view. |
| Users read a point of use as "issued here". | Medium | The kit row says "issued with the kit". The point-of-use line says "used at". |
| The job read adds a slow query. | Low | One query per document, keyed by job, with no query in a loop. |

## Open Questions

> HARD STOP: Do not proceed with implementation until these are answered.

- [x] How far does phase 1 go? — **Answer:** Show the facts only. No change to how the floor consumes material. Phase 2 gets its own spec.
- [x] Spec first or build directly? — **Answer:** Spec with mockups first.
- [x] Where does the view live? — **Answer:** A Materials tab replaces Where used. The grid stays as a toggle inside it.
- [x] How does phase 1 show a line with no operation? — **Answer:** The label adds "(first operation, none set)" and the flow warning stays. Release does not change.
- [x] Does phase 1 edit kit points of use? — **Answer:** Yes, in the step panel. Stock still moves with the kit.
- [x] Does the view show job actuals? — **Answer:** Yes, on a job: issued against required, and the lots and serials consumed. Read only.
- [x] What are the two kit settings called? — **Answer:** "Issue its parts into this job" and "Loose kit: a tote of parts".
- [x] How does the Flow view show materials? — **Answer:** Consumption marks on part chips and a dotted line from a kit to its points of use. No material lanes.

## Changelog

- 2026-12-21: Created after the open questions were answered.
- 2026-12-21: Built. A line with no operation is listed under the first operation, not in its own group.
- 2026-12-21: The method document labels each line's bins by name, so the tab and the panel read "Pick from {bin}". A Make to Order row opens its own method's flow.
- 2026-12-21: The List moved into the Operations tree, at the user's request: one screen. Each part row shows its source, tracking and consumption; a kit opens to its parts; a step lists the kit parts it takes. The Materials tab keeps only the grid.
