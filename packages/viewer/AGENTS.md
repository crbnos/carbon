# @carbon/viewer

3D model preview and animated assembly instructions (three.js and
react-three-fiber). It backs the ERP assembly editor, the MES shop-floor
player and the model previews of both apps.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
# Unit tests beside the code: the pure plan, motion, camera and PMI logic
cd packages/viewer && pnpm exec vitest list
```

- No database test covers this package.
- Nothing tests what is drawn. The canvas, the hooks and the React components
  have no test; the assembly editor and the player are checked by hand.
- Shared test helpers: `packages/viewer/src/test-utils.ts`.

Write a title as the rule ("treats never-installed components exactly like
future-step ones"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A build's orientation turns the camera frame, never the model
  (`useBuildFrame`).
- The raw tier renders only when the model has no server GLB (`ModelPreview`).
- PMI is drawn only over a server GLB, never over the raw tier (`PmiLayer`).
- Artifact paths become preview URLs in one place (`modelPreviewUrls`).
- The optimise status of a model is polled the same way in the ERP and the
  MES (`useOptimizedModel`).
- Scene objects are indexed by `nodeId` when the GLB loads (`useAssembly`).

## Where to start reading

- The contract with the geometry service: `packages/viewer/src/types.ts`.
- A plan becomes steps: `buildAssemblyStepGroups`.
- One step's animation: `buildStepClip`, timed by `stepClipTiming`.
- Which units fly, glide or ride a step: `buildCarryPlans`.
- What a component looks like at a step: `visualForComponent`.
- The camera for a step: `frameStepPose`.

## Domain terms

- **nodeId** — the stable id of a leaf in graph.json, also baked into the
  GLB. Steps, plan components and scene objects all join on it. An id the
  model does not have (after a new upload) is skipped, never guessed.
- **graph.json and plan.json** — written by the geometry service: the
  assembly tree (`AssemblyGraph`) and the insertion plan (`AssemblyPlan`).
  A stored plan below `CURRENT_PLAN_VERSION` counts as absent, so the
  pipeline plans again.
- **Step** — one build instruction (`AssemblyStep`): its components, a
  `Motion`, and optionally a camera, hidden parts and an orientation.
- **Motion** — always the insertion. The player derives removal and the start
  pose. `waypoints` is written only by the editor.
- **Flagged** — a component the planner found no collision-free path for. Its
  motion is `none` and it fades in at its seated pose.
- **Wave** — components of one wave have no order between them.
- **Sub-assembly** — a header step and the steps built on their own before
  it. A later step uses the finished unit. There is no nesting.
- **Bench frame** — the model frame turned by a step's orientation. A saved
  view is stored in the bench frame, so it survives a turn.
- **Artifact tiers** — a model renders from the best it has: LOD GLB, then
  optimised GLB, then the raw file converted in the browser.
- **View** — Build, Focus or Full (`ASSEMBLY_VIEWS`). The two visibility axes
  behind them are the renderer's model, not a control.

## Never

- Import the barrel from server code. It pulls in three.js. Use
  `@carbon/viewer/steps` for plan logic and `@carbon/viewer/pmi` for PMI.
- Make up a motion for a flagged component.
- Change `packages/viewer/src/types.ts` or `CURRENT_PLAN_VERSION` alone. The
  geometry service (`crates/planner/src/steps.rs`) and the ERP change with
  them. A version bump makes every stored plan stale.
- Change the PMI types without `crates/converter/src/pmi.rs`. An incompatible
  change bumps `PMI_VERSION` on both sides.
- Add a visibility axis or a fourth rendering mode. A new view is a new entry
  in `ASSEMBLY_VIEWS`, and `occluderWeight` must agree with
  `visualForComponent` for it.

## How it connects

- **apps/erp** — the assembly editor, `CadModel` and the inspection screens.
  The ERP mirrors `Motion` as zod in `motionSchema`.
- **apps/mes** — the assembly player and the model tab. It checks stored
  motions with `isPlayableMotion`.
- **@carbon/jobs** — the assembly-plan and PMI inspection plan jobs, through
  the `steps` and `pmi` sub-exports only.
- **@carbon/react** — imported by the preview components only
  (`ModelPreview`, `ModelUploadPreview`, `OptimizeProgress`). The plan, motion
  and PMI modules must stay free of React and three.js; `cn` in
  `packages/viewer/src/utils.ts` is a local copy for that reason.
- **@carbon/files** and **@carbon/utils** — model formats and path helpers.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/viewer
```

## Design records

- Contracts: `.ai/specs/2026-07-04-animated-work-instructions-contracts.md`
- Sub-assemblies: `.ai/specs/2026-09-30-assembly-sub-assemblies.md`
- Visibility: `.ai/specs/2026-09-17-viewer-installed-component-visibility.md`
- PMI: `.ai/specs/2026-10-26-step-pmi-viewer.md`,
  `.ai/specs/2026-10-27-pmi-inspection-plans.md`
