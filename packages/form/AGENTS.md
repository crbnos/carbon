# @carbon/form

The form system: `ValidatedForm`, the field components, and the helpers a
route action checks a request with. Schemas are plain zod.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/form && pnpm exec vitest list
```

- `src/behavior/` holds the rules of a rendered form: when errors show, what a
  submit does, defaults, the unsaved-changes prompt.
- `src/zod.test.ts` holds the rules of `validator` and its `request` call.
- No test in `e2e/database/` covers this package. The browser flows in
  `e2e/ui/` fill real forms; they are run by hand, not in CI.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A field component that renders its own `FormControl` gives it
  `getTestId("field", name)`. Browser tests find the field by it.
- `validationError` is the answer an action returns for an invalid body.

## Where to start reading

- The form itself: `ValidatedForm` in `src/ValidatedForm.tsx`.
- Checking an action's request: `validator` in `src/zod.ts`.
- The fields: `src/components/index.ts`.
- Filling other fields from a lookup after a pick: `useAutofillQuery`.
- Whether a field shows as optional: `isFieldOptional`.
- A test's rendered form: `src/behavior/renderForm.tsx`.

## Domain terms

- **Validator** — a zod schema built with `z` and `zfd`. A form takes the
  schema itself. The `validator` wrapper is for route actions only.
- **Request check** — `validator(schema).request(args, options)` checks the
  method, then the named route params, then the body (form data or JSON). It
  answers the parsed data or `invalid`, which the action returns as it is.
  Without a schema it reads no body.
- **Legacy action** — an action that calls `assertIsPost`, checks permissions
  and then validates form data by hand. Many remain. Do not write new ones.
- **Controlled field** — the `*Controlled` variant of a field takes its value
  from the caller. The plain one keeps its own.
- **Form barrel** — the ERP imports fields from `~/components/Form`, which adds
  the domain selectors (customer, item, location). Other apps import from
  `@carbon/form`.
- **Edit form** — carries a hidden `id` and `CustomFormFields` for its table.

## Never

- Parse a body with the schema's own `parse` or `safeParse` in an action. Use
  `validator`.
- Answer an action with `json`. Use `data`.
- Import a file under `@carbon/form/src/`.
- Import `t` from `@lingui/core/macro` in a component. Use `useLingui`.
- Add a field component, or change `ValidatedForm` props or the exports of
  `src/server.ts`, without asking.

## How it connects

- **apps** (`apps/erp`, `apps/mes`, `apps/academy`, `apps/starter`) and
  `packages/account` render its forms and check requests with it.
- **@carbon/react** — the layout and overlay components a form sits in. This
  package depends on it, never the reverse.
- **@carbon/testing** — the test ids on fields.
- **@carbon/query** — `useAutofillQuery` runs its lookups through it.
- An action makes one service-function call through `authorize` after the
  request check.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/form
```

## Design records

- `.claude/rules/conventions-forms.md` — validators, actions, the checklist.
