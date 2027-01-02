# @carbon/testing

The helpers Carbon's browser tests are written with, the test ids the app shares with them, and the pieces CI uses to split and report a browser run and to report the integration run. No tests, records or runner live here: they are in `tests/e2e/`.

## The rules are the test titles

```bash
cd packages/testing && pnpm exec vitest list
```

- These tests cover `TestFormInput`, the test areas a change reaches (`src/areas.ts`), the app image tags (`src/app-image.ts`), the results table (`src/results-table.ts`), the integration report (`src/vitest-results.ts`) and the Realtime lines of the `network` attachment (`src/realtime-frames.ts`). No test in `tests/integration/` covers this package.
- `app.goto` to the page already open drops what the last visit left open, on a slow computer too: `tests/e2e/shared/page-reopen.e2e.ts`.
- The helpers are exercised by the browser flows in `tests/e2e/`. CI runs them only when asked: a `/e2e` comment on a PR, or Run workflow for main (`.github/workflows/browser-tests.yml`).
- The test id rules are a check and a lint rule, with their own tests: `ci/checks/src/conformance/ui/unused-test-id.ts` and `ci/checks/src/oxlint/rules/no-literal-test-id.ts`.

## Rules no test proves yet

- `ui` waits for the page to be idle before each step (`createUi`).
- A press that saves fails after 30 seconds when no save starts (`ANSWER_TIMEOUT`).
- A save is seen on the control pressed, its form, or a submission the router starts; opening a page is not one. A button that makes its record by opening a page (a purchase order's Invoice) is tapped with `waitForPage` (`watchSave`, `Action.tap`).
- A wait whose read runs in the page looks again while a full page load replaces it: `poll` in `src/ui.ts` reads from Node, `until` checks in the page on every frame (Playwright's `waitForFunction`, which runs the check again in the new page). Playwright's `expect.poll` gives up on a read that throws.
- A picker given `any` picks one of its own options, and `ui.save` returns what it picked.
- A browser dialog (confirm, alert) the app opens fails the test (`page` in `src/helpers.ts`).
- `app.goto` waits for a save in flight to finish, then moves through the app's own router, closing the last page's toasts first; it loads the page in full when the page is not the app yet, the path is another app's (a path is the ERP's), the router did not get there, or it showed the same route for another record (`createApp`, `nothingSaving`, `openInApp` in `src/ui.ts`).
- A wait for the page to be idle that runs out says what kept it busy (`appBusyWith`); a failed test's requests and Realtime frames (joins, their answers, closes, broadcasts) are its `network` attachment (`src/helpers.ts`).
- A control's name given as a string matches the whole name, case-sensitively, icon glyphs allowed (`byName` in `src/ui.ts`); a page's text is read as drawn (`textOf`).

## Where to start reading

- Test id names and kinds: `TestRegistry`, `getTestId` in `src/registry.ts`.
- Filling forms, pressing buttons and reading pages: the `Ui` interface and `createUi` in `src/ui.ts`.
- Declaring a record and giving it to a test: a class extending `TestRecord` (its `create`, its actions as methods, `assert`), and `bindCreate`, `bindRecord` in `src/record.ts`.
- What every test gets (`ui`): `test` in `src/helpers.ts`.
- A form's input type from the app's validator: `TestFormInput`, `form`, `any` in `src/form.ts`.
- Finished records to copy: `tests/e2e/records/`.

## Domain terms

- Record — one kind of thing a test makes (a part, an order). Its `create` fills the whole form, makes up with `faker` what the test does not say, and returns it as `entered`.
- Action — what a user can do to a record. It opens the page it works on and acts as a person does.
- Assert — under `assert`, what a record's pages must show (`part.assert.hasName`). It reads the page, never the database.
- Test id — `<record>.<verb>` under a kind (action, dialog, form). An id is for what a test fills, and for the few buttons no name singles out. A field is found by its validator key.
- Press — a button, tab or radio is found by what it reads (`ui.press("Finalize")`). `saves: true` for the press that posts a form; a plain press for one that only opens a dialog or drawer.
- Settings — `test` reads `CARBON_TEST_SEED`. `tests/e2e/playwright.config.ts` sets it with the other `CARBON_TEST_*` variables and says what each is.
- A run makes new records with unique names and leaves them in the company.

## Never

- Type a test id as a string at the element. Add the name to `TestRegistry` in the change that adds the test, and use `getTestId`.
- Give an element a test id so a test can read it. Read it by its text, role and name (`ui.sees`, `ui.status().sees`, `ui.in`).
- Find an element by CSS. Only the functions in `src/ui.ts` that run in the page read the toast library's own attributes (`data-sonner-toast`), to close a toast in the way.
- Sleep or wait a fixed time. Wait for `idle`, a submission or a locator.
- Import `@carbon/testing/helpers` from app code. It loads the test runner. App code imports `@carbon/testing` only.
- Read or change the database from a browser test. What no page shows is tested in `tests/integration/`.

## How it connects

- apps and UI packages (`apps/erp`, `apps/mes`, `packages/form`, `packages/react`, `packages/ee`) import `getTestId` from the root export. `src/registry.ts` imports nothing, so it is safe in the browser.
- tests/e2e imports the helpers. `tests/e2e/test.ts` extends `test` with `carbon`, the test user's `Actor`: its page, `ui`, `app` and every record; `carbon.browser.new()` is another actor in a browser of its own.
- CI imports `./areas`, `./app-image` and `./results-table` to pick, start and report a browser run. It runs `src/merge-results.ts` (the browser run) and `src/integration-results.ts` (the integration run) with Node to write the report.
- This package must not import app code. A validator is imported by the record, with `import type`.
- Renaming or removing a test id breaks a fork's tests. Ask first.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/testing
```

## Design records

- `tests/e2e/README.md` — how a run is set up and started.
- `.claude/rules/conventions-ui.md` (Test ids), `.claude/rules/conventions-forms.md` (Test ids), `.claude/rules/testing.md`.
