# @carbon/shop-floor

The MES operator screen's Instructions view, shared by the MES and the ERP method editor's shop floor preview. Presentational: data and callbacks in. The MES passes its fetchers and record windows; the ERP preview passes a sample job and in-memory handlers.

## The rules are the test titles

```bash
pnpm --filter @carbon/shop-floor exec vitest list
```

## Rules no test proves yet

- A step row's Update and Delete are enabled only for the user who recorded it (`StepRow`, `userId`).
- When the operator records a step, the next unrecorded row scrolls into view and its action takes focus; a change of record set moves nothing (`useAdvanceOnRecord`).
- An empty description (`{}`, an empty doc, or the text "{}") renders nothing (`hasStepDescription`).
- The side column shows from `lg` only, as on the MES; below it the work instruction is the whole tab. `lg` is the viewport's, or with `respondTo="container"` the width of the nearest `OPERATOR_SCREEN_CONTAINER` (the ERP preview's device frame).

## Where to start reading

- The whole tab: `OperationInstructions` in `src/ui/OperationInstructions.tsx`.
- What a host passes in: `InstructionsConfig` in `src/ui/context.tsx`. The data shapes: `src/types.ts`.
- One step: `StepRow` (`variant` `compact` in the Instructions tab, `default` with the recorded value as `children` in the MES Details tab).
- The MES mount: the `procedure` tab and the Details tab steps in `apps/mes/app/components/JobOperation/JobOperation.tsx`.

## Domain terms

- Record set — the records of one unit (serial) or one pass (`recordIndex`). `records` holds the shown set's records by step id.
- `measurementInRange` — the one limits check. Both limits are inclusive; a missing limit does not bound.
- `@carbon/shop-floor` and `@carbon/shop-floor/ui` — the root has the types and pure functions; the components are in `./ui`.

## Never

- Import from an app (`~/…`, `#/…`), fetch, upload, or read Supabase here: the host does, and passes a callback.
- Resolve a storage path here: the host passes `resolveImageUrl`.
- Copy this view back into an app.

## How it connects

- mes — renders it with its record windows, the Task completion submit and `getPrivateUrl`.
- erp — the method editor's shop floor preview.
- @carbon/locale — strings are Lingui macros. The package is in the ERP and MES catalogs (`lingui.config.js`).

## Typecheck and tests

```bash
pnpm exec turbo run typecheck --filter=@carbon/shop-floor
pnpm --filter @carbon/shop-floor test
```

A changed prop also needs the apps that render it: `erp`, `mes`.
