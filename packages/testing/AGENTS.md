# @carbon/testing

## Rules no test proves yet

- A save is seen on the control pressed, its form, or a submission the router starts; opening a page is not one. A button that makes its record by opening a page (a purchase order's Invoice) is tapped with `waitForPage` (`watchSave`, `Action.tap`).
- A wait whose read runs in the page looks again while a full page load replaces it: `poll` in `src/ui.ts` reads from Node, `until` checks in the page on every frame (Playwright's `waitForFunction`, which runs the check again in the new page). Playwright's `expect.poll` gives up on a read that throws.

## Domain terms

- Record — one kind of thing a test makes (a part, an order). Its `create` fills the whole form, makes up with `faker` what the test does not say, and returns it as `entered`.
- Action — what a user can do to a record. It opens the page it works on and acts as a person does.
- Assert — under `assert`, what a record's pages must show (`part.assert.hasName`). It reads the page, never the database.
- Test id — `<record>.<verb>` under a kind (action, dialog, form). An id is for what a test fills, and for the few buttons no name singles out. A field is found by its validator key.
- Press — a button, tab or radio is found by what it reads (`ui.press("Finalize")`). `saves: true` for the press that posts a form; a plain press for one that only opens a dialog or drawer.
- A run makes new records with unique names and leaves them in the company.

## Never

- Give an element a test id so a test can read it. Read it by its text, role and name (`ui.sees`, `ui.status().sees`, `ui.in`).
- Find an element by CSS. Only the functions in `src/ui.ts` that run in the page read the toast library's own attributes (`data-sonner-toast`), to close a toast in the way.
- Sleep or wait a fixed time. Wait for `idle`, a submission or a locator.
- Import `@carbon/testing/helpers` from app code. It loads the test runner. App code imports `@carbon/testing` only.
- Read or change the database from a browser test. What no page shows is tested in `tests/integration/`.

## How it connects

- apps and UI packages (`apps/erp`, `apps/mes`, `packages/form`, `packages/react`, `packages/ee`) import `getTestId` from the root export. `src/registry.ts` imports nothing, so it is safe in the browser.
- This package must not import app code. A validator is imported by the record, with `import type`.
- Renaming or removing a test id breaks a fork's tests. Ask first.
