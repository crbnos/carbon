# Method flow view — implementation plan

**Spec:** .ai/specs/2026-12-10-method-flow-view.md
**Research:** .ai/research/2026-12-10-method-flow-view.md
**Closest sibling:** the job operation graph (`apps/erp/app/modules/production/ui/Jobs/JobDag.tsx`)
**Branch:** dane/adoring-ptolemy-x4l7gi

## Progress

- [x] Task 1: Move the operation group rule to `items.utils.ts`
- [x] Task 2: Add the flow types to `MethodDocument`
- [x] Task 3: Read corrections, rework and child methods into the method document
- [x] Task 4: Describe the new fields on `getMethodDocument`
- [x] Task 5: Build the flow input from the editor store
- [x] Task 6: Write `layoutMethodFlow`
- [x] Task 7: Draw the flow nodes and edges
- [x] Task 8: Add the Flow view to the list pane
- [x] Task 9: Phase 1 strings, docs and guide
- [x] Task 10: Write `methodFlowWarnings` (phase 2)
- [x] Task 11: Show the warnings (phase 2)
- [x] Task 12: Mark changes on the flow (phase 3)
- [x] Task 13: Add a Flow tab to the review screens (phase 3)
- [x] Task 14: Phase 2 and 3 strings and docs
- [x] Task 15: Typecheck and browser check

## Dependencies

- Task 2 needs Task 1. Task 3 needs Task 2. Task 4 needs Task 3.
- Task 5 needs Task 2. Task 6 needs Tasks 1 and 5.
- Task 7 needs Task 6. Task 8 needs Task 7. Task 9 needs Task 8.
- Task 10 needs Task 5. Tasks 3 and 5 can run in parallel after Task 2.
- Task 11 needs Tasks 8 and 10. Task 12 needs Task 8. Task 13 needs Task 12.
- Task 14 needs Tasks 11 and 13. Task 15 is last.

## Rules for every task

- Do not commit. The user commits by hand.
- Start each new file with its SPDX header: run `pnpm --filter @carbon/checks license-headers`.
- Wrap every UI string in `t` or `<Trans>` from `@lingui/react/macro`. Use `<Plural>` for counts.
- Use theme classes only. Never a hard-coded color.
- A subagent never runs the `erp` typecheck. Only the main agent runs it, in Task 15.

---

## Task 1: Move the operation group rule to `items.utils.ts`

**Depends on:** none
**Files:**

- Modify: `apps/erp/app/modules/items/items.utils.ts` — add `operationGroups`
- Modify: `apps/erp/app/modules/production/production.service.ts` — remove `correctionOperationGroups`, import `operationGroups`
- Modify: `apps/erp/app/modules/production/correction-groups.test.ts` — import `operationGroups` from `~/modules/items/items.utils`

**Steps:**

1. Cut `correctionOperationGroups` from `production.service.ts` (near the comment `// Correction groups`).
2. Paste it at the end of `items.utils.ts` as `export function operationGroups`. Keep its body and TSDoc.
3. Change the TSDoc summary to: "Groups operations as the routing runs them".
4. In `production.service.ts`, import `operationGroups` from `~/modules/items/items.utils`.
5. Replace every call of `correctionOperationGroups` in `production.service.ts` with `operationGroups`.
6. In `correction-groups.test.ts`, import `operationGroups` from `~/modules/items/items.utils`.
7. Rename its calls. Keep the test titles and the `describe` name.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/production/correction-groups.test.ts
# Expected: all tests pass
grep -rn "correctionOperationGroups" apps packages --include=*.ts --include=*.tsx
# Expected: only the describe title in correction-groups.test.ts
```

**Out of scope:** `correctionInitialStatuses` and `correctionDependencyEdges` stay in `production.service.ts`.

## Task 2: Add the flow types to `MethodDocument`

**Depends on:** Task 1
**Files:**

- Modify: `apps/erp/app/modules/items/items.utils.ts` — new types, 3 new `MethodDocument` fields, `methodDocumentJson`

**Steps:**

1. Add these types above `MethodDocument`:

```ts
/** A correction as the flow draws it: a make method's own, or a job's snapshot. */
export type MethodFlowCorrection = {
  id: string;
  name: string;
  returnTo: "Re-inspect" | "Continue";
  maxAttempts: number | null;
  operations: {
    /** The operation's id: a method operation id, or a job snapshot's `key`. */
    key: string;
    order: number;
    operationOrder: "After Previous" | "With Previous";
    operationType: Database["public"]["Enums"]["operationType"];
    description: string | null;
    processId: string | null;
    workCenterId: string | null;
    operationSupplierProcessId: string | null;
    steps: { name: string; type: Database["public"]["Enums"]["procedureStepType"] }[];
    toolCount: number;
  }[];
  materials: { itemId: string; quantity: number; operationKey: string | null }[];
  /** The step results that suggest it. `stepId` is a step `id` of the document's own rows. */
  triggers: {
    stepId: string;
    listValue: string | null;
    measurementCondition: "Below Minimum" | "Above Maximum" | null;
  }[];
};

/** A use of rework on a job: the operations it added and where it came from. */
export type MethodReworkRun = {
  id: string;
  triggeredAtOperationId: string;
  targetOperationId: string;
  correctionId: string | null;
  quantity: number;
  reason: string;
  /** The job operations with this `reworkId`. */
  operationIds: string[];
};
```

2. Add 3 fields to `MethodDocument`:
   - `corrections: MethodFlowCorrection[];` with TSDoc "Empty on a quote, and on a correction's own document."
   - `rework: MethodReworkRun[];` with TSDoc "Job documents only; empty otherwise."
   - `childMethods: Record<string, string>;` with TSDoc "A Make part's child make-method level, by material id."
3. Read `MethodDocumentJson`. If it lists fields one by one, add the 3 fields. The 3 fields are plain JSON, so `methodDocumentJson` passes them through `...rest`.
4. Import `Database` from `@carbon/database` if the file does not import it.

**Verify:**

```bash
grep -n "corrections: MethodFlowCorrection\[\]\|rework: MethodReworkRun\[\]\|childMethods:" apps/erp/app/modules/items/items.utils.ts
# Expected: 3 lines
```

**Out of scope:** the reader. Task 3 fills the fields.

## Task 3: Read corrections, rework and child methods into the method document

**Depends on:** Task 2
**Files:**

- Modify: `apps/erp/app/modules/items/items.service.ts` — `readMethodDocuments` and 3 new building blocks
- Create: `tests/integration/items/method-flow-document.test.ts`
- Copy from (precedent): `tests/integration/items/method-commit.test.ts` (`seedMethod`, `readMethodDocument` calls); `tests/helpers/company.ts` (`createJob`)

**Steps:**

1. Read `readMethodDocuments`, `readMethodRows` and `correctionFilter` in `items.service.ts` first.
2. Use the Kysely builder (`selectFrom`, `where`), not `sql` templates, in each new query.
3. Scope every new query by `companyId`.
4. Add `async function readMakeCorrections(db, levelIds, companyId, labels)`. It returns `Map<levelId, MethodFlowCorrection[]>`. It reads:
   1. `methodCorrection` rows with `makeMethodId` in `levelIds`, ordered by `order`, then `id`.
   2. If there are none, return an empty map.
   3. `methodCorrectionTrigger` rows with `methodCorrectionId` in the correction ids.
   4. Operations through `readMethodRows`, with `{ column: "methodCorrectionId", ids: correctionIds }`, ordered by `order`. This fills `labels` for processes and work centers.
   5. Steps through `readMethodRows`, with `{ column: "operationId", ids: correctionOperationIds }`, ordered by `sortOrder`.
   6. Tools through `readMethodRows`, with `{ column: "operationId", ids: correctionOperationIds }`, ordered by `toolId`.
   7. Materials through `readMethodRows`, with `{ column: "methodCorrectionId", ids: correctionIds }`, ordered by `order`. This fills `labels.items`.
   8. Run reads 3 to 7 in 2 `Promise.all` batches: reads 3, 4 and 7 first, then 5 and 6.
5. Map each row to `MethodFlowCorrection`. Use `Number()` on `quantity` and `order`.
6. Add `async function readJobCorrections(db, levelIds, companyId, labels)`. It returns `Map<levelId, MethodFlowCorrection[]>`:
   1. Read `jobCorrection` rows with `jobMakeMethodId` in `levelIds`, ordered by `order`, then `id`.
   2. Read `jobCorrectionTrigger` rows with `jobCorrectionId` in their ids.
   3. Cast each `definition` to `JobCorrectionDefinition`. Import the type from `~/modules/production/production.service`.
   4. Map `definition.operations[i]` to an operation. `key` is its `key`. Read the fields from `operation`. Map steps from `steps[j].row.name` and `.type`. `toolCount` is `tools.length`.
   5. Set `order` to the operation's position in the definition, counted from 1.
   6. Map `definition.materials` with `operationKey`.
   7. Collect the snapshot's `processId`, `workCenterId` and `itemId` values that `labels` does not hold.
   8. Read their names: 1 query each on `process`, `workCenter` and `item`, scoped by `companyId`.
   9. Add the names to `labels.processes`, `labels.workCenters` and `labels.items`, in the shape those maps hold.
7. Add `async function readJobRework(db, operationIds, companyId)`. It returns `MethodReworkRun[]`:
   1. Read `rework` rows where `triggeredAtJobOperationId` is in `operationIds`. Order by `createdAt`, then `id`.
   2. If there are none, return `[]`.
   3. Read `jobOperation` `id` and `reworkId` where `reworkId` is in the rework ids.
   4. Group the operation ids by `reworkId`. Map `quantity` with `Number()`.
8. Add `async function readChildMethods(db, type, materialIds, companyId)`. It returns `Record<materialId, levelId>`:
   1. If `type` is `"make"`, return `{}`. The flow reads `materialMakeMethodId` from the row.
   2. Read `quoteMakeMethod` or `jobMakeMethod` `id` and `parentMaterialId`, where `parentMaterialId` is in `materialIds`.
9. In `readMethodDocuments`, after the materials read:
   1. If `correctionId` is set, or `type` is `"quote"`, use no corrections.
   2. Otherwise call `readMakeCorrections` or `readJobCorrections`.
   3. If `type` is `"job"`, call `readJobRework` with `operationIds`.
   4. Call `readChildMethods` with `materialIds`.
   5. Run all of these in the existing second `Promise.all`.
10. Set `corrections`, `rework` and `childMethods` on each document. Give rework to the document that holds its `triggeredAtOperationId`, through `levelOf`.
11. Do not add `reworkId` to `DOCUMENT_COLUMNS`. It must not become a field that a commit writes.
12. Write `tests/integration/items/method-flow-document.test.ts` with these tests:
    1. "a make method's document holds its corrections with their operations, materials and triggers". Seed a correction with 2 operations (the second `With Previous`), 1 material and a `List` trigger on a main-line step.
    2. "a make method's correction operations stay out of its rows". Assert that `doc.rows.operation` does not hold the correction operations.
    3. "a correction's own document holds no corrections". Read with `correctionId` and assert `corrections` is `[]`.
    4. "a job's document holds its correction snapshots and the rework that ran". Use `createJob`. Insert a `jobOperationStep`, a `jobCorrection` with a 1-operation `definition`, and a `jobCorrectionTrigger`. Then insert a `rework` row with quantity 2, and a `jobOperation` with that `reworkId`.
    5. "a job's document maps a Make part to its child method". Insert a child `jobMakeMethod` with `parentMaterialId` set to the job's material.
    6. "a quote's document holds no corrections and no rework".
13. If a seed needs a column the test helpers do not show, read its `Insert` type in `packages/database/src/types.ts`.

**Verify:**

```bash
cd tests && pnpm exec vitest run integration/items/method-flow-document.test.ts
# Expected: 6 tests pass
cd tests && pnpm exec vitest run integration/items/method-commit.test.ts
# Expected: all tests pass (the existing fields keep their shape)
```

If the integration database is not running, STOP and report. Never rebuild the database.

**Out of scope:** the MES, the job correction writer and `getJobCorrections` in `production.service.ts`.

## Task 4: Describe the new fields on `getMethodDocument`

**Depends on:** Task 3
**Files:**

- Modify: `apps/erp/app/modules/items/items.server.ts` — the `getMethodDocument` TSDoc

**Steps:**

1. Add this sentence to the `@remarks` of `getMethodDocument`:
   > `corrections` are the make method's or the job's corrections, `rework` the rework a job ran, and `childMethods` the child level of each Make part.
2. Run the MCP generator.

**Verify:**

```bash
packages/dev/bin/heavy-lock pnpm run generate:mcp
# Expected: exits 0
```

**Out of scope:** the permission rule of `getMethodDocument`.

## Task 5: Build the flow input from the editor store

**Depends on:** Task 2
**Files:**

- Create: `apps/erp/app/modules/items/ui/MethodEditor/flow-input.ts`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/flow-input.test.ts`
- Copy from (precedent): `apps/erp/app/modules/items/ui/MethodEditor/where-used.ts` and `where-used.test.ts` (a pure function over `MethodModel`, tested with `buildModel`)

**Steps:**

1. Export this type and function from `flow-input.ts`:

```ts
export type FlowStep = {
  key: RowKey;
  id: string | null;
  name: string;
  type: Database["public"]["Enums"]["procedureStepType"];
  listValues: string[];
};

export type FlowOperation = {
  key: RowKey;
  /** null for an operation the editor created. */
  id: string | null;
  number: number;
  operationOrder: "After Previous" | "With Previous";
  operationType: Database["public"]["Enums"]["operationType"];
  description: string;
  processId: string | null;
  workCenterId: string | null;
  operationSupplierProcessId: string | null;
  procedureId: string | null;
  steps: FlowStep[];
  parameterCount: number;
  toolCount: number;
  parts: { key: RowKey; itemId: string; quantity: number; methodType: string; childMethodId: string | null }[];
};

export type FlowInput = {
  operations: FlowOperation[];
  /** Parts with no operation, for the `part-no-operation` warning. */
  unassignedParts: RowKey[];
  corrections: MethodFlowCorrection[];
  rework: MethodReworkRun[];
};

export function flowInputOf(model: MethodModel, head: MethodDocument): FlowInput;
```

2. Read operations in order from `model.children.get(groupKey(null, "operation"))`.
3. Read each row's current values with `rowValues(row, model.edits.get(key))`.
4. Take `number` from `operationNumbers(model)`.
5. Read steps, tools, parameters and materials of each operation from `model.children` with `groupKey(operationKey, entity)`.
6. Read the materials with no operation from `groupKey(null, "material")`.
7. Set `childMethodId` from the row's `materialMakeMethodId`, or from `head.childMethods[row.id]`.
8. Leave a step's `listValues` as `[]` when the row has none.
9. Pass `head.corrections` and `head.rework` through unchanged.
10. Write tests in `flow-input.test.ts`. Build the document fixture the way `where-used.test.ts` does. Write these tests:
    1. "lists operations in order with their number"
    2. "reads an edited field over the saved one"
    3. "leaves a deleted operation out"
    4. "takes a Make part's child method from the row or the document"
    5. "lists parts with no operation"

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/flow-input.test.ts
# Expected: 5 tests pass
```

If `MethodModel` does not keep deleted rows out of `children`, STOP and report. Do not improvise.

**Out of scope:** the layout. Task 6 does it.

## Task 6: Write `layoutMethodFlow`

**Depends on:** Tasks 1, 5
**Files:**

- Create: `apps/erp/app/modules/items/ui/MethodEditor/flow-layout.ts`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/flow-layout.test.ts`
- Copy from (precedent): `apps/erp/app/modules/items/ui/MethodEditor/where-used.ts` (a pure function with tests beside it)

**Steps:**

1. Export this model. Coordinates are grid units. `MethodFlow.tsx` turns them into pixels in Task 7.

```ts
export type FlowPlace = {
  /** Integer for an operation; +0.5 for a decision point; +0.75 for a join point. */
  column: number;
  /** -1: reject end nodes. 0: the main line. 1 and up: correction and rework lanes. */
  lane: number;
  /** The row inside a column of parallel operations. */
  slot: number;
};

export type FlowNode =
  | ({ kind: "operation"; id: string; operation: FlowOperation; rework: string | null } & FlowPlace)
  | ({ kind: "correction-operation"; id: string; correctionId: string; operation: MethodFlowCorrection["operations"][number] } & FlowPlace)
  | ({ kind: "decision"; id: string; stepKey: RowKey; stepName: string } & FlowPlace)
  | ({ kind: "join"; id: string } & FlowPlace)
  | ({ kind: "end"; id: string; end: "done" | "scrap-or-issue" | "floor-rework" } & FlowPlace)
  | ({ kind: "lane"; id: string; label: { correction: string } | { rework: string } } & FlowPlace);

export type FlowEdgeLabel =
  | { result: "list"; value: string }
  | { result: "below" }
  | { result: "above" }
  | { other: true }
  | { reinspect: number | null }
  | { continue: true }
  | { attempts: number }
  | { reject: true }
  | { quantity: number };

export type FlowEdge = {
  id: string;
  source: string;
  target: string;
  kind: "main" | "result" | "other" | "return" | "exit" | "reject" | "rework";
  label: FlowEdgeLabel | null;
};

export function layoutMethodFlow(input: FlowInput): { nodes: FlowNode[]; edges: FlowEdge[] };
```

2. Keep the function free of i18n. Labels are data. Task 7 translates them.
3. Main line:
   1. Leave out each operation whose `id` is in a `rework[].operationIds`.
   2. Group the rest with `operationGroups` (Task 1). Group `g` is column `g`, lane 0. Slot is the position in the group.
   3. Add a join point at column `g + 0.75` when group `g` or group `g + 1` has more than 1 operation.
   4. If there is a join point, link each operation of group `g` (or its decision point) to the join. Link the join to each operation of group `g + 1`.
   5. If there is no join point, link the operation (or its decision point) directly to the next one.
   6. After the last group, add an end node `done` at the next column, lane 0. Link the last group to it the same way.
4. Decision points:
   1. A step has triggers when a correction's `triggers` names its `id`.
   2. An operation with such steps gets 1 decision point per step, at column `g + 0.5`, lane 0, and the operation's slot.
   3. If an operation has 2 such steps, chain them: the first decision's `other` edge goes to the second decision.
   4. The operation links to its first decision point. The last decision point takes the operation's outgoing `main` edges, as kind `other`.
   5. Add 1 `result` edge per trigger, from the decision point to each operation in the correction's first group.
   6. Label a result edge `{ result: "list", value }`, `{ result: "below" }` or `{ result: "above" }`.
5. Correction lanes:
   1. Give each correction its own lane, from lane 1. Order the lanes by the column of their first trigger, then by name. Corrections with no trigger come last.
   2. Add a `lane` node at the lane's first column, with `{ correction: name }`.
   3. Place the correction's operations with `operationGroups`. Its group `k` is column `c + k`. `c` is the column of the first triggering operation, or the column after the last main group when there is no trigger.
   4. Link each group to the next with `main` edges and the same join rule.
   5. If `returnTo` is `Re-inspect`, add a `return` edge from each operation of the last group to each triggering operation. The label is `{ reinspect: maxAttempts }`.
   6. If `returnTo` is `Continue`, add a `return` edge to the first operation of the group after the trigger, or to `done`. The label is `{ continue: true }`.
   7. If `maxAttempts` is set, add an end node `scrap-or-issue` at the lane's last column + 1. Add an `exit` edge from each decision point that links to the correction. The label is `{ attempts: maxAttempts }`.
6. Inspection operations: for each main-line operation with `operationType` `Inspection`, add an end node `floor-rework` at its column, lane -1. Add a `reject` edge to it.
7. Rework lanes (job): give each rework run a lane after the correction lanes.
   1. The lane label is `{ correction: name }` when `correctionId` names a correction, else `{ rework: reason }`.
   2. Place its operations in their `order`, from the triggering operation's column.
   3. Mark each placed operation node with `rework: run.id`.
   4. Add a `rework` edge from the triggering operation to the first operation, labelled `{ quantity }`.
8. Give every node and edge a stable `id` from its keys, for example `decision:${stepKey}` and `result:${stepKey}:${correctionId}:${value}`.
9. Write `flow-layout.test.ts` with these tests:
   1. "places a single operation in column 0 and links it to done"
   2. "stacks a With Previous operation in the column before it and adds a join point"
   3. "starts a new column when the first operation is With Previous"
   4. "draws a decision point with one result edge per trigger and an other edge"
   5. "returns a Re-inspect correction to each triggering operation with its limit"
   6. "returns a Continue correction to the next column, or to done after the last"
   7. "exits past the attempt limit to Scrap or a quality issue"
   8. "places a correction with no trigger at the end with no edge in"
   9. "adds a reject exit to every Inspection operation"
   10. "moves a job's rework operations into a lane with a quantity edge"
   11. "draws an empty method as no nodes"

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/flow-layout.test.ts
# Expected: 11 tests pass
```

**Out of scope:** pixels, colors and words. Task 7 owns them.

## Task 7: Draw the flow nodes and edges

**Depends on:** Task 6
**Files:**

- Create: `apps/erp/app/modules/items/ui/MethodEditor/MethodFlow.tsx`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/MethodFlowNodes.tsx`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/MethodFlowEdges.tsx`
- Copy from (precedent): `apps/erp/app/modules/production/ui/Jobs/JobDag.tsx` (canvas, `MiniMap`, fit button, legend), `JobOperationNode.tsx` (node), `JobOperationEdge.tsx` (edge)

**Steps:**

1. `MethodFlow.tsx` exports `MethodFlow({ onSelect, onOpenChild }: { onSelect: (key: RowKey) => void; onOpenChild: (childMethodId: string) => void })`.
2. Read `model`, `head` and `version` with `useMethodEditor`. Build the input with `flowInputOf` and the layout with `layoutMethodFlow` in one `useMemo` on `version`.
3. Read names with `useLabels()`.
4. Turn a place into pixels: `x = column * 320`, `y = lane * 220 + slot * 180`. Keep these as module constants.
5. Render a `ReactFlow` inside `ReactFlowProvider`, as `JobDag.tsx` does. Set `nodesDraggable={false}`, `nodesConnectable={false}` and `elementsSelectable`.
6. Copy the fit button, the `MiniMap` and the legend from `JobDag.tsx`. The legend explains: solid arrow, dashed lane, dotted path the floor chooses, "&" join point.
7. Call `fitView` when the node count changes. Put that effect in a named hook `useFitOnChange`.
8. `MethodFlowNodes.tsx` exports `methodFlowNodeTypes` with 1 component per `FlowNode` kind:
   1. `operation`: a 280 px card with 4 sides, per spec section 3.
      - Header: `Op {number}`, description, an icon for the operation type, and the process name.
      - Left: part chips with item `readableIdWithRevision` and quantity. A Make part with `childMethodId` shows an "Open flow" button that calls `onOpenChild`.
      - Top: step counts by type, the parameter count, and the procedure name.
      - Bottom: the work center name, or the supplier process name for Outside Processing, and the tool count.
      - A click on the card calls `onSelect(operation.key)`. A click on a step count calls `onSelect` with that type's first step key.
   2. `correction-operation`: the same card, smaller, with a dashed border and no click.
   3. `decision`: a diamond with the step name under it. A click calls `onSelect(stepKey)`.
   4. `join`: a 20 px circle with "&".
   5. `end`: a pill. `done`: "Done". `scrap-or-issue`: "Scrap or quality issue". `floor-rework`: "Rework (chosen on the floor) or scrap".
   6. `lane`: a label. Correction: the name. Rework: "Rework: {reason}".
9. Pass `onSelect` and `onOpenChild` through node `data`, not through context.
10. `MethodFlowEdges.tsx` exports `methodFlowEdgeTypes`. Draw:
    - `main`, `result`, `other`, `rework`: solid.
    - `return`: solid, routed below the lane.
    - `exit`, `reject`: dotted (`strokeDasharray: "2 4"`).
11. Translate edge labels in a hook `useFlowEdgeLabel()`. Write it as a function declaration:
    - list value: the value
    - below: "Below minimum"
    - above: "Above maximum"
    - other: "Other results"
    - reinspect with a limit: "Re-inspect, max {count}"
    - reinspect with no limit: "Re-inspect, no limit"
    - continue: "Continue"
    - attempts: `<Plural>` "after # attempt" / "after # attempts"
    - reject: "Reject or Partial"
    - quantity: the number
12. Use theme classes from `JobOperationNode.tsx` (`bg-card`, `border-border`, `text-muted-foreground`). Use no color for meaning. Line style carries it.
13. Import `@xyflow/react/dist/style.css` as `JobDag.tsx` does.

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/modules/items/ui/MethodEditor/MethodFlow*.tsx
# Expected: 0 errors
```

**Out of scope:** the view switch (Task 8), warnings (Task 11) and change marks (Task 12).

## Task 8: Add the Flow view to the list pane

**Depends on:** Task 7
**Files:**

- Modify: `apps/erp/app/modules/items/ui/MethodEditor/MethodTree.tsx` — `ListView`, `useListView`, `ViewSwitch`, the render branch
- Copy from (precedent): the `WHERE_USED` view in `MethodTree.tsx` (`useListView`, `ViewSwitch`, the `view === WHERE_USED` branch)

**Steps:**

1. Add `const FLOW = "flow";` beside `WHERE_USED`.
2. Widen `ListView` to `"operations" | typeof WHERE_USED | typeof FLOW`.
3. In `useListView`, read `flow` from `?view=` and write it, as `where-used` is.
4. Add a "Flow" item to `ViewSwitch`, with the `LuWorkflow` icon from `react-icons/lu`.
5. Add a branch `if (view === FLOW)`, shaped like the `WHERE_USED` branch. It renders the toolbar, the `ViewSwitch` and `MethodFlow`.
6. Pass `onSelect={(key) => select([key])}` from `useSelection()`.
7. Pass `onOpenChild`. It navigates to `${path.to.method(root.type, childMethodId)}?view=flow&from=${encodeURIComponent(pathname + search)}`. Read `root` with `useMethodEditor((s) => s.root)`.
8. In `MethodFlow`, show a "Back" link when `?from=` starts with `/x/method/`. Ignore any other value.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor
# Expected: all tests pass
pnpm exec oxlint apps/erp/app/modules/items/ui/MethodEditor
# Expected: 0 errors
```

**Out of scope:** the shop floor preview button and `useShopFloorView`. They stay as they are.

## Task 9: Phase 1 strings, docs and guide

**Depends on:** Task 8
**Files:**

- Modify: `packages/locale/locales/*/erp.po`
- Modify: `docs/content/docs/reference/methods.mdx` — a "Flow view" section
- Modify: `apps/erp/app/modules/items/AGENTS.md` — the "Editing a method in the app" line
- Modify: `.ai/specs/2026-12-10-method-flow-view.md` — status `in-progress`

**Steps:**

1. Run `pnpm run lingui:extract`.
2. Fill the new strings with the `translate` skill.
3. Load the `carbon-docs` skill. Add a "Flow view" section to `methods.mdx`. Ground each claim in the code from Tasks 6 to 8.
4. Add `MethodFlow.tsx`, `flow-input.ts` and `flow-layout.ts` to the AGENTS.md line on `ui/MethodEditor/`.
5. Set the spec status to `in-progress`.

**Verify:**

```bash
pnpm exec linguito check
# Expected: exits 0
node .claude/skills/translate/scripts/check-glossary.mjs --max 20
# Expected: no new violation in a Flow view string
```

**Out of scope:** phase 2 and 3 strings. Task 14 owns them.

## Task 10: Write `methodFlowWarnings` (phase 2)

**Depends on:** Task 5
**Files:**

- Create: `apps/erp/app/modules/items/ui/MethodEditor/flow-warnings.ts`
- Create: `apps/erp/app/modules/items/ui/MethodEditor/flow-warnings.test.ts`
- Copy from (precedent): `flow-layout.test.ts` (Task 6)

**Steps:**

1. Export:

```ts
export type FlowWarningCode =
  | "unreachable-correction"
  | "unlimited-reinspect"
  | "no-work-center"
  | "no-supplier-process"
  | "part-no-operation"
  | "partial-mapping";

export type FlowWarning = {
  code: FlowWarningCode;
  /** The operation's or step's key, a part's key, or `correction:{id}`. */
  target: string;
};

export function methodFlowWarnings(input: FlowInput): FlowWarning[];
```

2. Fire each code by its rule in spec section 8:
   - `no-work-center`: `operationType` is `Process`, `Assembly` or `Inspection`, and `workCenterId` is null. Target: the operation key.
   - `no-supplier-process`: `operationType` is `Outside Processing`, and `operationSupplierProcessId` is null. Target: the operation key.
   - `part-no-operation`: 1 warning per key in `unassignedParts`.
   - `unreachable-correction`: a correction with no trigger. Target: `correction:{id}`.
   - `unlimited-reinspect`: `returnTo` is `Re-inspect` and `maxAttempts` is null. Target: `correction:{id}`.
   - `partial-mapping`: a `List` or `Inspection` step with at least 1 mapped value and at least 1 unmapped value in `listValues`. Target: the step key.
3. Write 2 tests per code: "fires when …" and "stays silent when …". That is 12 tests.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/flow-warnings.test.ts
# Expected: 12 tests pass
```

If an `Inspection` step has no `listValues`, STOP and report. The `partial-mapping` rule then needs the step.s fixed results.

**Out of scope:** blocking a save. Warnings are advisory.

## Task 11: Show the warnings (phase 2)

**Depends on:** Tasks 8, 10
**Files:**

- Modify: `apps/erp/app/modules/items/ui/MethodEditor/MethodFlow.tsx` — a count in the header
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/MethodFlowNodes.tsx` — an icon on a box
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ReviewSheet.tsx` — a count
- Copy from (precedent): the refusal mark in `ChangeMark` (`MethodTree.tsx`)

**Steps:**

1. Compute `methodFlowWarnings(flowInputOf(model, head))` in a hook `useFlowWarnings()` in `MethodFlow.tsx`. Memoize it on `version`. Export the hook.
2. Give each operation, decision and lane node its warnings through node `data`.
3. Show `LuTriangleAlert` on a node with warnings. Its tooltip lists 1 sentence per warning:
   - `unreachable-correction`: "No step result leads to this correction."
   - `unlimited-reinspect`: "This correction re-inspects with no attempt limit."
   - `no-work-center`: "This operation has no work center."
   - `no-supplier-process`: "This operation has no supplier process."
   - `part-no-operation`: "No operation issues this part."
   - `partial-mapping`: "Not every result of this step leads to a correction."
4. Show `<Plural value={n} one="# warning" other="# warnings" />` in the flow header when `n > 0`.
5. Show the same count in `ReviewSheet.tsx`, beside its change summary. It never disables "Review and save".

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/modules/items/ui/MethodEditor
# Expected: 0 errors
```

**Out of scope:** the commit engine and the approval flow.

## Task 12: Mark changes on the flow (phase 3)

**Depends on:** Task 8
**Files:**

- Modify: `apps/erp/app/modules/items/ui/MethodEditor/flow-input.ts` — `change` and deleted operations
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/flow-input.test.ts`
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/flow-layout.ts` and `flow-layout.test.ts` — ghost operations
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/MethodFlowNodes.tsx` — the mark
- Copy from (precedent): `ChangeMark` and `rowChange` (`MethodTree.tsx`, `state/model.ts`)

**Steps:**

1. Add `change: RowChange` to `FlowOperation`. Fill it with `rowChange(model, key)`.
2. Add `deleted: FlowOperation[]` to `FlowInput`. Each is an operation in `model.deleted`, with `number` from its saved `order`.
3. Add a test: "lists a deleted operation with its saved number".
4. In `layoutMethodFlow`, place each deleted operation as an `operation` node with `ghost: true`. Place it in the column of the saved operation before it, in the next free slot. Add no edges to it.
5. Add a test: "places a deleted operation as a ghost beside the operation before it".
6. In the operation node, show the mark as `ChangeMark` does: "New", "Moved" or "Changed". Use the same tones.
7. Draw a ghost node at 50% opacity with a struck-through title and a "Deleted" mark.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/items/ui/MethodEditor/flow-input.test.ts app/modules/items/ui/MethodEditor/flow-layout.test.ts
# Expected: all tests pass
```

**Out of scope:** step-level change marks. A box shows the change of its operation only.

## Task 13: Add a Flow tab to the review screens (phase 3)

**Depends on:** Task 12
**Files:**

- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ReviewSheet.tsx`
- Modify: `apps/erp/app/modules/items/ui/MethodEditor/ChangeRequestReview.tsx`
- Copy from (precedent): the tabs of `HistorySheet.tsx`, or the `Tabs` from `@carbon/react` that it uses

**Steps:**

1. Read both files. Find where each renders its change list.
2. Put the change list and a new "Flow" panel in `Tabs` from `@carbon/react`. The change list is the first tab.
3. Render `MethodFlow` in the Flow panel. It reads the store that the screen already provides (`MethodEditorStoreProvider` in `ChangeRequestReview.tsx`).
4. Pass `onSelect` that does nothing, and `onOpenChild` that does nothing. The review is read-only.
5. Give the Flow panel a fixed height of `60vh`.

**Verify:**

```bash
pnpm exec oxlint apps/erp/app/modules/items/ui/MethodEditor/ReviewSheet.tsx apps/erp/app/modules/items/ui/MethodEditor/ChangeRequestReview.tsx
# Expected: 0 errors
```

If `HistorySheet.tsx` uses no tabs, copy `Tabs` usage from `packages/react/src/Tabs.tsx` instead.

**Out of scope:** the approval actions.

## Task 14: Phase 2 and 3 strings and docs

**Depends on:** Tasks 11, 13
**Files:**

- Modify: `packages/locale/locales/*/erp.po`
- Modify: `docs/content/docs/reference/methods.mdx`
- Modify: `.ai/specs/2026-12-10-method-flow-view.md` — changelog

**Steps:**

1. Run `pnpm run lingui:extract`.
2. Fill the new strings with the `translate` skill.
3. Add the warnings table and the Flow tab to the "Flow view" section of `methods.mdx`.
4. Add a changelog line to the spec for each phase built.

**Verify:**

```bash
pnpm exec linguito check
# Expected: exits 0
```

**Out of scope:** the corrections editor.

## Task 15: Typecheck and browser check

**Depends on:** all
**Files:** none

**Steps:**

1. The main agent runs the `erp` typecheck through `heavy-lock`.
2. Run the module's unit tests.
3. Ask the user before any browser run. The user stopped test runs earlier in this branch.
4. With the user's yes, use the `test` skill on `/x/method/make/{id}?view=flow`. Click through from the dashboard and say each step.
5. Use a method with a `With Previous` operation, an Inspection operation and a correction. Check each phase 1 acceptance criterion of the spec on it.

**Verify:**

```bash
packages/dev/bin/heavy-lock pnpm exec turbo run typecheck --filter=erp
# Expected: Tasks: 2 successful
cd apps/erp && pnpm exec vitest run app/modules/items app/modules/production/correction-groups.test.ts
# Expected: all tests pass
```

**Out of scope:** e2e tests in `tests/e2e`. Add one only if the user asks.
