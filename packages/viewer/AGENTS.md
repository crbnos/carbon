# @carbon/viewer

## The rules are the test titles

- Nothing tests what is drawn. The canvas, the hooks and the React components have no test; the assembly editor and the player are checked by hand.

## Rules no test proves yet

- A build's orientation turns the camera frame, never the model (`useBuildFrame`).

## Domain terms

- nodeId — the stable id of a leaf in graph.json, also baked into the GLB. Steps, plan components and scene objects all join on it. An id the model does not have (after a new upload) is skipped, never guessed.
- graph.json and plan.json — written by the geometry service: the assembly tree (`AssemblyGraph`) and the insertion plan (`AssemblyPlan`). A stored plan below `CURRENT_PLAN_VERSION` counts as absent, so the pipeline plans again.
- Motion — always the insertion. The player derives removal and the start pose. `waypoints` is written only by the editor.
- Sub-assembly — a header step and the steps built on their own before it. A later step uses the finished unit. There is no nesting.
- Bench frame — the model frame turned by a step's orientation. A saved view is stored in the bench frame, so it survives a turn.

## Never

- Import the barrel from server code. It pulls in three.js. Use `@carbon/viewer/steps` for plan logic and `@carbon/viewer/pmi` for PMI.
- Make up a motion for a flagged component.
- Change `packages/viewer/src/types.ts` or `CURRENT_PLAN_VERSION` alone. The geometry service (`crates/planner/src/steps.rs`) and the ERP change with them. A version bump makes every stored plan stale.
- Change the PMI types without `crates/converter/src/pmi.rs`. An incompatible change bumps `PMI_VERSION` on both sides.
- Add a visibility axis or a fourth rendering mode. A new view is a new entry in `ASSEMBLY_VIEWS`, and `occluderWeight` must agree with `visualForComponent` for it.

## How it connects

- apps/erp — the assembly editor, `CadModel` and the inspection screens. The ERP mirrors `Motion` as zod in `motionSchema`.
- @carbon/react — imported by the preview components only (`ModelPreview`, `ModelUploadPreview`, `OptimizeProgress`). The plan, motion and PMI modules must stay free of React and three.js; `cn` in `packages/viewer/src/utils.ts` is a local copy for that reason.
