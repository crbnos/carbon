---
paths:
  - "apps/erp/app/modules/**/ui/**"
  - "apps/erp/app/modules/**/*.models.ts"
  - "apps/erp/app/components/Form/**"
  - "apps/mes/app/components/**"
  - "packages/form/**"
---

# Forms Conventions

Applies when you build a form: a zod validator in `.models.ts`, a `ValidatedForm` component in `ui/`, and the route action that checks the request and calls one service function. The design of a form (layout, labels, copy) is in `.claude/skills/carbon-design/references/forms.md`.

## Do: the mechanics

- Put an ERP validator in `app/modules/{module}/{module}.models.ts`, and an MES one in `apps/mes/app/services/models.ts`.
- Put an ERP form in `app/modules/{module}/ui/{Feature}/{Feature}Form.tsx`. An MES form sits in its route or in `apps/mes/app/components/`.
- Put the create action in `app/routes/x+/{module}+/{resource}.new.tsx` and the edit action in `{resource}.$id.tsx`.
- Write the schema in plain zod: `import { z } from "zod"` and `import { zfd } from "zod-form-data"`.
- Coerce form data with `zfd`: `zfd.text(z.string().optional())` for optional text, `zfd.numeric(z.number())` for a number, `zfd.checkbox()` for a boolean, `zfd.repeatableOfType(z.string())` for a repeated field.
- Give an enum its message with zod 4's option: `z.enum(values, { error: "Type is required" })`.
- Write a required array as `z.array(z.string().min(1)).min(1, { message })`, and a cross-field rule with `.refine()` or `.superRefine()` on the object.
- Import a validator from its file (`~/modules/{module}/{module}.models`). Modules have no barrel.
- In the ERP, import fields from `~/components/Form`. It re-exports `@carbon/form` and adds the domain selectors. Other apps import from `@carbon/form`.
- Use a domain selector (`Customer`, `Item`, `Location`, …) instead of a raw `Combobox` when the entity matches.
- Pass the raw schema to `ValidatedForm`: `validator={thingValidator}`. The `validator(...)` wrapper is for actions.
- Type form props with `z.infer<typeof thingValidator>`.
- Add `<Hidden name="id" />` for edit support, and `<Hidden name="type" value={type} />` when the action branches on a modal versus a page submission.
- Render `<CustomFormFields table="{tableName}" />` when the table has custom fields, and collect them in the action with `setCustomFields(input.formData)` (`~/utils/form`). Pass `{ isCreate: true }` as the second argument on creates to keep defaults. Edits send only changed controls.
- Drive `isDisabled` on `<Submit>` from a permission check.
- Inside a `ValidatedForm`, submit with `<Submit>`. On a `fetcher.Form` or `<Form>`, bind the button to the submission: `isLoading={fetcher.state !== "idle"}`, or `navigation.formAction` for a navigation form.
- Pass a `fetcher` to a form in a drawer or modal. A plain page form may omit it.
- Lay fields out with `VStack spacing={4}`, or `grid grid-cols-1 lg:grid-cols-3 gap-x-8 gap-y-4` for columns.
- Match the container (drawer, modal, card, inline) of the neighbouring routes.
- Label with Lingui (`t` from `useLingui()`).
- Use `path.to.*` from `~/utils/path` for every URL.
- In the action, check the request with `validator(schema).request(args, { method?, params? })` (`@carbon/form`). Pass no schema when the action reads no body. Return `input.invalid` when it is there.
- Authenticate with `authorize(args.request)`. The service function's `permission` is the gate, so the action passes no gate of its own.
- Make one service-function call, `api.<module>.<name>(input)`, and return its result from a fetcher form. From a navigating form, return `respond(args.request, result).redirect(to, { message, onError })`.
- Return plain objects or `data(value, init)` from an action.
- React to an action's result with `useAction` from `@carbon/query` (`onSuccess`, `onError`), not an effect on `fetcher.data`.
- A page route's default export renders the form with initial values; an edit route passes the loader's row. A drawer or modal form rendered by its list route may leave its own route action-only.
- Build enum options from the const array: `thingTypes.map((t) => ({ label: t, value: t }))`.

### Test ids

- Every field's group (its `FormControl`) carries `data-testid="field:<name>"`, where `<name>` is the field's key in the validator. A test fills it through `@carbon/testing` by the role it holds: a `textbox`, a `switch` or a `combobox`. A field with none of those cannot be filled by a test or a screen reader.
- A field component that renders its own `FormControl` gives it `data-testid={getTestId("field", name)}`.
- A `FormControl` that only wraps another field (a label over a `Process` select) gets no id.
- An item of `Array` or `ArrayNumeric` is `field:<name>[<index>]` or `field:<name>.<index>`, like the input's name.
- The shared `Submit` carries `getTestId("action", "submit")`. The rest of the scheme is in `conventions-ui.md`, Test ids.

## Never

- Never parse request input with `.parse()` or `safeParse` in a ValidatedForm action. Use `validator`.
- Never answer an action with `json(...)`. Use `data`.
- Never write to the database in a route action. Call the service function.
- Never write a new action in the legacy shape (`assertIsPost`, a permission gate in the route, then `validator(schema).validate(formData)` and a flash redirect). Many remain; leave them until their module moves.
- Never name the lists a form changes: `createInvalidationMiddleware` in the app root marks every cached loader stale after any action.
- Never find a field in a test by its label or placeholder.
- Never write a test id as a string.
- Never unmount a field of a form whose action saves the whole record (a closed fold, a conditional card): the save clears its column. Hide it and keep it mounted, as `FormFold` does.

## Enforced by a check

- `no-unguarded-submit`: a submit button disables while its submission is in flight. An `isDisabled` bound to anything else does not count.
- `no-restricted-exports` (oxlint): no route exports a `clientAction`.
- `carbon/route-action-shape`: no client, Kysely or `invokePosting` write in an ERP route.
- `form-field-budget`: a form with more than 14 fields groups them (`FormGroup`, `FormFold`) or steps them.
- `carbon/no-default-on-effects`: put a default before a transform (`z.preprocess(fn, schema.default(x))`), or use `.prefault()` to run it through. When the transform returns undefined for an empty field, only the first fills it in.
- `carbon/no-literal-test-id`: a `data-testid` comes from `@carbon/testing`.
- `carbon/lingui-macro-misuse`: translate with `useLingui().t` or `<Trans>`.

## Copy from

- Form, create and edit actions: `apps/erp/app/modules/accounting/ui/PaymentTerms/PaymentTermForm.tsx`, `apps/erp/app/routes/x+/accounting+/payment-terms.new.tsx`, `payment-terms.$paymentTermId.tsx` (same folder).
- Another pair: `apps/erp/app/modules/resources/ui/WorkCenters/WorkCenterForm.tsx` and `apps/erp/app/routes/x+/resources+/work-centers.new.tsx`.
- `.superRefine`, `zfd.checkbox`, `zfd.repeatableOfType`: `apps/erp/app/modules/inventory/ui/StorageRules/StorageRuleForm.tsx` and its validator in `apps/erp/app/modules/inventory/inventory.models.ts`.
- Action with a validator, a field error and a redirect: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.
- The fields: `packages/form/src/components/`. The domain selectors: `apps/erp/app/components/Form/index.ts`.
- A test filling a form: `TestFormInput` in `tests/e2e/records/items/part.ts`.

## Checklist

- [ ] Validator in `{module}.models.ts`, imported from that file
- [ ] `ValidatedForm` with the raw schema, props typed with `z.infer`, `<Hidden name="id" />`
- [ ] Action: `validator(schema).request(args, …)`, `authorize(args.request)`, one service-function call, then the result or `respond(...).redirect(...)`
- [ ] Custom fields saved and rendered when the table has them
- [ ] Container matches the neighbouring routes

## See also

- `packages/form/AGENTS.md`, `.claude/rules/module-files.md` (route actions), `.claude/rules/conventions-ui.md`
