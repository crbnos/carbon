# Move `@carbon/form` onto RVF 8

> Status: implemented
> Author: Claude (with Sid)
> Date: 2026-11-25

## TLDR

`@carbon/form` runs on its own fork of remix-validated-form. The fork has no dirty state and cannot reset one field. Its store has no tests, and it has 7 known defects that people worked around instead of fixing.

This spec replaces the engine inside `@carbon/form` with RVF 8 (`@rvf/react`), the maintained successor of the same library. `@carbon/form`'s API stays the same, so no app form changes in phase 1, and the UI must not change. Behavior tests written against today's engine guard that rule. Phase 2 uses the new engine to fix the lookup race in 56 change handlers. Each lookup becomes a query keyed by the picked value, and its answer fills only the fields that the person did not change. A lookup no longer overwrites what a person typed, and a stale answer no longer lands.

## Overview diagram

```mermaid
flowchart LR
    subgraph Before
        B1["711 app forms"] --> B2["@carbon/form API"]
        B2 --> B3["Forked engine, no dirty state"]:::hot
    end
    subgraph After
        A1["711 app forms"] --> A2["@carbon/form API"]
        A2 --> A3["Carbon layer"]:::new
        A3 --> A4["RVF 8 engine"]:::new
    end
    classDef hot stroke-width:3px
    classDef new stroke-dasharray:4 3
```

## Problem Statement

### The engine is a fork that Carbon maintains alone

`@carbon/form`'s engine is about 3,900 lines. The store (`internal/state/createFormStore.ts`) and `ValidatedForm.tsx` are the two largest files. The engine has 4 test files, and none of them tests the store or `ValidatedForm`. Carbon made 24 commits to the engine internals in 2026. The upstream library, RVF, rewrote this engine in version 6 and now has 47 test files with 435 cases.

The fork lacks two things that forms need:

1. **Dirty state.** The engine cannot tell whether a person changed a field. The unsaved-changes prompt in `Submit` uses touched fields instead (`packages/form/src/components/Submit.tsx:53`). So a field that only received focus, or that a component set on mount, counts as a change.
2. **A single-field reset.** The engine cannot give one field a new default. A form that fills fields from a lookup cannot mark them as "not changed yet".

### Seven defects people worked around

`.ai/lessons.md` held 7 entries that described defects as rules to follow. Claude deleted them on 2026-11-25, at the user's request. Defects 1 to 5 are in the engine or in `@carbon/form`'s components, and this spec fixes them. Defects 6 and 7 were stale documentation, and the deletion fixed them:

1. **Twin forms share one store.** `cond ? <ValidatedForm A/> : <ValidatedForm B/>` reuses one store. The store seeds controlled-field defaults only on its first hydration, so after a switch, branch A's selects show blank and the submit fails. The workaround was a `key` on each form (`AffectedItemForm`).
2. **A programmatic submit needs a submitter.** `ValidatedForm`'s submit handler returns early unless `nativeEvent.submitter` belongs to the form. So `form.requestSubmit()` without a button does nothing (`InputOTP` auto-submit on `/mfa` and `/verify`).
3. **A UI-only controlled field starts empty.** A `SelectControlled` with only a `value` prop registers no initial value in a real browser (`PaymentForm`). The workaround was to put the value in `defaultValues` too.
4. **`SelectControlled` clears a value that differs from the default on mount.** `SelectControlled` copies `value` into the store in an effect after mount. Radix then reads `""` from its native select and writes `""` back (the quote-to-order confirm step).
5. **A controlled field's starting value must equal its default.** On mount, `Combobox` calls `setValue` with its value. If that value differs from the default by `!==` (`""` against `undefined`), the field becomes touched. The unsaved-changes prompt then appears with nothing changed (an RMA line).
6. **`ValidatedForm` documentation contradicted itself.** A lesson said to wrap the schema with `validator()`. `packages/form/AGENTS.md` says to pass the raw schema. The guide is correct for today's code.
7. **A fixed defect stayed written down.** react-aria compares `formatOptions` by reference. `packages/react/src/Number.tsx` already stabilizes it, but the lesson still told people to work around it.

Defects 3, 4 and 5 have one cause. Controlled fields copy their value into the store in an effect after mount (`rerender-derived-state-no-effect`). The store then disagrees with the defaults for one render, and the disagreement becomes an empty value or a false touch.

### The lookup race

56 change handlers in about 40 ERP form files look up data when a person picks a value. Each handler writes the answer into React state outside the form. 45 of them can overwrite a field that the person typed during the lookup, and 49 have no guard against a stale answer. An end-to-end test found the purchase order line case: the receive test saved quantity 1 instead of 10. Phase 2 of this spec fixes it.

## Proposed Solution

The work has 3 phases. Each phase ends with a commit and a verification. Phase 1 must show no visible change.

### Phase 0: lock today's behavior

Before the engine changes, write behavior tests for `@carbon/form` against today's engine, in `packages/form/src/behavior/` (jsdom and Testing Library, like `packages/react`). Each test renders a real `ValidatedForm` with real field components and checks what a person sees:

1. **Validation timing.** No error before blur. An error on blur. The error updates while typing after a touch. All errors show after a submit.
2. **Focus on error.** A failed submit focuses the first invalid field, except with `disableFocusOnError`.
3. **Server errors.** A `validationError` from the action lands on its field, for a navigation form and a `fetcher` form, and the typed values stay.
4. **Required and optional markers.** `isFieldOptional` marks optional fields from the validator.
5. **Disabled and read-only forms.** `isDisabled` and `isReadOnly` reach every field.
6. **The submit shortcut** submits the focused form.
7. **Auto-select** picks the only option of a select.
8. **Inline labels** render as today.
9. **After a submit.** `resetAfterSubmit` and `onAfterSubmit` run as today.
10. **Field arrays.** Add and remove keep the other items' values.
11. **Default values.** Every field component shows its `defaultValues` entry on the first render.
12. **The unsaved-changes prompt** appears after a real change and blocks a navigation away.

Each of defects 1 to 5 also gets a test that states the correct behavior. On today's engine these tests fail, so they use `it.fails` until phase 1.

The end-to-end suite (in the closed harness) also runs and passes at the end of phase 0. The plan records its result as the baseline.

### Phase 1: swap the engine

`@carbon/form` keeps its public API: `ValidatedForm` and its props, the 47 field components, `useField`, `useControlField`, `useUpdateControlledField`, `useFormContext`, `useIsSubmitting`, `useFieldArray`, `validator`, `validationError` and the types. Inside the package:

| Today | After |
| --- | --- |
| `internal/state/createFormStore.ts`, `controlledFields.ts`, `arrayUtil.ts`, `fieldArray.tsx` | RVF's store, controlled fields and field arrays |
| `ValidatedForm.tsx` | A wrapper on `@rvf/react`'s `useForm`: it maps Carbon's props (`validator`, `onAfterSubmit` → `onSubmitSuccess`, `fetcher`, `method`, `action`, `resetAfterSubmit`) and provides the Carbon layer. It posts through React Router's `useSubmit` or the `fetcher`. |
| `hooks.ts`, `internal/hooks.ts`, `userFacingFormContext.ts`, `state/formStateHooks.ts` | The same hooks, written on RVF's current API (`useField(name)`, `form.value`, `form.setValue`, `form.transient`), not on RVF's compatibility hooks |
| `internal/getInputProps.ts`, `internal/logic/*`, `internal/util.ts`, `internal/MultiValueMap.ts` | Deleted: RVF does this |
| `server.ts`, `validation/*`, `zod.ts` | `validationError` and `validator(schema).request(...)` keep their signatures and use RVF's `parseFormData` |
| `isFieldOptional.ts`, `inlineField.ts`, `submitShortcutRegistry.ts`, `AdditionalValidators.tsx`, `autoSelectSingleOption.ts`, `FormErrorAlert.tsx`, `formStateContext.ts` | Kept: the Carbon layer, moved onto RVF's state |

The phase also changes 5 things that RVF requires:

1. **Field arrays use brackets.** `ArrayNumeric` writes `${name}[${index}]`, not `${name}.${index}`. It is in 4 line forms: `QuoteLineForm`, `SalesRFQLineForm`, `PurchasingRFQLineForm` and `SupplierQuoteLineForm`. Their actions must parse the same array. `Array` already writes brackets.
2. **No form reached by its id.** 3 app call sites pass a form id to `useControlField`, `useFormContext` or `useUpdateControlledField`. Each one moves inside its form.
3. **`validateField` stays.** RVF has no `validateField`. The Carbon layer builds it on RVF's `validate()`, which returns the errors by field, so its one caller (`apps/erp/app/components/Form/FormLayout.tsx`) does not change.
4. **Controlled fields read the store.** Controlled fields read their value from RVF instead of copying a prop into the store in an effect. This fixes defects 3, 4 and 5.
5. **The unsaved-changes prompt uses dirty state.** `Submit` asks RVF whether the person changed a field, not whether a field received focus.

One configuration change goes with the swap: `@carbon/form` depends on `@rvf/react` 8.1.4, pinned to the exact version. It does not use `@rvf/react-router`. That package's published build copies parts of `@rvf/react` and a second immer into itself, so the bundler cannot remove them (11.5 kB against 7.2 kB gzipped). It also loads a second React Router in Node. Without it, server rendering and the tests need no configuration.

At the end of phase 1, the `it.fails` markers come off. All behavior tests pass, and the end-to-end suite passes on 3 runs in a row.

### Phase 2: lookups keep typed values

The lookup forms keep their fields in React state. That state also feeds their tax amounts, tier prices and titles, so the fields stay in it. Each of the 56 lookup handlers becomes a declaration. The form states five things:

1. **The key:** the values that the lookup depends on, for example the item, the supplier and the location.
2. **The query:** a read function that returns the answer for one key.
3. **The values:** the state that the form renders its fields from.
4. **The fields:** a function that maps the answer to the values that it fills.
5. **The fill:** a function that writes the filled values into the state.

`@carbon/form` exports one hook for this, `useAutofillQuery()`. It runs the query with TanStack Query, which both apps already provide. Example for the purchase order line:

```tsx
const autofill = useAutofillQuery({
  key: ["purchase-order-line", itemId, supplierId, locationId],
  enabled: Boolean(itemId),
  query: () => getPurchaseLineDefaults(carbon, { itemId, supplierId, locationId }),
  values: itemData,
  fields: (answer) => ({
    description: answer.description,
    supplierUnitPrice: answer.unitPrice,
    purchaseUom: answer.unitOfMeasure,
    purchaseQuantity: answer.minimumQuantity
  }),
  onFill: (patch, answer) => {
    setItemData((current) => ({ ...current, ...patch }));
    setLineType(answer.lineType);
  }
});
```

The hook applies these rules:

1. **An answer belongs to its key.** The hook uses only the answer for the current key. An answer for an earlier pick never lands, so no handler needs a run number or a ref.
2. **The hook records the values at the pick.** It records them again after each fill.
3. **A changed field keeps its value.** When an answer arrives, the hook puts a field in the patch only if its value still matches the record. A value typed before the pick takes the answer. A value typed during the lookup wins.
4. **The opening key fills nothing.** The hook does not run the query for the key that the form opens with. An edit form keeps its saved values until the person picks again.
5. **The picker shows the lookup.** `autofill.isFetching` goes to the picker's `isLoading` prop. The picker shows its spinner and `aria-busy`. `CreatableCombobox` gets the `isLoading` prop that `Combobox` already has.
6. **A failed lookup says it could not load the details, and why.** The hook shows "Couldn't load the details" with `toastError`, which adds the error's reason as a second line. A form that needs its own wording passes `errorMessage`. It fills nothing.
7. **Side state goes in the fill.** `onFill` receives the answer too, for state that is not a field (the line type, a tax setter).

The query key starts with an `autofill` prefix and the company id, like the keys in `@carbon/query/cache`. A company switch removes these queries with the loader queries.

Each handler's fetch code moves into a named read function, next to the form or in its module's service. A form then has no async change handler. Its tax, pricing and title code does not change. The purchase order line moves first. The other handlers follow one module per commit.

**The gate for phase 2: every form that it changes still works.** Each moved form gets a browser check: pick a value, see the fields fill, type during a slow lookup, and save. A form that fails its check blocks the merge.

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| The engine | RVF 8 (`@rvf/react` 8.1.4), without `@rvf/react-router` | It keeps `@carbon/form`'s API, Carbon's form posts and its `zod-form-data` validators. Research: `.ai/research/form-engine-rvf.md`. The adapter added 4.3 kB gzipped that the bundler cannot remove, and a second React Router in Node. |
| What app forms call | `@carbon/form`'s API, unchanged | Resolved with the user (Open Questions 1). |
| How the forms switch | All 711 at once, gated by tests | Resolved with the user (Open Questions 2). One engine in the package at any time. |
| The lookup fix | Phase 2 of this spec | Resolved with the user (Open Questions 3). |
| Branch | `feat/carbon-testing` | Resolved with the user (Open Questions 4). |
| A value typed before a pick | The pick's value wins | Resolved with the user earlier on 2026-11-25 (Open Questions 5). |
| Fields during a lookup | Editable, and a typed value wins | Resolved with the user earlier on 2026-11-25 (Open Questions 6). |
| Where the lookup's loading state shows | On the picker only | Resolved with the user earlier on 2026-11-25 (Open Questions 7). |
| The lookup pattern | A query keyed by the pick, whose answer fills only the unchanged fields | Resolved with the user (Open Questions 8). React Hook Form's `keepDirtyValues` and TanStack Query's keyed answers set the two rules. Research: `.ai/research/form-lookup-defaults.md`. |
| Where the lookup hook lives | `@carbon/form`, with `@carbon/query` as a workspace dependency | It serves forms, and `@carbon/form` has Lingui for its toast and the React test setup. It takes the company-scoped key from `@carbon/query/cache`. Both apps already provide a TanStack Query client. |
| What the hook fills | The form's React state, through `onFill` | Resolved with the user (Open Questions 10). The lookup forms derive tax, tier prices and titles from that state. Moving the fields into the form store would rewrite that code in 56 forms. |
| The key that a form opens with | Fills nothing | The handlers run today only on a pick. An edit form must keep its saved price and quantity. |
| The phase 2 gate | Every moved form passes a browser check | Resolved with the user (Open Questions 9). |
| Inside `@carbon/form`, RVF's compatibility hooks or its current API | The current API | RVF marks its compatibility hooks deprecated. The Carbon layer hides the choice from apps. |
| Reads inside event handlers | `form.transient` | A handler reads the latest state without a subscription (`rerender-defer-reads`). |
| Controlled field values | Read from the store, never copied in an effect | The effect copy causes defects 3, 4 and 5 (`rerender-derived-state-no-effect`). |
| The `@carbon/form` barrel (`index.tsx` exports all, `server.ts` too) | Out of scope | Changing import paths touches 424 files, and the user chose no app changes. The ERP build bundles the package (`noExternal: true`), so the bundler drops unused exports. |
| Version pinning | Exact versions for `@rvf/*` | One maintainer releases RVF. A pinned version changes only on purpose. |
| Multi-tenancy (heuristic 1) | N/A: no tables | Client and form code only. |
| Service shape (heuristic 2) | N/A: no service functions | Route actions keep their calls. |
| RLS coverage (heuristic 3) | N/A: no tables | No policy changes. |
| Permission scoping (heuristic 4) | N/A: no route changes | |
| Form pattern (heuristic 5) | Every form keeps `ValidatedForm`, its validator and its route action | The swap is inside the package. |
| Module layout (heuristic 6) | Files stay in `packages/form/src`. Phase 1 deletes the engine files and keeps the Carbon layer. | |
| Backward compatibility (heuristic 7) | The public API of `@carbon/form` is frozen for this spec | App code does not change in phase 1. Phase 2 changes only the lookup forms. |

## Data Model Changes

N/A. The spec changes client and form code only.

## API / Service Changes

N/A. Server functions and route actions keep `validator(schema).request(...)` and `validationError(...)` with the same signatures.

## Closest Sibling

RVF 8 itself is the sibling: the library that Carbon forked `@carbon/form` from, rewritten upstream. The spec copies its API for the engine and keeps Carbon's layer on top. The deviations are Design Decisions above: Carbon's API stays frozen, the Carbon layer stays, and Carbon's components get the fixes for defects 1 to 5.

## UI Changes

Phase 1 has no visible change, by rule. A difference in what a person sees is a regression and blocks the merge, except the 4 fixes below. Phase 2 adds the spinner on a picker while its lookup runs.

The fixes that a person notices:

1. The unsaved-changes prompt appears only after a real change.
2. Selects in a switched or derived form show their value.
3. A typed quantity or price survives a lookup.
4. An auto-submitting code field (`/mfa`, `/verify`) shows its error.

## Acceptance Criteria

- [ ] Phase 0: the 12 behavior tests pass on today's engine. The 5 defect tests fail as expected (`it.fails`).
- [ ] Phase 0: the end-to-end suite passes, and the plan records the run as the baseline.
- [ ] Phase 1: the 12 behavior tests pass on RVF with no change to the tests.
- [ ] Phase 1: the 5 defect tests pass with `it.fails` removed.
- [ ] Phase 1: `git diff` shows no change outside these places:
  1. `packages/form`.
  2. `packages/react`, for the `CreatableCombobox` prop.
  3. The 2 Vite configs, the package manifests and the lockfile.
  4. The 4 `ArrayNumeric` forms and the 3 files that pass a form id.
- [ ] Phase 1: the ERP and MES typecheck, and `@carbon/form`'s tests pass.
- [ ] Phase 1: server rendering of a form page in `crbn up` dev mode logs no "must be used within a data router" error.
- [ ] Phase 1: the end-to-end suite passes on 3 runs in a row. The one allowed failure is the known lookup race (the receive test saves quantity 1), which phase 2 fixes.
- [ ] Phase 1: a browser pass shows no visible change, except the 4 fixes in UI Changes, on one form of each kind:
  1. A modal create form.
  2. A detail form.
  3. A line form with a lookup.
  4. A fetcher form.
  5. A form with a field array.
  6. The `/mfa` code form.
- [ ] Phase 1: the plan measures the ERP client build's JavaScript before and after. Growth over 10 kB gzipped needs the user's sign-off.
- [ ] Phase 2: on a purchase order line, the line saves a quantity typed while the lookup runs. (The test delays the supplier part request by 2 seconds.)
- [ ] Phase 2: a price typed before a pick takes the picked item's price.
- [ ] Phase 2: an answer for an earlier pick never lands, whether it arrives first or last.
- [ ] Phase 2: an edit form that opens with a saved line keeps its saved values.
- [ ] Phase 2: the picker shows a spinner and `aria-busy` while its lookup runs, and a failed lookup shows a toast.
- [ ] Phase 2: all 56 handlers use `useAutofillQuery`, and no ERP form has an async change handler that fills fields.
- [ ] Phase 2: every moved form passes its browser check: pick, fill, type during a slow lookup, save.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| A behavior that no test covers changes in phase 1 | High | The 12 behavior tests, the end-to-end suite and the browser pass over one form of each kind. A difference blocks the merge. |
| RVF keeps a controlled field's value when it unmounts, and today's engine clears it | Med | A behavior test covers a conditional field. The Carbon layer clears the value on unmount where a form relies on it. |
| One maintainer releases RVF | Med | Exact version pins. The Carbon layer keeps RVF behind `@carbon/form`'s API, so another engine can replace it. |
| Node loads a second React Router | Low | Phase 1 removed the cause: `@carbon/form` does not use `@rvf/react-router`. An acceptance criterion checks the dev server log. |
| A cached answer shows an old price | Low | The lookup queries have no stale time. The hook shows a cached answer and fills again from the fresh one, only into unchanged fields. |
| The PR holds phase 0, 1 and 2 and the testing work | Med | One commit per phase step and per module in phase 2, each with its typecheck and tests. |
| A lookup handler's side state (`setLineType`, tax, configuration) is lost when its handler goes | Med | The plan lists each handler's side state from the survey. `onFill` receives the answer for it. |
| A moved form fills a field the old handler did not fill, or misses one | Med | Each read function returns what the handler set before. Each moved form gets a browser check. |

## Open Questions

> HARD STOP: Do not proceed with implementation until these are answered.

- [x] After the swap, what do app forms call? — **Answer:** `@carbon/form`'s API, unchanged. `@carbon/form` implements its hooks on RVF's current API inside the package. No app file changes for the engine swap, and RVF stays replaceable.
- [x] How do the 711 forms switch to the new engine? — **Answer:** all at once, in one change. The package holds one engine at any time. Behavior tests on today's engine come first. It merges only when the same tests pass on RVF, the end-to-end suite passes, and a browser pass finds no difference.
- [x] Does this spec also move the 56 lookup handlers onto the form? — **Answer:** yes, as phase 2. Phase 1 swaps the engine with no visible change. Phase 2 moves each lookup form's fields into the form, the purchase order line first.
- [x] Which branch holds the swap? — **Answer:** `feat/carbon-testing`. One PR holds the tests and the fixes they need.
- [x] A value typed before a pick: keep it, or take the pick's value? — **Answer:** take the pick's value. Only a change made after the pick is kept.
- [x] Can a person type into the fields while a lookup runs? — **Answer:** yes. The fields stay editable, and a value typed during the lookup wins.
- [x] Where does the lookup's loading state show? — **Answer:** on the picker only, with its spinner and `aria-busy`.
- [x] Which pattern do the lookups use? — **Answer:** a query keyed by the picked values, with defaults that fill only the fields the person did not change. This replaces the planned `useFillFromLookup`, a guarded change handler with a run number.
- [x] What must phase 2 prove? — **Answer:** every form that it changes still works. Each moved form gets a browser check before the merge.
- [x] Does the hook fill the form store or the form's React state? — **Answer:** the React state. The lookup forms derive tax, tier prices and titles from it, so it stays the source of the fields.

## Research

- `.ai/research/form-engine-rvf.md`: the 3 candidates, the trials and the findings that change the work.
- `.ai/research/form-lookup-defaults.md`: how form libraries fill fields from data that arrives late.

## Changelog

- 2026-11-26: Implemented. Final checks on `feat/carbon-testing` with `origin/main` merged in: the official suite passed 3 of 3 runs (10 of 10 each, 2m 11s, 2m 5s, 1m 59s). Package tests: `@carbon/form` 105, `@carbon/query` 50, `@carbon/react` 203, `@carbon/testing` 3, `@carbon/checks` 871. Typechecks: `@carbon/form`, `@carbon/query`, `@carbon/react`, `@carbon/testing`, `@carbon/ee`, `erp`, `mes`. The playbook has 38 PASS and 2 SKIP (`QuoteMaterialForm` and `JobMaterialForm`: no route renders them). A value typed during a held lookup was kept and saved on the purchase order line (7), the quote line (a description) and the job (12). Fixes found during the final checks:
  - The end-to-end harness reads idle from React Router state (`window.__reactRouterDataRouter`), not from attributes the app sets. The revalidation hold subscribes to the router and runs after the save ends.
  - A harness tap that saves waits for `aria-busy` on the control and its form (`ValidatedForm` sets it while it submits), or for a router submission. Then it waits for idle.
  - `useRuleViolations` returns `violationModal`, an element, not a component. The component made a new type each render, so React remounted the dialog. The modal is always rendered and takes `open`, so it can animate closed. 21 call sites changed.
  - `useFieldOfForm(formId, name)` in `@carbon/form` reads and writes one field of a form by its id, outside that form. `useProcessWorkCenter` from `main` uses it.
  - The 5 `useNextItemId` forms set `isReadOnly`, not `isDisabled`, on the id field during the read. A disabled input is not in the form data.
  - The harness receipt post waits for the rule question or for its dialog to close. It checked once, before the question opened.

- 2026-11-25: A failed lookup shows "Couldn't load the details" with the error's reason through `toastError`. `errorMessage` is optional, for a form that needs its own wording; no form passes one today. An earlier required per-form title was removed at the user's request. The purchase order line's read function now throws on an item read error.
- 2026-11-25: The hook fills the form's React state through `onFill`, not the form store. Task 18 found that the lookup forms derive tax, tier prices and titles from that state. The `formId` lookup and the `*Controlled` change of Task 17 are undone.
- 2026-11-25: Corrected while building Task 17. The hook records the form's values at the pick and fills a field only while its value matches. Clearing dirty state at the pick needed the field names before an answer. The hook takes `formId` outside its form. The 3 text and number `*Controlled` components follow the form's value when they get no `value` prop.
- 2026-11-25: Phase 2 now uses `useAutofillQuery()`: a query keyed by the pick, with defaults for the unchanged fields. It replaces `useFillFromLookup()`, which nobody built. Every moved form gets a browser check. Phase 1 facts corrected to what was built: `@rvf/react` only, no `@rvf/react-router`, no server-rendering configuration.
- 2026-11-25: Corrected while planning: `ArrayNumeric` is in 4 line forms (not 3 array forms). `validateField` stays in the API, so its caller does not change. The lookup helper is a hook, `useFillFromLookup()`. The phase 1 end-to-end gate allows the known lookup race.
- 2026-11-25: Created. The user answered questions 1 to 4 first (`.ai/runs/2026-11-25-grill-rvf-swap.md`) and questions 5 to 7 earlier the same day. This spec replaces the `useLookup` spec of the same day. Claude deleted that spec before anyone built it.
