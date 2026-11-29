# RVF swap: baseline on today's engine

Date: 2026-11-25. Branch: `feat/carbon-testing`. Stack: `crbn up` for the ERP in this worktree.

## End-to-end suite (harness, `E2E_TELEMETRY_DISABLED=1 pnpm e2e --retries 0`)

- run 1: 10 passed, 0 failed (4 files)
- run 2: 10 passed, 0 failed (4 files)
- run 3: 10 passed, 0 failed (4 files)

## Bundle

- ERP build (`pnpm --filter erp build`): passed.
- Gzipped client JavaScript (`find apps/erp/build/client -name '*.js' -exec gzip -c {} \; | wc -c`): 11,850,779 bytes.

## Package tests

- Behavior tests: 43 passed. Defect tests: 6 expected failures (defects 1 to 5, plus the auto-select defect).

## Phase 1 (engine on RVF), Task 15

- Package tests (`packages/form`): 95 passed, including the 6 defect tests with `it.fails` removed.
- Typechecks: `@carbon/form`, `@carbon/react`, `erp`, `mes`, `@carbon/account`, `@carbon/onboarding`, `academy`, `starter` pass.
- ERP build: passed.
- Gzipped client JavaScript: 11,862,276 bytes. Growth: 11,497 bytes over the baseline. This is more than the plan's 10 kB limit (Task 15, step 3), so execution stopped for a decision.
- The growth is RVF itself (`@rvf/core`, `@rvf/react`, `@rvf/react-router`, immer 10, react-tracked). The deleted engine was smaller. No second copy of a library was found.
- Dev server after restart: no "must be used within a data router" line in the log. `/login` renders on the server. `/x/part/new` and `/x/purchase-order/new` need a session, so Task 16's browser pass checks them.

## Phase 1, Task 15 after dropping `@rvf/react-router`

- Cause of most of the growth: the published `@rvf/react-router` build inlines its own copy of parts of `@rvf/core` and a second immer, because it does not list `@rvf/core` as a dependency. Tree-shaking cannot remove an inlined copy.
- Fix: `ValidatedForm` posts through React Router itself (about 50 lines) on `@rvf/react`. `validationError` and `preprocessFormData` come from Carbon and `@rvf/react`. `@rvf/react-router` is no longer a dependency.
- Side effect: `@rvf/react` does not import React Router, so the "second React Router" problem is gone. The `ssrNoExternal` entries and the vitest `mainFields` setting were removed; those three files match `main` again.
- Gzipped client JavaScript: 11,858,006 bytes. Growth: 7,227 bytes over the baseline, under the 10 kB limit. One immer copy in the bundle.
- Package tests: 95 passed. Typechecks: `@carbon/form`, `erp`, `mes` pass. `/login` (a `ValidatedForm`) renders on the server with no error in the dev server log.

## Phase 1, Task 16: end-to-end runs on the RVF engine

First set, on a dev server that had run since before the two dependency changes:

- run 1: 8 passed, 2 failed (a job completion poll timed out; a purchase order receive timed out)
- run 2: 10 passed
- run 3: 9 passed, 1 failed (the purchase order post never reached the server; the proxy answered 502 while the server was slow; every purchase order and job post that did arrive answered 302)

Second set, after a clean restart of the worktree's dev server:

- phase 1 run 1: 10 passed, 0 failed
- phase 1 run 2: 10 passed, 0 failed
- phase 1 run 3: 10 passed, 0 failed

"This Suspense boundary received an update before it finished hydrating" shows about once per page load in every run. It is not from the form engine: it also shows on the parts list, which renders no form, with no interaction (a throwaway probe test, since deleted). It needs its own investigation.

## Phase 1, Task 16: browser pass (worktree stack, agent-browser)

The main checkout's stack was down (its type generation failed on a Docker image pull), so each form is compared with the old engine's behavior that the phase 0 tests lock in.

| # | Form | Result | What was checked |
| --- | --- | --- | --- |
| 1 | New part (`/x/part/new`) | PASS | Defaults show. An empty save shows "Part ID is required" and "Short description is required" and focuses Part ID. Typing clears that field's error. Unit cost 12.5 commits. Save redirects to the part. |
| 2 | Part costing form | PASS | Unit cost shows the saved 12.50. A change, then a sidebar link, shows "Unsaved changes"; "Stay" keeps the value. After Save, leaving shows no prompt. A reload shows 13. |
| 3 | Purchase order line | PASS | Picking the part fills description, unit price 13 and unit EA. Quantity 4 saves: 4 x US$13.00 = US$52.00. |
| 4 | Supplier approval (fetcher form) | PASS | Covered by the e2e test "an approved supplier can be ordered from" in all 3 clean runs. |
| 5 | Material form, sizes list | PASS after a fix | Removing the first of two typed sizes kept the FIRST value. Cause: `Array` keyed rows by index (`${item}-${index}` is "[object Object]-0"), the same on the old engine. Fixed to `key={item.key}`, with a defect test. Changing the substance clears the grade (the in-form field setter). Save created BR-ANGLE.3/4 in. |
| 6 | `/mfa` code form | SKIP | Needs an enrolled second factor; the test account has none. The auto-submit is covered by defect test 2 (real `InputOTP`, route action runs once). |

Differences from the old engine: the 4 spec fixes (defects 1 to 5) and the `Array` removal fix. No other difference found.

## Task 25: final checks (2026-11-26, `origin/main` merged in)

- Package tests: `@carbon/form` 105, `@carbon/query` 50, `@carbon/react` 203, `@carbon/testing` 3, `@carbon/checks` 871 passed.
- Typechecks: `@carbon/form`, `@carbon/query`, `@carbon/react`, `@carbon/testing`, `@carbon/ee`, `erp`, `mes` pass.
- Conformance gate: it first failed with `no-unmounting-dialog` on `useRuleViolations`. The modal is now always rendered with `open`; the gate passes.
- Lookup check (temporary harness test, `itemReplenishment` reads held 4 s): purchase order line kept quantity 7, quote line kept its typed description, job kept quantity 12. Each saved record holds the typed value.
- Job operation after the merge (temporary harness test, `workCenterProcess` reads held 4 s): CNC Mill picked, then Welding. The description typed during the read was kept. CNC Mill does not run Welding, so it was cleared, and Welding's only work center (TIG Welder Cell) was selected.
- Receipt race: after the modal change, the receipt test failed in 6 of 10 runs. With the old modal code back for an A/B, it failed 1 of 3. The post answered with rule violations, and the harness checked for the question once, before it opened. The harness now waits for the question or for the dialog to close.
- Official suite, final code:
  - run 1: 10 passed, 0 failed (2m 11s)
  - run 2: 10 passed, 0 failed (2m 5s)
  - run 3: 10 passed, 0 failed (1m 59s)
