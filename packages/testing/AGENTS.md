# @carbon/testing

The helpers Carbon's browser tests are written with, and the test ids the app
shares with them. No tests, records or runner live here: they are in `e2e/ui/`.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/testing && pnpm exec vitest list
```

- These tests cover only the `TestFormInput` type. No test in `e2e/database/`
  covers this package.
- The package is exercised by the browser flows in `e2e/ui/`. They are run by
  hand, not in CI, so a rule proven only there can break unseen.
- The test id rules are checks, with their own tests:
  `ci/checks/src/conformance/ui/unused-test-id.ts` and
  `ci/checks/src/conformance/ui/no-literal-test-id.ts`.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `ui` waits for the page to be idle before each step (`createUi`).
- A tap with `waitForSubmission` fails after 30 seconds when no save starts
  (`ANSWER_TIMEOUT`).
- The run's user belongs to exactly one company (`companyOf`).
- `row` refuses an answer that is not one row.

## Where to start reading

- Test id names and kinds: `TestRegistry`, `getTestId` in `src/registry.ts`.
- Finding and driving elements: the `Ui` interface and `createUi` in `src/ui.ts`.
- Declaring a record and giving it to a test: `defineRecord`, `bindRecord`.
- What every test gets (`ui`, `mes`, `db`, `company`): `test` in `src/helpers.ts`.
- A form's input type from the app's validator: `TestFormInput`, `form`.
- Finished records to copy: `e2e/ui/records/`.

## Domain terms

- **Record** — one kind of thing a test makes (a part, an order). It has a
  `create`, actions and questions.
- **Action** — what a user can do to a record. It drives the ERP through `app`
  and the MES through `mes`, and opens the page it works on.
- **Question** — what is true about a record. It only reads `db`. `db` is
  Carbon's API with the service role key, so it could write: it never does.
- **Test id** — `<record>.<verb>` under a kind (action, dialog, form). A field
  is found by its validator key. Record data is found by its text inside an
  element that has an id.
- **Submission** — a tap that posts a form takes `waitForSubmission`. A tap
  that only opens a dialog or drawer does not.
- **Settings** — `test` reads `CARBON_TEST_*` variables. `e2e/ui/e2e.config.ts`
  sets them and says what each is.
- **Company** — every question filters by `company.id`. A table with no
  `companyId` is reached through a row that has one.
- A run makes new records with unique names and leaves them in the company.

## Never

- Type a test id as a string at the element. Add the name to `TestRegistry` in
  the change that adds the test, and use `getTestId`.
- Find an app element by its label, text, CSS or role.
- Sleep or wait a fixed time. Wait for `idle`, a submission or a locator.
- Import `@carbon/testing/helpers` from app code. It loads the test runner and
  the API client. App code imports `@carbon/testing` only.
- Change data through `db`, or put a query in a test. Changes go through the
  app; queries live in a record.

## How it connects

- **apps and UI packages** (`apps/erp`, `apps/mes`, `packages/form`,
  `packages/react`, `packages/ee`) import `getTestId` from the root export.
  `src/registry.ts` imports nothing, so it is safe in the browser.
- **e2e/ui** imports the helpers. `e2e/ui/test.ts` extends `test` with every
  record as `carbon`.
- This package must not import app code. A validator is imported by the
  record, with `import type`.
- Renaming or removing a test id breaks a fork's tests. Ask first.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/testing
```

## Design records

- `e2e/ui/README.md` — how a run is set up and started.
- `.claude/rules/conventions-ui.md` (Test ids), `.claude/rules/conventions-forms.md`
  (Test ids), `.claude/rules/testing.md`.
