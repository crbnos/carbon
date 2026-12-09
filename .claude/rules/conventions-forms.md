---
paths:
  - "apps/erp/app/modules/**/ui/**"
  - "apps/erp/app/modules/**/*.models.ts"
  - "apps/erp/app/components/Form/**"
  - "apps/mes/app/components/**"
  - "packages/form/**"
---

# Forms Conventions

## Do: the mechanics

- Put an ERP form in `app/modules/{module}/ui/{Feature}/{Feature}Form.tsx`. An MES form sits in its route or in `apps/mes/app/components/`.
- Put the create action in `app/routes/x+/{module}+/{resource}.new.tsx` and the edit action in `{resource}.$id.tsx`.
- In the ERP, import fields from `~/components/Form`. It re-exports `@carbon/form` and adds the domain selectors. Other apps import from `@carbon/form`.
- Use a domain selector (`Customer`, `Item`, `Location`, …) instead of a raw `Combobox` when the entity matches.
- Add `<Hidden name="id" />` for edit support, and `<Hidden name="type" value={type} />` when the action branches on a modal versus a page submission.
- Render `<CustomFormFields table="{tableName}" />` when the table has custom fields, and save them in the action with `setCustomFields(input.formData)` (`~/utils/form`).
- Drive `isDisabled` on `<Submit>` from a permission check.
- Pass a `fetcher` to a form in a drawer or modal. A plain page form may omit it.
- Match the container (drawer, modal, card, inline) of the neighbouring routes.
- Authenticate with `authorize(args.request)`. The service function's `permission` is the gate, so the action passes no gate of its own.
- React to an action's result with `useAction` from `@carbon/query` (`onSuccess`, `onError`), not an effect on `fetcher.data`.
- A page route's default export renders the form with initial values; an edit route passes the loader's row. A drawer or modal form rendered by its list route may leave its own route action-only.
- Build enum options from the const array: `thingTypes.map((t) => ({ label: t, value: t }))`.

### Test ids

- A `FormControl` that only wraps another field (a label over a `Process` select) gets no id.

## Never

- Never parse request input with `.parse()` or `safeParse` in a ValidatedForm action. Use `validator`.
- Never write a new action in the legacy shape (`assertIsPost`, a permission gate in the route, then `validator(schema).validate(formData)` and a flash redirect). Many remain; leave them until their module moves.
- Never export a `clientAction` or name the lists a form changes: `createInvalidationMiddleware` in the app root marks every cached loader stale after any action.
- Never find a field in a test by its label or placeholder.
- Never unmount a field of a form whose action saves the whole record (a closed fold, a conditional card): the save clears its column. Hide it and keep it mounted, as `FormFold` does.

## Copy from

- Form, create and edit actions: `apps/erp/app/modules/accounting/ui/PaymentTerms/PaymentTermForm.tsx`, `apps/erp/app/routes/x+/accounting+/payment-terms.new.tsx`, `payment-terms.$paymentTermId.tsx` (same folder).
- Another pair: `apps/erp/app/modules/resources/ui/WorkCenters/WorkCenterForm.tsx` and `apps/erp/app/routes/x+/resources+/work-centers.new.tsx`.
- `.superRefine`, `zfd.checkbox`, `zfd.repeatableOfType`: `apps/erp/app/modules/inventory/ui/StorageRules/StorageRuleForm.tsx` and its validator in `apps/erp/app/modules/inventory/inventory.models.ts`.
- Action with a validator, a field error and a redirect: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.
- The fields: `packages/form/src/components/`. The domain selectors: `apps/erp/app/components/Form/index.ts`.
- A test filling a form: `TestFormInput` in `tests/e2e/records/items/part.ts`.
