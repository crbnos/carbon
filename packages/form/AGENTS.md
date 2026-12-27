# @carbon/form

The form system: `ValidatedForm`, the field components, and the helpers a route action checks a request with. Schemas are plain zod.

## The rules are the test titles

```bash
cd packages/form && pnpm exec vitest list
```

- `src/behavior/` holds the rules of a rendered form: when errors show, what a submit does, defaults, the unsaved-changes prompt.
- `src/zod.test.ts` holds the rules of `validator` and its `request` call.
- No test in `tests/integration/` covers this package. The browser flows in `tests/e2e/` fill real forms; they run in CI only on demand (a `/e2e` comment).

## Rules no test proves yet

- A field component that renders its own `FormControl` gives it `getTestId("field", name)`. Browser tests find the field by it.
- `validationError` is the answer an action returns for an invalid body.

## Where to start reading

- The form itself: `ValidatedForm` in `src/ValidatedForm.tsx`.
- Checking an action's request: `validator` in `src/zod.ts`.
- The fields: `src/components/index.ts`.
- Filling other fields from a lookup after a pick: `useAutofillQuery` (`packages/form/src/useAutofillQuery.ts`).
- Whether a field shows as optional: `isFieldOptional` (`packages/form/src/internal/isFieldOptional.ts`).
- A test's rendered form: `src/behavior/renderForm.tsx`.

## Domain terms

- Validator — a zod schema built with `z` and `zfd`. A form takes the schema itself. The `validator` wrapper is for route actions only.
- Request check — `validator(schema).request(args, options)` checks the method, then the named route params, then the body (form data or JSON). It answers the parsed data or `invalid`, which the action returns as it is. Without a schema it reads no body.
- Legacy action — an action that calls `assertIsPost`, checks permissions and then validates form data by hand. Many remain. Do not write new ones.
- Controlled field — the `*Controlled` variant of a field takes its value from the caller. The plain one keeps its own.
- Form barrel — the ERP imports fields from `~/components/Form`, which adds the domain selectors (customer, item, location). Other apps import from `@carbon/form`.
- Field id — a field's element id is its name, after the form's `fieldIdPrefix` (`useFieldId`). A form that can render beside another with the same field names takes a prefix, so each label names its own input.
- Edit form — carries a hidden `id` and `CustomFormFields` for its table.

## Never

- Parse a body with the schema's own `parse` or `safeParse` in an action. Use `validator`.
- Answer an action with `json`. Use `data`.
- Import a file under `@carbon/form/src/`.
- Import `t` from `@lingui/core/macro` in a component. Use `useLingui`.
- Add a field component, or change `ValidatedForm` props or the exports of `src/server.ts`, without asking.

## How it connects

- apps (`apps/erp`, `apps/mes`, `apps/academy`, `apps/starter`) and `packages/account` render its forms and check requests with it.
- @carbon/react — the layout and overlay components a form sits in. This package depends on it, never the reverse.
- @carbon/testing — the test ids on fields.
- @carbon/query — `useAutofillQuery` runs its lookups through it.
- An action makes one service-function call through `authorize` after the request check.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/form
```

## Design records

- `.claude/rules/conventions-forms.md` — validators, actions, the checklist.
