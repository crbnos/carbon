# @carbon/shop-floor

The MES operator screens, shared by the MES and the ERP method editor's shop floor preview: the job operation screen, the assembly screen and the inspection lot screen, each whole, and the card a part mention opens. Presentational: data and callbacks in. The MES passes its fetchers, record windows and dialogs; the ERP preview passes a sample job and in-memory handlers.

## The rules are the test titles

```bash
pnpm --filter @carbon/shop-floor exec vitest list
```

## The host and slot contract

- A host mounts a whole screen: `JobOperationRun`, `AssemblyRun` or `InspectionRun`. It passes data, callbacks and slots (`ReactNode` props and `render*` functions), never its own layout. A slot left out draws the screen's empty state.
- `src/ui/index.ts` exports only the screens, their prop and data types, their providers and config, the pieces a host draws inside a slot, and the header family the MES's other work screens use. Layout parts (`OperatorScreen`, `StepRow`, `ProcedureLayout`, the assembly and inspection bodies) stay inside. The `shop-floor-ui-surface` check holds that list, and fails an app import past `package.json` `exports`.
- If a screen lacks something a host needs, add a prop or a slot to its `*Run` screen. Do not export a layout part.
- `phone?` on each screen: the MES sets it from `useViewport`, so only one chrome (header, or app bar and bottom bar) mounts and a slot's ids, test ids and timer forms exist once. The ERP preview leaves it out: both chromes mount and the `op-*` classes pick one inside the device frame. `renderTimer(type, chrome)` says which chrome (`header` or `appBar`) a slot draws for.

## Rules no test proves yet

- A step row's Update and Delete are enabled only for the user who recorded it (`StepRow`, `userId`). A result step (an Inspection step whose spec records results) is the exception: any operator may delete it, and the row shows the host's `renderResults` and a Results button.
- A step's kit parts (`InstructionsConfig.kitParts`, by step id) list under it in the Instructions and Details steps, as the assembly screen's "From kit" rows: read only, never issued there and never holding the step.
- When the operator records a step, the next unrecorded row scrolls into view and its action takes focus; a change of record set moves nothing (`useAdvanceOnRecord`).
- An empty description (`{}`, an empty doc, or the text "{}") renders nothing (`hasStepDescription`).
- The screens lay out with the `op-sm`, `op-md`, `op-lg`, `op-xl`, `op-max-md` and `op-max-lg` variants (`packages/config/tailwind/theme.css`), never `md:` or `lg:`. Each reads the viewport, or inside an `OPERATOR_SCREEN_CONTAINER` (the ERP preview's device frame) that frame's width.
- The assembly screen's media heights read `--op-vh` (one hundredth of the frame's height), else the viewport's `1vh`. The ERP preview sets it from the frame.
- The assembly screen draws no 3D viewer and keeps no data: the host passes the playback (`reference.playback`), a model slide's viewer (`reference.renderModel`) and the Model and Notes tabs (`model`, `notes`). With none, a model slide reads "Model unavailable".
- The inspection screen keeps no lot data and posts nothing: the matrix sends each save through the host's `send` (`InspectionScreenProvider`). The drawing is the host's `drawing` node.
- The Instructions tab (`ProcedureLayout`) follows its content: steps with images fill the main pane one at a time beside the checklist, a rich instruction fills it, else one column. Below `op-md` the checklist leads.
- `JobOperationRun` draws no data it waits for: the host's `procedure` (`Deferred`) calls `render` when the steps arrive and draws `fallback` until then.
- A mention chip peeks its card on hover after a short delay and opens it on click, Enter or Space. With no `renderMention` the chips are plain text (`MentionLinks`).

## Where to start reading

- The job operation screen: `src/ui/JobOperationRun.tsx`. Its config: `InstructionsConfig` (`src/ui/context.tsx`). Timers: one per planned work type (`operationTimerTypes`, `src/operation.ts`).
- The assembly screen: `src/ui/assembly/AssemblyRun.tsx`. Its rules: `issuedForUnit` and `assemblyBarItems` (`src/assembly.ts`).
- The inspection screen: `src/ui/inspection/InspectionRun.tsx`. `mode` `operation` is a job operation's lot; `verdict` a receipt or manual lot. A host wraps it in `InspectionScreenProvider` and derives the lot with `useInspectionLotState`.
- The chrome: `src/ui/ScreenHeader.tsx` (`ScreenHeader` from `op-md`, `ScreenAppBar` below it). The MES's dispatch and service screens use it through `MesHeader`, `MesAppBar` and `MesBottomBar`.
- Part mentions: the host's `renderMention` composes `MentionCard` (`src/ui/MentionCard.tsx`). `materialForItem` picks the job row (`src/mention.ts`).
- The correction prompt's card: `CorrectionSummary` (`src/ui/CorrectionSummary.tsx`). The MES's `CorrectionPrompt` and the ERP preview's sample prompt draw it in their own dialogs.
- The data shapes: `src/types.ts`, `src/ui/inspection/types.ts`.
- The MES mounts: `apps/mes/app/components/JobOperation/JobOperation.tsx`, `apps/mes/app/components/AssemblyView.tsx`, and `InspectionView` and `ManualInspectionView` in `apps/mes/app/components/Inspection/`. The ERP mounts: `apps/erp/app/modules/items/ui/MethodEditor/ShopFloorPreview.tsx`, `ShopFloorPreview.assembly.tsx` and `ShopFloorPreview.inspection.tsx` beside it.

## Domain terms

- Record set — the records of one unit (serial) or one pass (`recordIndex`). `records` holds the shown set's records by step id.
- `measurementInRange` — the one limits check. Both limits are inclusive; a missing limit does not bound.
- `@carbon/shop-floor` and `@carbon/shop-floor/ui` — the root has the types and pure functions; the screens are in `./ui`. No other entry point.

## Never

- Import from an app (`~/…`, `#/…`), fetch, upload, or read Supabase here: the host does, and passes a callback.
- Resolve a storage path here: the host passes `resolveImageUrl`.
- Copy a screen back into an app, or export a layout part for one to compose.

## How it connects

- mes — renders it with its record windows, the Task completion submit, `getPrivateUrl`, its Start/Stop form (`StartStopButton` in `Controls`, as `renderTimer`) and its Issue and Scrap dialogs.
- erp — the method editor's shop floor preview: the same screens with a sample job, timers kept in state, a mention card from the method's own parts and tools, and the operation's parts and tools as a job operation's materials. An inspection operation shows a sample lot of its inspection plan, judged in memory with `@carbon/database/inspection-verdict`.
- @carbon/config — the `op-*` variants.
- @carbon/database — the inspection rows' types, the verdict rules (`inspection-verdict`) and `round`.
- @carbon/locale — strings are Lingui macros. The package is in the ERP and MES catalogs (`lingui.config.js`).

## Typecheck and tests

```bash
pnpm exec turbo run typecheck --filter=@carbon/shop-floor
pnpm --filter @carbon/shop-floor test
```

A changed prop also needs the apps that render it: `erp`, `mes`.
