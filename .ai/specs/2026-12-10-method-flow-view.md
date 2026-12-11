# Method flow view

> Status: in-progress
> Author: Dane Albaugh (drafted with Claude)
> Date: 2026-12-10
> Research: `.ai/research/2026-12-10-method-flow-view.md`
> Builds on: `.ai/specs/2026-11-10-conditional-corrections.md`, `.ai/specs/2026-12-09-methods-editor-redesign.md`

## TLDR

The method editor gets a third view of its list pane: the **Flow view** (`?view=flow`). It draws the routing left to right. Each box is one operation. `With Previous` operations share a column as a parallel lane. A decision point follows each step whose results map to a correction. The correction runs in a lane below the main line. Its arrow goes back to re-inspect, or on to the next operation. Past its attempt limit, an exit goes to Scrap or a quality issue. An Inspection operation also shows a dotted reject exit for rework that the floor chooses. Each box shows parts on the left, steps on top, work center and tools on the bottom, and the part out on the right. These are the IDEF0 sides, in Carbon's words. On a job, the view also marks the rework that ran. Phase 2 adds advisory warnings on the boxes. Phase 3 draws draft and change-request changes on the flow. The view is read-only. Editing corrections in the new editor gets its own spec.

## Overview diagram

```mermaid
flowchart LR
    C["Corrections and triggers"]:::new --> D["Method document"]:::hot
    R["Rework that ran, job only"]:::new --> D
    D --> S["Editor store"]
    S --> L["layoutMethodFlow"]:::new
    L --> F["Flow view, view=flow"]:::new
    S --> W["Flow warnings, phase 2"]:::new
    W --> F
    S --> M["Change marks, phase 3"]:::new
    M --> F
    F -->|"click a box"| I["Inspector, selected row"]
    F -->|"open a Make part"| K["Sub-assembly flow"]:::new
    classDef hot stroke-width:3px
    classDef new stroke-dasharray:4 3
```

## Problem Statement

The method editor shows a routing as a list of operations and steps. A list cannot show 4 things that the method already holds:

1. **Parallel work.** `operationOrder = 'With Previous'` runs an operation alongside the one before. The list shows it as one more row.
2. **Conditional rework.** A correction (`methodCorrection`) runs only for units whose step result maps to it (`methodCorrectionTrigger`). The new editor does not load corrections at all. Only the old Bill of Process page (`MethodCorrections.tsx`) shows them.
3. **Where a unit goes after a failure.** A correction returns to re-inspect or continues, with an optional attempt limit (`maxAttempts`). An Inspection operation can reject units into rework or scrap on the floor. Nothing in the editor shows either path.
4. **What happened on a job.** Rework operations are `jobOperation` rows with a `reworkId`. The job's method document does not read `reworkId`, so they look like planned operations.

A planner who reviews a method cannot see the routing's branches and loops. An approver of a change request cannot see that a change adds a branch.

## Proposed Solution

### 1. The view

The list pane gets a third view beside the list and the shop floor preview. `?view=flow` holds it in the URL, as `?view=where-used` does (`useListView` in `MethodTree.tsx`). The inspector stays beside the pane. A click on a box selects that operation (`?node=`), and the inspector shows it. A click on a step chip in a box selects the step. The view pans and zooms. It has a "Fit" button. The pane resize handle makes it wider.

The view reads the editor store. A draft edit in the list or the inspector shows on the flow at once.

### 2. The main line

`layoutMethodFlow` (a pure function in `MethodEditor/flow-layout.ts`) places the boxes. It groups operations as the job runs them (`operationGroups`):

1. An operation that is `After Previous`, or first, starts a group.
2. A `With Previous` operation joins the group before it.
3. Each group is one column. Its operations stack in the column, in `order`.
4. Each operation of a group waits for every operation of the group before it.
5. If a group has more than 1 operation, its arrows go through a join point (a small "&" dot). The join point stops 2 groups of 3 from drawing 9 arrows.

### 3. The box

Each box shows the operation in its 4 sides, in Carbon's words:

| Side | IDEF0 role | Content |
|---|---|---|
| Header | Function | Op number, description, operation type icon, process |
| Left | Inputs | Parts issued at the operation, as chips with quantity. A Make part has an "Open flow" link. |
| Top | Controls | Step count by type, parameter count, inspection plan or procedure name |
| Bottom | Mechanisms | Work center, or supplier process for Outside Processing; tool count; labor and machine times |
| Right | Outputs | The arrow to the next column |

An Outside Processing box shows the supplier process and a "sent out" mark on its arrows in and out.

### 4. Decision points and corrections

1. A step with at least 1 `methodCorrectionTrigger` gets a decision point (a diamond) after its operation's box.
2. The decision point has 1 arrow for each mapped result. The label is the list value, "Below minimum" or "Above maximum". The arrow goes to the correction's lane.
3. An arrow labelled "Other results" goes on to the next column.
4. A correction lane sits below the main line, under the first operation that triggers it. Its operations take columns by the same group rule as the main line.
5. The return arrow of a `Re-inspect` correction goes back to each triggering operation. Its label is "Re-inspect" and the limit: "max 3", or "no limit".
6. The return arrow of a `Continue` correction goes to the column after the triggering operation.
7. A correction with `maxAttempts` gets a dotted exit from its decision point to a "Scrap or quality issue" end node. The label is "after 3 attempts".
8. A correction that no trigger names sits at the end of the lane, with no arrow in.

A make method reads its corrections from `methodCorrection`, `methodCorrectionTrigger` and the method rows with `methodCorrectionId`. A job reads its snapshot from `jobCorrection.definition` and `jobCorrectionTrigger`. A quote has no corrections: quotes do not copy them.

### 5. Inspection operations

An Inspection operation gets a dotted "Reject or Partial" exit. It goes to an end node: "Rework (chosen on the floor) or scrap". This path is drawn next to any mapped correction. It shows the run-time choice from `inspection-system.md`: the operator allocates rejected units to rework at an earlier operation or to scrap.

### 6. Rework that ran (job only)

The job document adds `rework`: one entry per `rework` row of the job level. An entry has its triggering operation (`triggeredAtJobOperationId`), target operation (`targetJobOperationId`), correction (`jobCorrectionId`), quantity and reason. The flow then:

1. Draws each operation with a `reworkId` in a rework lane, not on the main line.
2. Labels the lane with the correction name, or "Rework" and the reason when there is no correction.
3. Draws a solid arrow from the triggering operation to the lane, labelled with the quantity.

### 7. Sub-assemblies

A Make part's "Open flow" link opens the child method in the editor, with `?view=flow`:

| Root | Child method |
|---|---|
| Item method | `methodMaterial.materialMakeMethodId` |
| Job | the `jobMakeMethod` whose `parentMaterialId` is the part |
| Quote | the `quoteMakeMethod` whose `parentMaterialId` is the part |

The link carries the parent page in `?from=`. The child page shows a "Back" link to it. The editor loads 1 level per page, so the flow shows 1 level at a time.

### 8. Phase 2: warnings

`methodFlowWarnings` (a pure function in `MethodEditor/flow-warnings.ts`) returns warnings for each box. The box shows a warning icon. The view header shows a count. The review sheet shows the count too. A warning never blocks a save, a commit or an approval.

| Code | Rule |
|---|---|
| `unreachable-correction` | A correction that no trigger names |
| `unlimited-reinspect` | A `Re-inspect` correction with no `maxAttempts` |
| `no-work-center` | A Process, Assembly or Inspection operation with no `workCenterId` |
| `no-supplier-process` | An Outside Processing operation with no `operationSupplierProcessId` |
| `part-no-operation` | A part with no operation (the "No operation" column of Where Used) |
| `no-continuing-result` | A List step where every value maps to a correction, so no value continues the routing |

### 9. Phase 3: changes on the flow

1. A draft change marks its box the same way the list's `ChangeMark` marks a row: added, changed, moved or deleted.
2. A deleted operation shows as a ghost box at its old place.
3. The change request review (`ChangeRequestReview.tsx`) and the review sheet get a "Flow" tab. It draws the proposed method with the change marks. An approver sees a new branch as a new decision point.

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Notation | Carbon's own boxes and arrows. IDEF0 sides inside each box. An "&" join point for parallel groups. | User decision. No surveyed product uses IDEF0, IDEF3 or BPMN. IDEF0 does not model sequence, so it sets the box content only. |
| Box labels | Carbon words on the IDEF0 sides | User decision. Shop staff do not know "controls" and "mechanisms". |
| Where the view lives | A third view of the list pane, `?view=flow` | User decision. Copies `?view=shop-floor`. The inspector stays beside it. |
| Editing on the flow | None. The flow is read-only. | The list and inspector stay the one authoring surface (research pattern 1). A click on a box opens the row in the inspector. |
| Corrections in v1 | Read-only, from the method document | User decision. The rework branches show now. Editing stays on the Bill of Process page until the corrections editor spec. |
| Inspection with no correction | A dotted "Reject or Partial" exit to "Rework (chosen on the floor) or scrap" | User decision. An inspection that can fail must look like it can fail. |
| Job view | The plan, the correction snapshots and the rework that ran | User decision. Unit counts per box come later. |
| Sub-assemblies | Open the child method's own flow, 1 level per page | User decision. Follows SAP nested routings and Critical Manufacturing child flows. The editor already loads 1 level per document. |
| Warnings | Advisory only | User decision. A method in progress is often incomplete on purpose. |
| Spec scope | Flow view, warnings, changes on the flow. Editing corrections in the new editor is a separate spec. | User decision. The corrections spec owns that UI. |
| Layout | A pure function places columns and lanes. `@xyflow/react` draws them. No dagre. | The group rule fixes the columns, so a general graph layout adds nothing. A pure function has unit tests. `@xyflow/react` is already a dependency (`JobDag.tsx`). |
| Group rule | Move `correctionOperationGroups` from `production.service.ts` to `items.utils.ts` as `operationGroups`. `production.service.ts` imports it from there. | The browser cannot import a `.service.ts` file (`no-server-code-in-client`). One rule for the job, the correction and the flow. |
| Correction rows in the store | The store holds them as read-only data. Commits do not send them. | The commit engine already accepts a correction level. The corrections editor spec turns it on. |
| Multi-tenancy, RLS, forms | N/A: no new table, no form | The view reads the method document. |
| Service shape | `readMethodDocument` returns 3 more fields. No new service function. | One loader per page (editor redesign spec, section 8). |
| Permission | `getMethodDocument` keeps its rule (`methodRootRule("View", …)`) | Corrections and rework belong to the same method or job. |
| Module layout | New files in `items/ui/MethodEditor/`. Pure helpers beside them (`flow-input.ts`, `flow-layout.ts`, `flow-warnings.ts`), as `where-used.ts` is. | `module-files.md`. |
| Backward compatibility | `getMethodDocument` (an `@mcp read` operation) gets 3 new fields: `corrections`, `rework` (job only) and `childMethods`. No field changes or goes. | An added field breaks no caller. |

## Data Model Changes

None. The view reads existing tables: `methodCorrection`, `methodCorrectionTrigger`, `methodOperation.methodCorrectionId`, `methodMaterial.methodCorrectionId`, `jobCorrection`, `jobCorrectionTrigger`, `rework`, `jobOperation.reworkId`.

## API / Service Changes

| Change | File |
|---|---|
| `MethodDocument` gets `corrections`: each correction with its name, `returnTo`, `maxAttempts`, operations, steps, materials and triggers. A quote returns an empty list. | `items.utils.ts` |
| `MethodDocument` gets `rework` (job only): `id`, `triggeredAtOperationId`, `targetOperationId`, `correctionId`, `quantity`, `reason` | `items.utils.ts` |
| `readMethodDocument` reads both, in the same Kysely connection. It scopes every read by `companyId` and the level id. Correction rows of a make method stay out of `rows`, as today. | `items.service.ts` |
| `MethodDocument` gets `childMethods`: the child level of each Make part, by material id, on a quote or a job. An item method reads `materialMakeMethodId` from the row. | `items.utils.ts`, `items.service.ts` |
| The rework read is separate from the row read. `reworkId` stays out of `DOCUMENT_COLUMNS`, so no commit writes it. | `items.service.ts` |
| `methodDocumentJson` passes the 3 fields through as plain JSON. | `items.utils.ts` |
| `correctionOperationGroups` moves to `items.utils.ts` as `operationGroups`. | `items.utils.ts`, `production.service.ts` |
| `getMethodDocument` TSDoc names the 2 fields. Run `pnpm run generate:mcp`. | `items.server.ts` |

## Closest Sibling

The job operation graph: `apps/erp/app/routes/x+/job+/$jobId.dag.tsx` with `JobDag.tsx`, `JobOperationNode.tsx` and `JobOperationEdge.tsx` (`apps/erp/app/modules/production/ui/Jobs/`). It draws a job's operations and dependencies with `@xyflow/react`.

| Sibling | Flow view | Why |
|---|---|---|
| Its own route | A view of the editor's list pane | User decision: the inspector stays beside it. |
| Dagre layout, LR or TB | Fixed columns and lanes, LR only | The group rule sets the columns. Lanes need a fixed place below the main line. |
| Edges from `jobOperationDependency` | Edges from the group rule | A method has no dependency rows. The job builds its dependencies from the same rule. |
| Node: name, status, dates | Node: 4 IDEF0 sides | The flow is for planning and review, not for job status. |
| `MiniMap`, fit, legend | Same | Copied. |

The view switch copies the `where-used` view of `MethodTree.tsx` (`useListView`, `ViewSwitch`).

## UI Changes

Page archetype: the record detail workspace (`carbon-design`, `references/page-archetypes.md`), as the editor already uses.

| File | Change |
|---|---|
| `MethodTree.tsx` | `useListView` and `ViewSwitch` get `flow`, beside `where-used`. |
| `MethodFlow.tsx` (new) | The `ReactFlow` canvas, fit, minimap, legend |
| `MethodFlowNodes.tsx` (new) | Operation box, decision point, join point, end node, lane label |
| `MethodFlowEdges.tsx` (new) | Main, result, return, dotted reject and exit arrows |
| `flow-input.ts`, `flow-layout.ts` and their tests (new) | `flowInputOf` (store to input) and `layoutMethodFlow` |
| `flow-warnings.ts` and its test (new, phase 2) | `methodFlowWarnings` |
| `ReviewSheet.tsx`, `ChangeRequestReview.tsx` (phase 3) | A "Flow" tab |
| `packages/locale/locales/*/erp.po` | Every new label goes through Lingui. Fill them with the `translate` skill. |
| `docs/content` | A section on the Flow view on the method editor page (`carbon-docs` skill) |

The view uses theme colors only. A dashed border marks a correction lane. A dotted line marks a path the floor chooses. Line style carries the meaning, not color, so the view reads in light and dark themes.

## Acceptance Criteria

Phase 1:

- [ ] On a make method with operations 10 (`After Previous`), 20 (`After Previous`) and 30 (`With Previous`), the flow shows 2 columns. Operations 20 and 30 stack in column 2, and the arrows from 10 go through one join point.
- [ ] A List step on operation 20 with value "Loose" mapped to a correction "Re-torque" (`Re-inspect`, `maxAttempts` 3) shows a decision point after 20. A "Loose" arrow goes to the Re-torque lane. A "Re-inspect, max 3" arrow goes back to 20. An "after 3 attempts" dotted exit goes to "Scrap or quality issue".
- [ ] A Measurement step mapped "Above maximum" to a `Continue` correction shows an "Above maximum" arrow to its lane, and a return arrow to the next column.
- [ ] A correction with no trigger shows at the end of the lane with no arrow in.
- [ ] An Inspection operation with no corrections shows a dotted "Reject or Partial" exit to "Rework (chosen on the floor) or scrap".
- [ ] An Outside Processing box shows its supplier process in the bottom side.
- [ ] Each box shows its parts on the left, step and parameter counts on top, work center and tool count on the bottom.
- [ ] A click on a box sets `?node=` to that operation, and the inspector shows it. A reload keeps `?view=flow` and the selection.
- [ ] A change in the inspector, for example `With Previous` to `After Previous`, moves the box to its own column at once, with no save.
- [ ] "Open flow" on a Make part opens the child method with `?view=flow` and a "Back" link. This works on an item method, a quote line and a job.
- [ ] On a job with a rework row from operation 20, with quantity 2 and a correction, the flow draws the rework operations in a lane named after the correction, with a "2" arrow from 20.
- [ ] A quote line's flow draws no correction lanes and no error.
- [ ] `getMethodDocument` returns `corrections` for a make method and a job, and `rework` for a job. `pnpm run generate:mcp` passes.
- [ ] `layoutMethodFlow` has unit tests for: a single operation; a `With Previous` group; a first operation that is `With Previous`; a correction with 2 triggers; a `Continue` return; an empty method.

Phase 2:

- [ ] Each warning code in section 8 has a unit test that makes it fire and a test that keeps it silent.
- [ ] A method with 2 warnings shows a warning icon on each box and "2 warnings" in the view header and in the review sheet. "Review & save" still commits.

Phase 3:

- [ ] A draft that adds operation 25 marks its box as added. A draft that deletes 30 shows a ghost box at 30's place.
- [ ] The change request review has a "Flow" tab. It shows a new correction trigger as a new decision point, marked as added.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| A large method (40 operations, 10 corrections) is hard to read | Med | Fit and zoom, the minimap, and 1 level per page. Lanes sit only under their triggering operation. |
| Correction rows leak into the main line or the commit | High | `readMethodDocument` keeps them out of `rows`, as today. A layout test and a commit test assert it. |
| The job's rework lane hides a rework operation that also changed the plan | Low | The lane shows every operation with a `reworkId`. The list still shows all operations. |
| `correctionOperationGroups` moves, and production code drifts from it | Low | One function, one test file (`correction-groups.test.ts` imports it from `items.utils.ts`). |
| The flow and the shop floor preview both read the store and slow the editor | Low | Only the visible view renders. The view memoizes `layoutMethodFlow` on the store slice. |
| A warning fires on a method that leaves a part with no operation on purpose | Low | Warnings are advisory and never block. |

## Open Questions

- [x] Should the first version draw corrections, though the new editor cannot edit them yet? — **Answer:** yes, read-only from the method document. A job shows its snapshot. A quote has none.
- [x] Where does the Flow view open? — **Answer:** a third view of the list pane, `?view=flow`, with the inspector beside it.
- [x] What does this spec cover? — **Answer:** phase 1 the Flow view, phase 2 warnings, phase 3 changes on the flow. Editing corrections in the new editor gets its own spec.
- [x] Does an Inspection operation with no correction show a reject exit? — **Answer:** yes, a dotted "Reject or Partial" exit to "Rework (chosen on the floor) or scrap".
- [x] What does a job's flow show? — **Answer:** the plan, the correction snapshots and the rework that ran. Unit counts come later.
- [x] How does a sub-assembly open? — **Answer:** its own flow in the editor, 1 level per page, with a link back.
- [x] What do the box sides say? — **Answer:** Carbon's words on the IDEF0 sides: parts left, steps and parameters top, work center and tools bottom, the part out right.
- [x] Do warnings block a save or an approval? — **Answer:** no. They are advisory.

## Changelog

- 2026-12-10: Created. The user answered every open question before writing.
- 2026-12-10: Planning corrections. The view joins `useListView` in `MethodTree.tsx`. The pure helpers sit beside the editor. The document adds `childMethods`. The rework read leaves `reworkId` out of the commit columns. A "Back" link replaces the breadcrumb.
- 2026-12-10: Phase 1 built. The Flow view draws operations, parallel lanes, decision points, correction lanes, the reject exit and job rework.
- 2026-12-10: Phase 2 built. Six advisory warnings show on the boxes, in the flow header and in the review.
- 2026-12-10: Phase 3 built. Each box shows its change mark. A deleted operation stays in place as a ghost. Both review screens have a Flow tab.
- 2026-12-10: Execution changes. `partial-mapping` fires on a List step only: an Inspection step maps one result, its fail. The Flow tab is one shared component, `ChangesAndFlow`.
- 2026-12-11: User decision. `partial-mapping` became `no-continuing-result`. On real data it fired on every OK/NG List step, where only NG leads to a correction. That is the normal case, so the warning now fires only when every value of a List step leads to a correction.
- 2026-12-10: Browser check fixes. The flow opens on its first 4 columns, and "Fit" shows the whole routing. A box click goes through the canvas, because xyflow gives a node no pointer events without a click handler. Decision arrows run in the gap under the main line. Lanes in columns far apart share a row. The minimap gets the measured node sizes.
