# Move `@carbon/form` onto RVF 8 — implementation plan

**Spec:** .ai/specs/implemented/2026-11-25-form-engine-rvf.md
**Research:** .ai/research/form-engine-rvf.md, .ai/research/form-lookup-defaults.md
**Closest sibling:** RVF 8 itself, the library that Carbon forked `@carbon/form` from
**Branch:** `feat/carbon-testing`

## Progress

Phase 0: lock today's behavior
- [x] Task 1: Add the test tools and the form test helper
- [x] Task 2: Behavior tests for validation, focus and server errors
- [x] Task 3: Behavior tests for markers, disabled forms, shortcut, auto-select and labels
- [x] Task 4: Behavior tests for submit, arrays, defaults and the unsaved-changes prompt
- [x] Task 5: Defect tests 1 to 5, expected to fail
- [x] Task 6: Record the end-to-end and bundle baselines

Phase 1: swap the engine
- [x] Task 7: Add RVF and bundle it for server rendering
- [x] Task 8: Rebuild `ValidatedForm` and the form context on RVF
- [x] Task 9: Rebuild the field hooks and field arrays on RVF
- [x] Task 10: Make controlled fields read the store
- [x] Task 11: Rebuild `Submit`: dirty state, programmatic submit, focus
- [x] Task 12: Rebuild the server helpers and move `ArrayNumeric` to brackets
- [x] Task 13: Move the 3 form-id call sites inside their forms and delete the old engine
- [x] Task 14: Turn the defect tests on and run the package checks
- [x] Task 15: Run the app typechecks, the build and the server-rendering check
- [x] Task 16: Run the end-to-end suite and the browser pass

Phase 2: lookups keep typed values
- [x] Task 17: Add `useAutofillQuery` and the picker loading state
- [x] Task 18: Move the purchase order line onto the hook
- [x] Task 19: Move the other purchasing lookups
- [x] Task 20: Move the sales lookups (15 of 16 browser checks PASS; `QuoteMaterialForm` is rendered by no route)
- [x] Task 21: Move the invoicing lookups (also `usePurchaseInvoiceAutoFill.ts`, which the plan missed; 4 of 4 checks PASS with the e2e CLI)
- [x] Task 22: Move the production lookups (3 of 4 checks PASS with the e2e CLI; `JobMaterialForm` is rendered by no route)
- [x] Task 23: Move the items, inventory and projects lookups (5 of 5 checks PASS with the e2e CLI)
- [x] Task 24: Move the shared, service and quality lookups
- [x] Task 25: Final checks and the browser verification (suite 3 of 3; playbook 38 PASS, 2 SKIP for forms no route renders)

## Dependencies

- Tasks 2, 3, 4 and 5 need Task 1. They are independent of each other.
- Task 6 needs Tasks 2 to 5.
- Task 7 needs Task 6.
- Task 8 needs Task 7. Tasks 9, 10, 11 and 12 need Task 8. Tasks 9 to 12 change different files, but each one runs the behavior tests, so run them one at a time.
- Task 13 needs Tasks 9 to 12. Task 14 needs Task 13. Task 15 needs Task 14. Task 16 needs Task 15.
- Task 17 needs Task 16. Task 18 needs Task 17.
- Each of Tasks 18 to 24 ends with a browser check of every form it moves. A form that fails its check blocks the task.
- Tasks 19 to 24 need Task 18. They change different modules, so they are independent of each other.
- Task 25 needs Tasks 19 to 24.

## Rules for every task

1. Check the branch first: `git branch --show-current` must print `feat/carbon-testing`.
2. Never change what a person sees in phase 1. A visible difference is a regression. The only allowed differences are the 4 fixes in the spec's UI Changes section.
3. Never change a behavior test to make it pass on RVF. If a behavior test fails on RVF, fix the Carbon layer.
4. Typecheck one package at a time: `pnpm exec turbo run typecheck --filter=<package> --concurrency=1`. Only the main agent runs the `erp` typecheck.
5. Start each new source file with its SPDX header: run `pnpm --filter @carbon/checks license-headers` after `git add -N <file>`.
6. Commit after each task with a conventional message and no AI attribution line.
7. Read `.claude/rules/conventions-forms.md` and `packages/form/AGENTS.md` before Task 1.

---

## Task 1: Add the test tools and the form test helper

**Depends on:** none
**Files:**
- Modify: `packages/form/package.json` — add dev dependencies
- Modify: `pnpm-lock.yaml` — from the install
- Create: `packages/form/src/behavior/renderForm.tsx`
- Create: `packages/form/src/behavior/renderForm.test.tsx`
- Copy from (precedent): `packages/react/src/__tests__/Number.test.tsx` (file header, imports)

**Steps:**
1. Add these exact dev dependencies to `packages/form/package.json`: `@testing-library/dom` 10.4.1, `@testing-library/react` 16.3.3, `@testing-library/user-event` 14.6.1, `jsdom` 26.1.0.
2. Run a bare `pnpm install` at the repo root. Never use `pnpm install --filter`.
3. Run `git diff --stat pnpm-lock.yaml`. If entries change for packages other than the four above and their dependencies, STOP and report.
4. In `renderForm.tsx`, export `renderForm(ui, { action })`. It renders `ui` as the element of one route in `createMemoryRouter` (from `react-router`), with the given route `action`, inside `RouterProvider`.
5. Start every behavior test file with the comment `// @vitest-environment jsdom` and call `cleanup` from `@testing-library/react` in `afterEach`.
6. In `renderForm.test.tsx`, render a `ValidatedForm` with one `Input` and a `Submit`. Assert that the input shows its `defaultValues` entry.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior/renderForm.test.tsx
# Expected: Test Files 1 passed, Tests 1 passed
```

**Out of scope:** the shared config `packages/config/vitest.mts`. Do not change its default environment.

## Task 2: Behavior tests for validation, focus and server errors

**Depends on:** 1
**Files:**
- Create: `packages/form/src/behavior/validation.test.tsx`
- Copy from (precedent): `packages/form/src/behavior/renderForm.test.tsx`

**Steps:**
1. Use a zod validator with a required text field and a numeric field (`zfd.numeric(z.number().min(1))`).
2. Test 1: no error shows before the field loses focus.
3. Test 2: the error shows when the field loses focus.
4. Test 3: after a touch, the error updates on each keystroke.
5. Test 4: a submit with errors shows every field's error.
6. Test 5: a submit with errors focuses the first invalid field.
7. Test 6: with `disableFocusOnError`, a submit with errors moves no focus.
8. Test 7: a route action returns `validationError({ fieldErrors: { name: "Taken" } }, submittedData)`. The error shows on `name`, and the typed values stay.
9. Test 8: the same as test 7, with the form on a `fetcher` (`useFetcher` from `react-router`, passed as `fetcher`).

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior/validation.test.tsx
# Expected: Tests 8 passed
```

**Out of scope:** any change under `packages/form/src` other than the new test file.

## Task 3: Behavior tests for markers, disabled forms, shortcut, auto-select and labels

**Depends on:** 1
**Files:**
- Create: `packages/form/src/behavior/presentation.test.tsx`
- Copy from (precedent): `packages/form/src/internal/isFieldOptional.test.ts` (validator cases), `packages/form/src/internal/submitShortcutRegistry.test.ts` (shortcut)

**Steps:**
1. Test 1: a field whose validator is optional shows the optional marker, and a required field does not.
2. Test 2: `isDisabled` on `ValidatedForm` disables `Input`, `Number`, `Select`, `Combobox` and `Boolean`.
3. Test 3: `isReadOnly` on `ValidatedForm` makes the same 5 fields read-only.
4. Test 4: the submit shortcut (the key that `submitShortcutRegistry` registers) submits the focused form.
5. Test 5: a `Select` with one option selects it on mount (`autoSelectSingleOption`).
6. Test 6: `InlineLabelsProvider` renders each field's label inline. Snapshot the field group's `innerHTML` with `toMatchSnapshot()`.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior/presentation.test.tsx
# Expected: Tests 6 passed, 1 snapshot written
```

**Out of scope:** the class names of the field components.

## Task 4: Behavior tests for submit, arrays, defaults and the unsaved-changes prompt

**Depends on:** 1
**Files:**
- Create: `packages/form/src/behavior/lifecycle.test.tsx`

**Steps:**
1. Test 1: `resetAfterSubmit` puts every field back to its default after a successful submit.
2. Test 2: `onAfterSubmit` runs once after a successful submit.
3. Test 3: in a `FieldArray`, removing the first item keeps the second item's value.
4. Test 4: render each field component that calls `getFieldProps` (`grep -l getFieldProps packages/form/src/components`). Each one shows its `defaultValues` entry on the first render.
5. Test 5: after a person types a new value, a navigation away shows the unsaved-changes dialog.
6. Test 6: a navigation away with no change shows no dialog.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior/lifecycle.test.tsx
# Expected: Tests 6 passed
```

**Out of scope:** the dialog's text and layout.

## Task 5: Defect tests 1 to 5, expected to fail

**Depends on:** 1
**Files:**
- Create: `packages/form/src/behavior/defects.test.tsx`

**Steps:**
1. Mark each test with `it.fails`. Each test states the correct behavior.
2. Defect 1: render `cond ? <ValidatedForm A/> : <ValidatedForm B/>` with no `key`. Switch to A. A's `SelectControlled` shows its default. (Real case: `apps/erp/app/modules/items/ui/ChangeNotice/AffectedItemForm.tsx`.)
3. Defect 2: `InputOTP` with all digits typed submits the form, and the route action runs once. (Real case: `packages/form/src/components/InputOTP.tsx`.)
4. Defect 3: a `SelectControlled` with only a `value` prop posts that value. (Real case: `apps/erp/app/modules/invoicing/ui/Payment/PaymentForm.tsx`.)
5. Defect 4: a `SelectControlled` whose `value` differs from its default shows that value after mount and posts it.
6. Defect 5: render a `Combobox` with starting value `""` and default `undefined`. A navigation away shows no unsaved-changes dialog.
7. Run the file. If a test passes on today's engine, STOP and report: the defect is not reproduced.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior/defects.test.tsx
# Expected: Tests 5 passed (each it.fails test fails as expected)
```

**Out of scope:** fixes. Task 14 turns these tests on.

## Task 6: Record the end-to-end and bundle baselines

**Depends on:** 2, 3, 4, 5
**Files:**
- Create: `.ai/runs/2026-11-25-rvf-swap-baseline.md`

**Steps:**
1. Start the worktree's stack with `CARBON_DEV_APPS=erp packages/dev/bin/crbn up --no-hibernate`. If it is already up, reuse it.
2. Run the official suite 3 times from the harness: `cd e2e/.harness && E2E_TELEMETRY_DISABLED=1 pnpm e2e --retries 0`.
3. Write each run's result (tests passed, failed, and the failing test's name) into the run log.
4. Build the ERP: `pnpm --filter erp build`. Only the main agent runs this.
5. Measure the gzipped JavaScript: `find apps/erp/build/client -name '*.js' -exec gzip -c {} \; | wc -c`. Write the number into the run log.

**Verify:**
```bash
grep -c "^- run" .ai/runs/2026-11-25-rvf-swap-baseline.md
# Expected: 3
```

**Out of scope:** fixing an end-to-end failure. Record it and continue.

## Task 7: Add RVF and bundle it for server rendering

**Depends on:** 6
**Files:**
- Modify: `packages/form/package.json` — dependencies
- Modify: `pnpm-lock.yaml`
- Modify: `apps/erp/vite.config.ts` — `ssrNoExternal`
- Modify: `apps/mes/vite.config.ts` — `ssrNoExternal`

**Steps:**
1. Add these exact dependencies to `packages/form/package.json`: `@rvf/react-router` 8.2.1 and `@rvf/react` 8.1.4.
2. Run a bare `pnpm install`. Check `git diff --stat pnpm-lock.yaml` as in Task 1.
3. Add `/^@rvf\//` to the `ssrNoExternal` list in `apps/erp/vite.config.ts`.
4. Add the same entry in `apps/mes/vite.config.ts`.
5. Add a comment above each entry. It says that RVF has no `exports` map, so Node loads a second React Router.

**Verify:**
```bash
grep -n "@rvf" apps/erp/vite.config.ts apps/mes/vite.config.ts packages/form/package.json
# Expected: 2 lines in package.json, 1 entry in each Vite config
```

**Out of scope:** any import of `@rvf/*` from app code.

## Task 8: Rebuild `ValidatedForm` and the form context on RVF

**Depends on:** 7
**Files:**
- Modify: `packages/form/src/ValidatedForm.tsx`
- Modify: `packages/form/src/userFacingFormContext.ts`
- Modify: `packages/form/src/state/formStateHooks.ts`
- Modify: `packages/form/src/internal/formStateContext.ts`
- Copy from (precedent): the RVF React Router example in `.ai/research/form-engine-rvf.md` (Trials, item 2)

**Steps:**
1. Keep `ValidatedForm`'s props type exactly as it is. Build the component on `useForm` from `@rvf/react-router`.
2. Map the props: `validator` to `schema`, `defaultValues`, `method`, `action`, `fetcher`, `id`, `resetAfterSubmit`, `disableFocusOnError`, `onAfterSubmit` to `onSubmitSuccess`.
3. Set `validationBehaviorConfig` to `{ initial: "onBlur", whenTouched: "onChange", whenSubmitted: "onChange" }`.
4. Pass `onSubmit` as today: call it with the parsed data and the event before the post.
5. Provide `isDisabled` and `isReadOnly` through the existing form-state context.
6. Keep all 17 members of `FormContextValue` (`packages/form/src/userFacingFormContext.ts`). Build each one on the RVF form API.
7. Build `validateField(name)` on `form.validate()`: return the error for `name`, or `null`.
8. Read state inside event handlers with `form.transient`, never with the subscribing readers.
9. If a member has no RVF equivalent, STOP and report it. Do not drop it.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=@carbon/form --concurrency=1 && pnpm --filter @carbon/form test -- src/behavior/validation.test.tsx src/behavior/lifecycle.test.tsx
# Expected: typecheck passes; Tests 14 passed
```

**Out of scope:** the field components (Task 10) and `Submit` (Task 11).

## Task 9: Rebuild the field hooks and field arrays on RVF

**Depends on:** 8
**Files:**
- Modify: `packages/form/src/hooks.ts`
- Modify: `packages/form/src/internal/hooks.ts`
- Modify: `packages/form/src/internal/state/fieldArray.tsx`

**Steps:**
1. Keep the exported names and signatures: `useField`, `useControlField`, `useUpdateControlledField`, `useIsSubmitting`, `useIsValid`, `useFieldArray`, `FieldArray`, `FieldArrayHelpers`, `FieldArrayProps`.
2. Build each hook on RVF's current API (`useField(name)`, `useFieldArray(name)`, `form.value`, `form.setValue`). Never use RVF's compatibility hooks.
3. Keep `FieldProps`'s shape: `getInputProps`, `error`, `isTouched`, `defaultValue`, `validate`, `clearError`, `setTouched`.
4. Keep `useField(name, { validationBehavior })`.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=@carbon/form --concurrency=1 && pnpm --filter @carbon/form test -- src/behavior
# Expected: typecheck passes; all behavior tests pass except the 5 it.fails tests
```

**Out of scope:** RVF's `useControlField` and `useUpdateControlledField` exports.

## Task 10: Make controlled fields read the store

**Depends on:** 8
**Files:**
- Modify: `packages/form/src/components/SelectControlled.tsx`
- Modify: `packages/form/src/components/Combobox.tsx`
- Modify: `packages/form/src/components/CreatableCombobox.tsx`
- Modify: `packages/form/src/components/NumberControlled.tsx`
- Modify: `packages/form/src/components/InputControlled.tsx`
- Modify: `packages/form/src/components/TextareaControlled.tsx`

**Steps:**
1. In each component, remove the effect that copies the `value` prop into the store after mount.
2. Read the field's value from the store. When the `value` prop changes after the first render, write it with `form.setValue`.
3. Give the store the `value` prop as the field's starting value when the form has no default for it.
4. Connect each widget to RVF with `getControlProps` and `getHiddenInputProps`.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior
# Expected: all behavior tests pass; the it.fails tests for defects 3, 4 and 5 now FAIL (their defects are fixed)
```

**Out of scope:** removing the `it.fails` markers (Task 14).

## Task 11: Rebuild `Submit`: dirty state, programmatic submit, focus

**Depends on:** 8
**Files:**
- Modify: `packages/form/src/components/Submit.tsx`
- Modify: `packages/form/src/components/InputOTP.tsx`

**Steps:**
1. In `Submit`, block a navigation away when `form.dirty()` is true. Replace both reads of `touchedFields` (lines 53 and 81 today).
2. In `InputOTP`, call `form.submit()` when the person types the last digit.
3. Build `registerReceiveFocus` on the ref from `getControlProps`, so a failed submit focuses a controlled field.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior
# Expected: all behavior tests pass; the it.fails tests for defects 2 and 5 now FAIL (fixed)
```

**Out of scope:** the unsaved-changes dialog's text.

## Task 12: Rebuild the server helpers and move `ArrayNumeric` to brackets

**Depends on:** 8
**Files:**
- Modify: `packages/form/src/server.ts`
- Modify: `packages/form/src/validation/createValidator.ts`
- Modify: `packages/form/src/zod.ts`
- Modify: `packages/form/src/components/ArrayNumeric.tsx`

**Steps:**
1. Keep the signatures of `validator(schema).request(args, opts)`, `validator(schema).validate(formData)` and `validationError(error, repopulateFields?)`.
2. Parse posts with `parseFormData` from `@rvf/react-router`.
3. Return errors with `validationError` from `@rvf/react-router`.
4. In `ArrayNumeric`, name each item `${name}[${index}]`.
5. Find the validators of the 4 `ArrayNumeric` forms: `git grep -n "quantity: z.array" -- 'apps/erp/app/modules/*/*.models.ts'`.
6. Check that each one reads `quantity` as an array.
7. If a validator reads `quantity.0` style keys, STOP and report.

**Verify:**
```bash
pnpm --filter @carbon/form test && pnpm exec turbo run typecheck --filter=@carbon/form --concurrency=1
# Expected: all tests pass; typecheck passes
```

**Out of scope:** the action code of the 4 line forms, unless step 7 stops the task.

## Task 13: Move the 3 form-id call sites inside their forms and delete the old engine

**Depends on:** 9, 10, 11, 12
**Files:**
- Modify: `apps/erp/app/components/ImportCSVModal/FieldMappings.tsx` (line 100 today)
- Modify: `apps/erp/app/modules/items/ui/Materials/MaterialForm.tsx` (line 103 today)
- Modify: `apps/erp/app/routes/x+/settings+/backups.tsx` (line 104 today)
- Delete: `packages/form/src/internal/state/createFormStore.ts`, `controlledFields.ts`, `arrayUtil.ts`, `storeHooks.ts`
- Delete: `packages/form/src/internal/getInputProps.ts` and its test, `packages/form/src/internal/logic/`, `packages/form/src/internal/util.ts`, `packages/form/src/internal/MultiValueMap.ts`

**Steps:**
1. In each of the 3 app files, move the component that reads the form into the `ValidatedForm`'s children. Drop the form-id argument.
2. Delete each engine file in the list only after `grep -rn` finds no import of it.
3. Keep the Carbon layer: `isFieldOptional.ts`, `inlineField.ts`, `submitShortcutRegistry.ts`, `AdditionalValidators.tsx`, `autoSelectSingleOption.ts`, `FormErrorAlert.tsx`, `formStateContext.ts`, `hydratable.ts`, `submissionCallbacks.ts`.

**Verify:**
```bash
git grep -nE 'useControlField(<[^>]*>)?\([^),]+,\s*[^)]+\)|useFormContext\(\s*["a-zA-Z]|useUpdateControlledField\(\s*["a-zA-Z]' -- 'apps/*' 'packages/*' ':!packages/form' | wc -l
# Expected: 0
```

**Out of scope:** any other app file.

## Task 14: Turn the defect tests on and run the package checks

**Depends on:** 13
**Files:**
- Modify: `packages/form/src/behavior/defects.test.tsx` — `it.fails` to `it`

**Steps:**
1. Replace each `it.fails` with `it`.
2. Run Biome on `packages/form`: `pnpm exec biome check --write packages/form`.
3. Run the form and react package tests and typechecks.

**Verify:**
```bash
pnpm --filter @carbon/form test && pnpm exec turbo run typecheck --filter=@carbon/form --concurrency=1 && pnpm exec turbo run typecheck --filter=@carbon/react --concurrency=1
# Expected: all tests pass, including the 5 defect tests; both typechecks pass
```

**Out of scope:** changes to any behavior test.

## Task 15: Run the app typechecks, the build and the server-rendering check

**Depends on:** 14
**Files:**
- Modify: `.ai/runs/2026-11-25-rvf-swap-baseline.md` — add the phase 1 numbers

**Steps:**
1. Run the `erp` typecheck, then the `mes` typecheck, one at a time. Only the main agent runs these.
2. Build the ERP and measure the gzipped JavaScript with the command from Task 6.
3. If the growth is over 10 kB gzipped, STOP and report the two numbers.
4. Restart the worktree's ERP dev server: `touch apps/erp/vite.config.ts`.
5. Open `https://erp.carbon-testing.dev/x/part/new` and `/x/purchase-order/new`. Search the dev server log for "must be used within a data router".
6. Run `git diff --name-only origin/main...` and list each changed file outside `packages/form`.
7. If a file outside the spec's list (Acceptance Criteria, phase 1) changed, STOP and report it.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && pnpm exec turbo run typecheck --filter=mes --concurrency=1
# Expected: Tasks: N successful, N total for each; the dev server log has no "must be used within a data router" line
```

**Out of scope:** changes to unrelated typecheck errors. Report them.

## Task 16: Run the end-to-end suite and the browser pass

**Depends on:** 15
**Files:**
- Modify: `.ai/runs/2026-11-25-rvf-swap-baseline.md` — add the phase 1 runs

**Steps:**
1. Run the official suite 3 times, as in Task 6.
2. A run passes when all tests pass. It also passes when the only failure is the known lookup race: the receive test saves quantity 1.
3. Run `/test` for a browser pass on one form of each kind:
   1. The new part modal (`/x/part/new`).
   2. A part's detail page.
   3. A purchase order line.
   4. A fetcher form: the supplier approval.
   5. A form with a field array: the material form's sizes (`apps/erp/app/modules/items/ui/Materials/MaterialForm.tsx`).
   6. The `/mfa` code form.
4. Compare each form with the same form on the main checkout's stack. Write each difference into the run log.
5. If a difference is not one of the spec's 4 fixes, STOP. Fix the Carbon layer, then repeat this task.

**Verify:**
```bash
grep -c "^- phase 1 run" .ai/runs/2026-11-25-rvf-swap-baseline.md
# Expected: 3, each passed by the rule in step 2; the browser pass lists no unexplained difference
```

**Out of scope:** phase 2 work.

## Task 17: Add `useAutofillQuery` and the picker loading state

**Depends on:** 16
**Files:**
- Create: `packages/form/src/useAutofillQuery.ts`
- Create: `packages/form/src/behavior/autofillQuery.test.tsx`
- Modify: `packages/form/src/index.tsx` — export the hook and its options type
- Modify: `packages/form/package.json` — add `"@carbon/query": "workspace:*"` to `dependencies`, and `@tanstack/react-query` to `peerDependencies` and `devDependencies`
- Modify: `packages/query/src/cache.ts` — add the `AUTOFILL` key prefix and remove its queries on a company switch
- Modify: `packages/query/src/cache.test.ts` — the company-switch test
- Modify: `packages/react/src/CreateableCombobox.tsx` — `isLoading` prop
- Modify: `packages/react/src/Combobox.tsx` — `aria-busy` on the trigger
- Copy from (precedent): `packages/query/src/cache.ts` (`loaderQueryKey`, `setClientCompanyId`) for the key

**Steps:**
1. In `cache.ts`, export `AUTOFILL = "autofill"` and `autofillQueryKey(key, companyId = getCompanyId())`. It returns `[AUTOFILL, companyId ?? "null", ...key]`.
2. In `setClientCompanyId`, remove the `[AUTOFILL, previousCompanyId]` queries next to the loader queries.
3. Export `useAutofillQuery({ key, enabled, query, values, fields, onFill })` from `@carbon/form`. It returns `{ isFetching, error }`.
4. Run `query` with TanStack Query's `useQuery`, keyed by `autofillQueryKey(key)`, with `staleTime: 0` and `retry: false`.
5. Record the key that the form opens with. Do not run the query until the key changes.
6. When the key changes, record `values`.
7. When an answer arrives for the current key, build a patch of the fields whose value still matches the record. Record the values with the patch applied.
8. Call `onFill(patch, answer)`.
9. If the query fails, show `toastError(errorMessage ?? "Couldn't load the details", error)` from `@carbon/react` once per failure. `errorMessage` is optional. Fill nothing.
10. Add `isLoading` to `CreatableCombobox`, with the spinner that `Combobox` uses.
11. Set `aria-busy="true"` on both triggers while `isLoading` is true.
12. Write 8 tests, each with a real `ValidatedForm`, fields rendered from React state and a `QueryClientProvider`:
    1. A value typed during the lookup is kept.
    2. A value typed before the pick takes the answer.
    3. An answer for an earlier pick that arrives last never lands.
    4. An answer for an earlier pick that arrives first never lands.
    5. The key that the form opens with fills nothing.
    6. A second answer for the same key fills only the fields that are still unchanged.
    7. A failed lookup fills nothing and shows a toast.
    8. The picker's trigger has `aria-busy="true"` while the lookup runs, and not after.

**Verify:**
```bash
pnpm --filter @carbon/form test -- src/behavior/autofillQuery.test.tsx && pnpm --filter @carbon/query test && pnpm exec turbo run typecheck --filter=@carbon/form --concurrency=1 && pnpm exec turbo run typecheck --filter=@carbon/react --concurrency=1
# Expected: Tests 8 passed; the query tests pass; both typechecks pass
```

**Out of scope:** app forms (Tasks 18 to 24).

## Task 18: Move the purchase order line onto the hook

**Depends on:** 17
**Files:**
- Modify: `apps/erp/app/modules/purchasing/ui/PurchaseOrder/PurchaseOrderLineForm.tsx` — `onItemChange` (line 484 today) and `onLocationChange` (line 602 today)
- Modify: `packages/testing/src/ui.ts` — wait for the picker
- Create: `.ai/playbooks/lookup-forms.md` — the browser check for each moved form
- Copy from (precedent): `packages/form/src/behavior/autofillQuery.test.tsx`

**Steps:**
1. Write `getPurchaseLineDefaults(carbon, { itemId, supplierId, locationId, ... })` in the same file. Move the 3 queries and the pricing call of `onItemChange` into it.
2. Make it return the values that `onItemChange` passes to `setItemData` today, plus the item type.
3. Keep `itemData` and every field that renders from it.
4. Call `useAutofillQuery` with the key `["purchase-order-line", itemId, supplierId, locationId]` and `values: itemData`.
5. In `onFill`, merge the patch into `itemData` and call `setLineType`.
6. The item picker's `onChange` sets the picked item id only. Keep it in state, so it is part of the key.
7. Give `onLocationChange` its own `useAutofillQuery` call. Its key is `["purchase-order-line-storage-unit", itemId, locationId]`, and it fills only `storageUnitId`. Remove the `pickMethod` read from the item lookup: this call covers a new item too.
8. Delete `onItemChange` and the async part of `onLocationChange`. The pickers keep only their synchronous `onChange` code.
9. Pass each hook's `isFetching` to its picker's `isLoading` prop.
10. In `packages/testing/src/ui.ts`, wait after a combobox pick until the trigger has no `aria-busy="true"`.
11. Run the purchasing tests of the official suite 3 times.
12. Run them once more with the supplier part request delayed by 2 seconds (`browser.route` with a 2000 ms wait). The line must save quantity 10.
13. Do the browser check on a new line and on an existing line, and write it to the playbook:
    1. Pick an item. The description, price and unit fill.
    2. Type a quantity while a delayed lookup runs. The quantity stays.
    3. Save. The saved line shows the typed quantity and the filled price.
    4. Open an existing line. Its saved price and quantity show unchanged.

**Verify:**
```bash
cd e2e/.harness && E2E_TELEMETRY_DISABLED=1 pnpm e2e --retries 0 tests/purchasing
# Expected: Tests 4 passed on each run, and on the delayed run; the playbook lists the purchase order line as PASS
```

**Out of scope:** the other purchasing forms (Task 19).

## Task 19: Move the other purchasing lookups

**Depends on:** 18
**Files:** (under `apps/erp/app/modules/purchasing/ui/`, line numbers from 2026-11-25)
- Modify: `SupplierQuote/SupplierQuoteLineForm.tsx` — `onSupplierPartChange` (133), `onItemChange` (153)
- Modify: `SupplierQuote/SupplierQuoteForm.tsx` — `onSupplierChange` (79)
- Modify: `PurchaseReturnOrders/PurchaseReturnOrderForm.tsx` — `onSupplierChange` (78)
- Modify: `PurchaseReturnOrders/PurchaseReturnOrderLineForm.tsx` — `onItemChange` (185)
- Modify: `PurchasingRfq/PurchasingRFQLineForm.tsx` — `onItemChange` (111)
- Modify: `PurchaseOrder/PurchaseOrderForm.tsx` — `onSupplierChange` (82)
- Modify: `.ai/playbooks/lookup-forms.md`
- Copy from (precedent): `PurchaseOrder/PurchaseOrderLineForm.tsx` after Task 18

**Steps:**
1. Move each handler onto `useAutofillQuery`, as Task 18 steps 1 to 9 did.
2. Keep each handler's side state in `onFill`: `setItemType` in the two line forms.
3. `onSupplierPartChange` only picks an item. Make it set the item field, so the item's lookup runs from its key.
4. Do the browser check of Task 18 step 13 on each of the 6 forms. Record each one in the playbook.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && git grep -cE "const on[A-Z][A-Za-z]*Change = async" -- apps/erp/app/modules/purchasing
# Expected: typecheck passes; 0 matches; the playbook lists the 6 forms as PASS
```

**Out of scope:** files outside `apps/erp/app/modules/purchasing`.

## Task 20: Move the sales lookups

**Depends on:** 18
**Files:** (under `apps/erp/app/modules/sales/ui/`)
- Modify: `SalesReturnOrders/SalesReturnOrderForm.tsx` (74), `SalesReturnOrders/SalesReturnOrderLineForm.tsx` (267)
- Modify: `Rentals/RentalAgreementDetailsForm.tsx` (100), `Rentals/RentalAgreementLineForm.tsx` (139)
- Modify: `Quotes/QuoteBillOfProcess.tsx` (1748, 1813, 1841), `Quotes/QuoteBillOfMaterial.tsx` (648), `Quotes/QuoteLineForm.tsx` (215, 236, 258), `Quotes/QuoteForm.tsx` (79), `Quotes/QuoteMaterialForm.tsx` (115)
- Modify: `Contracts/ContractLineForm.tsx` (244), `Contracts/ProjectContractDetailsForm.tsx` (93), `Contracts/ContractDetailsForm.tsx` (118)
- Modify: `SalesOrder/SalesOrderForm.tsx` (80), `SalesOrder/SalesOrderLineForm.tsx` (406 `onChange`, 475, 505)
- Modify: `SalesRFQ/SalesRFQLineForm.tsx` (104, 125, 151)
- Modify: `.ai/playbooks/lookup-forms.md`
- Copy from (precedent): `apps/erp/app/modules/purchasing/ui/PurchaseOrder/PurchaseOrderLineForm.tsx` after Task 18

**Steps:**
1. Move each handler onto `useAutofillQuery`, as Task 18 steps 1 to 9 did.
2. The 3 contract and rental handlers with a `latestCustomerId` ref drop the ref. The key replaces it.
3. Keep each handler's side state in `onFill`: `setLineType`, `setItemType`, tax setters, configuration state.
4. Do the browser check of Task 18 step 13 on each of the 15 forms. Record each one in the playbook.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && git grep -cE "const on[A-Z][A-Za-z]*Change = async|const onChange = async" -- apps/erp/app/modules/sales
# Expected: typecheck passes; 0 matches; the playbook lists the 15 forms as PASS
```

**Out of scope:** files outside `apps/erp/app/modules/sales`.

## Task 21: Move the invoicing lookups

**Depends on:** 18
**Files:** (under `apps/erp/app/modules/invoicing/ui/`)
- Modify: `PurchaseInvoice/PurchaseInvoiceLineForm.tsx` (479, 590)
- Modify: `SalesInvoice/SalesInvoiceLineForm.tsx` (369, 461)
- Modify: `SalesInvoice/SalesInvoiceForm.tsx` (74, 84)
- Modify: `.ai/playbooks/lookup-forms.md`
- Copy from (precedent): `apps/erp/app/modules/purchasing/ui/PurchaseOrder/PurchaseOrderLineForm.tsx` after Task 18

**Steps:**
1. Move each handler onto `useAutofillQuery`, as Task 18 steps 1 to 9 did.
2. In `SalesInvoiceForm`, the picked customer's id is a field value and part of the key. Never set it inside `onFill`.
3. Do the browser check of Task 18 step 13 on each of the 3 forms. Record each one in the playbook.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && git grep -cE "const on[A-Z][A-Za-z]*Change = async" -- apps/erp/app/modules/invoicing
# Expected: typecheck passes; 0 matches; the playbook lists the 3 forms as PASS
```

**Out of scope:** files outside `apps/erp/app/modules/invoicing`.

## Task 22: Move the production lookups

**Depends on:** 18
**Files:** (under `apps/erp/app/modules/production/ui/Jobs/`)
- Modify: `JobBillOfProcess.tsx` (2903, 2968, 2996), `JobMaterialForm.tsx` (102), `JobBillOfMaterial.tsx` (721), `JobForm.tsx` (280)
- Modify: `.ai/playbooks/lookup-forms.md`
- Copy from (precedent): `apps/erp/app/modules/purchasing/ui/PurchaseOrder/PurchaseOrderLineForm.tsx` after Task 18

**Steps:**
1. Move each handler onto `useAutofillQuery`, as Task 18 steps 1 to 9 did.
2. Run the production tests of the official suite once.
3. Do the browser check of Task 18 step 13 on each of the 4 forms. Record each one in the playbook.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && cd e2e/.harness && E2E_TELEMETRY_DISABLED=1 pnpm e2e --retries 0 tests/production
# Expected: typecheck passes; Tests 4 passed; the playbook lists the 4 forms as PASS
```

**Out of scope:** files outside `apps/erp/app/modules/production`.

## Task 23: Move the items, inventory and projects lookups

**Depends on:** 18
**Files:**
- Modify: `apps/erp/app/modules/items/ui/Item/BillOfProcess.tsx` (1072, 1109), `SupplierPartForm.tsx` (158), `BillOfMaterial.tsx` (805)
- Modify: `apps/erp/app/modules/inventory/ui/Kanbans/KanbanForm.tsx` (85, 153)
- Modify: `apps/erp/app/modules/projects/ui/Element/ElementPlanLines.tsx` (830)
- Modify: `.ai/playbooks/lookup-forms.md`
- Copy from (precedent): `apps/erp/app/modules/purchasing/ui/PurchaseOrder/PurchaseOrderLineForm.tsx` after Task 18

**Steps:**
1. Move each handler onto `useAutofillQuery`, as Task 18 steps 1 to 9 did.
2. In `BillOfMaterial.tsx`, call `saveDraft` from `onFill`.
3. Do the browser check of Task 18 step 13 on each of the 5 forms. Record each one in the playbook.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && git grep -cE "const on[A-Z][A-Za-z]*Change = async" -- apps/erp/app/modules/items apps/erp/app/modules/inventory apps/erp/app/modules/projects
# Expected: typecheck passes; 0 matches; the playbook lists the 5 forms as PASS
```

**Out of scope:** other modules.

## Task 24: Move the shared, service and quality lookups

**Depends on:** 18
**Files:**
- Modify: `apps/erp/app/hooks/useNextItemId.tsx` (20)
- Modify: `apps/erp/app/modules/service/ui/ServiceJob/ServiceJobEstimateLineForm.tsx` (164), `ServiceJobChargeForm.tsx` (184)
- Modify: `apps/erp/app/modules/quality/ui/Calibrations/GaugeCalibrationRecordForm.tsx` (120)
- Modify: `.ai/playbooks/lookup-forms.md`
- Read: `apps/erp/app/modules/sales/ui/Quotes/QuoteMakeMethodTools.tsx` (156) and `apps/erp/app/modules/production/ui/Jobs/JobMakeMethodTools.tsx` (160)
- Copy from (precedent): `apps/erp/app/modules/purchasing/ui/PurchaseOrder/PurchaseOrderLineForm.tsx` after Task 18

**Steps:**
1. Move each handler onto `useAutofillQuery`, as Task 18 steps 1 to 9 did.
2. Read `handleConfigureItemSelect` in the 2 make-method files. If it looks up data and fills fields, move it too.
3. Leave `apps/erp/app/components/CadModel.tsx` `onFileChange`: it uploads a file and fills no field.
4. Do the browser check of Task 18 step 13 on each moved form, and on one form that uses `useNextItemId`. Record each one in the playbook.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=erp --concurrency=1 && git grep -nE "on(Change|Blur|Select)=\{async|const on[A-Z][A-Za-z]* = async" -- apps/erp/app
# Expected: typecheck passes; the playbook lists each moved form as PASS; every match left is an action, not a lookup (below)
```

The narrower pattern `const on…Change = async` missed inline `onChange={async …}` props and other names (`onGaugeSelected`). Corrected while running Task 24. These async handlers stay, because none of them looks up data to fill form fields:
- uploads and file reads: `CadModel.tsx` (`onFileChange`, `onCaptureThumbnail`), `Documents.tsx`, `TrainingGuide.tsx`, `chart-import.tsx`
- actions behind a click or confirm: Jira and Linear `onUnlink`, `InventoryStorageUnits.tsx` `onSelect`, `SelectAllMatching.tsx`, `QuoteLinePricing.tsx` `onRecalculate`, `SalesOrderLineForm.tsx` `onConfigured` (the configurator's submit)
- navigation and sign-in: `Search.tsx` `onSelect`, `login.tsx`, `unlock.tsx`, `SessionLockOverlay.tsx`
- an inline table save with an optimistic update: `EditableList.tsx` `onChange`
- `handleConfigureItemSelect` in `QuoteMakeMethodTools.tsx` and `JobMakeMethodTools.tsx`: it loads an item's configuration options and opens the configurator; it fills no form field
- `inventory.service.ts` `onHandFor`: a server-side helper, not a handler



**Out of scope:** `CadModel.tsx`.

## Task 25: Final checks and the browser verification

**Depends on:** 19, 20, 21, 22, 23, 24
**Files:**
- Modify: `.ai/specs/implemented/2026-11-25-form-engine-rvf.md` — status and changelog
- Modify: `.ai/runs/2026-11-25-rvf-swap-baseline.md` — the final runs

**Steps:**
1. Run the `@carbon/form`, `@carbon/query`, `@carbon/react` and `@carbon/testing` tests and typechecks, then the `erp` and `mes` typechecks, one at a time.
2. Run `pnpm --filter @carbon/checks test` for the conformance gate.
3. Run the official suite 3 times. Every run must pass with no failure.
4. Read `.ai/playbooks/lookup-forms.md`. Every form from Tasks 18 to 24 must show PASS. Check again any form that a later task touched.
5. Run `/test` once more on the purchase order line, the quote line and the job form. Type a quantity right after a pick, and check that the saved line keeps it.
6. Set the spec's status to `implemented` and add a changelog entry with the final numbers.

**Verify:**
```bash
cd e2e/.harness && for i in 1 2 3; do E2E_TELEMETRY_DISABLED=1 pnpm e2e --retries 0 | grep "Tests "; done
# Expected: 3 lines, each "Tests N passed (N)" with no "failed"; the playbook has no form that is not PASS
```

**Out of scope:** moving the spec to `.ai/specs/implemented/`. Ask the user first.
