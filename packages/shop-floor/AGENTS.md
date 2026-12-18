# @carbon/shop-floor

The MES operator screen, shared by the MES and the ERP method editor's shop floor preview: its shell, header and tabs, the job's context row, the dock, the Instructions view, the card a part mention opens, the assembly screen and the inspection lot screen. Presentational: data and callbacks in. The MES passes its fetchers, record windows and dialogs; the ERP preview passes a sample job and in-memory handlers.

## The rules are the test titles

```bash
pnpm --filter @carbon/shop-floor exec vitest list
```

## Rules no test proves yet

- A step row's Update and Delete are enabled only for the user who recorded it (`StepRow`, `userId`). A result step (an Inspection step whose spec records results) is the exception: any operator may delete it, and the row shows the host's `renderResults` and a Results button.
- When the operator records a step, the next unrecorded row scrolls into view and its action takes focus; a change of record set moves nothing (`useAdvanceOnRecord`).
- An empty description (`{}`, an empty doc, or the text "{}") renders nothing (`hasStepDescription`).
- The screen lays out with the `op-sm`, `op-md`, `op-lg`, `op-xl`, `op-max-md` and `op-max-lg` variants (`packages/config/tailwind/theme.css`), never `md:` or `lg:`. Each reads the viewport, or inside an `OPERATOR_SCREEN_CONTAINER` (the ERP preview's device frame) that frame's width, so one class set lays out both.
- The assembly screen's media heights read `--op-vh` (one hundredth of the frame's height), else the viewport's `1vh`. The ERP preview sets it from the frame.
- The assembly screen draws no 3D viewer and keeps no data: the host passes the animated playback (`AssemblyReference` `playback`), a model slide's viewer (`renderModel`) and the Model and Notes tabs' content. With none, a model slide reads "Model unavailable".
- The inspection screen keeps no lot data and posts nothing: the measurement matrix sends each save through the host's `send` (`InspectionScreenProvider`) and reads the MES routes' response bodies from it. The drawing is the host's `drawing` node; the package draws no PDF or model.
- The side column of the Instructions tab shows from `op-lg` only; below it the work instruction is the whole tab.
- A mention chip peeks its card on mouse hover after a short delay and opens it with the host's actions on click, Enter or Space. With no `renderMention` the chips are plain text (`MentionLinks`).

## Where to start reading

- The whole tab: `OperationInstructions` in `src/ui/OperationInstructions.tsx`.
- What a host passes in: `InstructionsConfig` in `src/ui/context.tsx`. The data shapes: `src/types.ts`.
- One step: `StepRow` (`variant` `compact` in the Instructions tab, `default` with the recorded value as `children` in the MES Details tab).
- The shell: `OperatorScreen` (a `Tabs` grid of named areas), `OperatorScreenHeader`, `OperatorScreenTabs`, and the context row `OperationContext` of `OperationFact`s, in `src/ui/OperatorScreen.tsx`.
- The dock: `Dock`, `DockBody`, `DockFacts`, `WorkTypeToggle`, `DockStart` and `DockActions` in `src/ui/Dock.tsx`. The host puts its own start control inside `DockStart`.
- Part mentions: `MentionLinks` (`src/ui/MentionLinks.tsx`) calls the host's `renderMention`, which composes `MentionCard` and its parts (`src/ui/MentionCard.tsx`). `materialForItem` picks the job row for a mentioned part (`src/mention.ts`).
- The assembly screen: `src/ui/assembly/`. `AssemblyScreen` holds `AssemblyHeader`, `AssemblyStepsBar`, then `AssemblyBody` with `AssemblyJobPanel`, `AssemblyMain` (`AssemblyTabs`, `AssemblyDetails` with `AssemblyReference` and `AssemblyCurrentStep`) and `AssemblySidebar` (`AssemblySection`s of `AssemblyPartRow`, `AssemblyToolRow`, `AssemblyParameterRow`, and `AssemblyStepActions` as its footer). Its rules: `issuedForUnit` and `assemblyBarItems` (`src/assembly.ts`).
- The inspection screen: `src/ui/inspection/`. A host wraps it in `InspectionScreenProvider` (`InspectionScreenConfig`: `send`, the company, `headerStart`), derives the lot with `useInspectionLotState`, and arranges `InspectionLotHeader` (its `back` link, `InspectionTimerButton`s in its `timers` slot, `InspectionLotActions` or `InspectionHeaderAction`s as children), then `InspectionLotBody` with `InspectionLotMetaBar` (`InspectionLotProduction` in its `details` popover), and on phones `InspectionLotPhoneBar`. The matrix is `InspectionMeasurementMatrix`; `PassFailButtons` is shared with the MES step rows. `isUnsampleableEntityStatus` is at the root (`src/inspection.ts`).
- The MES mount: `apps/mes/app/components/JobOperation/JobOperation.tsx` and `components/PartMention.tsx`; for an assembly, `apps/mes/app/components/AssemblyView.tsx`. The ERP mount: `SampleRun` in `apps/erp/app/modules/items/ui/MethodEditor/ShopFloorPreview.tsx`; for an assembly, `SampleAssemblyRun` in `ShopFloorPreview.assembly.tsx`. For an inspection, the MES mounts are `InspectionView` and `ManualInspectionView` (`apps/mes/app/components/Inspection/`, inside `MesInspectionScreen`) and the ERP one is `SampleInspectionRun` in `ShopFloorPreview.inspection.tsx`.

## Domain terms

- Record set — the records of one unit (serial) or one pass (`recordIndex`). `records` holds the shown set's records by step id.
- `measurementInRange` — the one limits check. Both limits are inclusive; a missing limit does not bound.
- `@carbon/shop-floor` and `@carbon/shop-floor/ui` — the root has the types and pure functions; the components are in `./ui`.

## Never

- Import from an app (`~/…`, `#/…`), fetch, upload, or read Supabase here: the host does, and passes a callback.
- Resolve a storage path here: the host passes `resolveImageUrl`.
- Copy this view back into an app.

## How it connects

- mes — renders it with its record windows, the Task completion submit, `getPrivateUrl`, its Start/Stop form and its Issue and Scrap dialogs. `Controls` there is `Dock` published as the MES bottom bar.
- erp — the method editor's shop floor preview: the same parts with a sample job, a timer kept in state, and a mention card from the method's own parts and tools. An inspection operation shows a sample lot of its inspection plan, judged in memory with `@carbon/database/inspection-verdict`.
- @carbon/config — the `op-*` variants.
- @carbon/database — the inspection rows' types, the verdict rules (`inspection-verdict`) and `round`.
- @carbon/locale — strings are Lingui macros. The package is in the ERP and MES catalogs (`lingui.config.js`).

## Typecheck and tests

```bash
pnpm exec turbo run typecheck --filter=@carbon/shop-floor
pnpm --filter @carbon/shop-floor test
```

A changed prop also needs the apps that render it: `erp`, `mes`.
