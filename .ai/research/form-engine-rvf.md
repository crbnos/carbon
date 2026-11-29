# Research: a form engine under `@carbon/form`

Date: 2026-11-25. Question: which headless form library can replace the engine inside `@carbon/form` without a change to its API or to the UI. Companion file: `form-lookup-defaults.md` (how libraries fill fields from data that arrives late).

## What Carbon has today

`@carbon/form` is a fork of remix-validated-form (the RVF of 2022 and 2023). Its engine is about 3,900 lines (`createFormStore.ts` 597, `ValidatedForm.tsx` 592). Measured on 2026-11-25:

| Point | Today |
| --- | --- |
| Forms | 711 `ValidatedForm` tags in 424 files |
| Props in use | `validator` 710, `defaultValues` 665, `method` 458, `action` 348, `fetcher` 347, `onSubmit` 99, `isDisabled` 44, `isReadOnly` 14, `id` 14, `onAfterSubmit` 8 |
| Hooks that apps call | `useControlField` in 50 files, `useField` in 23, `useFormContext` in 5 |
| Tracks whether a field changed | No. There is no dirty state. |
| Resets one field | No |
| Schemas | zod only |
| Tests on the engine | 4 test files. None tests the store or `ValidatedForm`. |
| Fixes to the engine in 2026 | 24 commits |
| Validation timing | `onBlur` first, then `onChange` after a touch or a submit |

## Candidates

| | RVF 8 (`@rvf/react` 8.1.4, `@rvf/react-router` 8.2.1) | Conform 1.21.3 | TanStack Form 1.33.5 |
| --- | --- | --- | --- |
| Downloads in the week to 2026-11-24 | 100,631 | 468,534 | 7,039,240 |
| GitHub stars / contributors | 967 / 51 | 2,588 / 84 | 6,771 / 100+ |
| Last release | 2026-10-15 | 2026-10-31 | 2026-10-23 |
| React 18, React Router 7 | yes, adapter included | yes, through the experimental "future" API | React yes, no React Router adapter |
| Validates form posts (FormData) | yes, Standard Schema or `withZod` | yes | no: it validates JavaScript values |
| Carbon's `zod-form-data` validators | expected (same lineage), checked in a route | checked, unchanged | would need a value-shaped schema |
| Dirty state per field | yes (`dirty`, `touched`, `transient` readers) | per field against the default; no single-field reset | yes (`isDirty`, `isTouched`) |
| Reset one field to a new default | yes (`resetField(name, { defaultValue })`) | no | `resetField` without a new default |
| Has `@carbon/form`'s hooks | yes: `ValidatedForm`, `useField(name)`, `useControlField`, `useUpdateControlledField`, `useFormContext`, `useFieldArray`, `useIsSubmitting`, `useIsValid` | no | no |
| Own tests | 47 files, 435 cases | not counted | not counted |
| API stability | stable 8.x | the API that Carbon needs is experimental until 2.0, planned before the end of 2026 | stable 1.x |

## Trials (scratch project, React 18.3.1, zod 4, `zod-form-data` 3.0.3)

All tests passed: 14 of 14.

1. The lookup rule, 4 cases, on RVF and on Conform:
   1. A value typed while the lookup runs is kept.
   2. A value typed before the pick takes the pick's value.
   3. The form drops a stale answer that arrives last.
   4. The form drops a stale answer that arrives first.
   RVF needs about 8 lines on its own API (`resetField` at the pick, `transient.dirty` at the answer, a run counter). Conform needs a copy of the values at the pick. Each rule fails a test when the trial removes it.
2. RVF in a React Router memory router, with a cut of `purchaseOrderLineValidator`:
   1. The browser blocks the post with "Part is required".
   2. The action gets numbers (`purchaseQuantity: 10`, `supplierUnitPrice: 4.5`) through `parseFormData`.
   3. An error that only the action finds (`validationError`) lands on its field, and the typed value stays.
   4. A picker made of buttons and a hidden input posts its value through `getControlProps` and `getHiddenInputProps`.
3. Conform with the same validator: `parseSubmission` and `report` put a refinement's error on its field, and `useForm(schema)` shows it in the browser.

## Findings that change the work

1. RVF's packages have no `exports` map, only `main` (CommonJS) and `module` (ESM). Node loads the CommonJS build, which loads a second React Router, and the form fails with "useActionData must be used within a data router". A Vite browser build is not affected. Server rendering in Node needs `@rvf/*` in `ssr.noExternal`.
2. RVF 6 and later removed 4 things that Carbon uses:
   1. Hooks that reach a form from outside it by its id. Carbon's apps do this 3 times.
   2. Dot notation for array positions (`name.0`). `ArrayNumeric` writes it, in 4 line forms.
   3. `validateField`. One file calls it (`FormLayout.tsx`).
   4. The `subaction` prop. No app passes it.
3. RVF keeps a controlled field's value when the field unmounts. Today's engine clears it.

## Conclusion

RVF 8 is the only candidate that keeps `@carbon/form`'s API and Carbon's validators as they are. It adds what the engine lacks: dirty state, single-field reset, Standard Schema and a tested store. Its cost is a smaller project than Conform or TanStack Form. Conform fits Carbon's model but its React Router path is experimental until 2.0. TanStack Form is the most used and robust, but its value-based validation does not match Carbon's form posts.
