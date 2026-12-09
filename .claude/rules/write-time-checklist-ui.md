---
paths:
  - "apps/*/app/**/*.tsx"
  - "packages/react/src/**"
  - "packages/form/src/**"
---

# Write-time checklist: UI code

## UI

- The server decides business rules. The UI may hint (disable, preview, show a count) but is never the only check.
- No `fetcher.submit` in a loop: one request with every id, and the server branches per row. A bulk button shows the eligible count from the handler's own predicate.
- A list filtered by status renders only that status, and every count and empty check reads the filtered set.
- Avoid `useEffect`. If you need one, put it in a named hook. Toasts come from `useAction` (`@carbon/query`), not an effect on `fetcher.data`. [conventions-forms]
- Does a component load data with an async call in `useEffect` (`(async () => …)()`, `.then(`) on the browser client? Move the read to an `api+` route and read it with `useLoaderQuery`. A router action needs no trigger; call `refetch()` after a plain `fetch`. [clientAction-patterns]
- Editable cells commit on blur or close, never per keystroke.
- A change to a shared `Grid`, `Table` or `packages/react` component for one consumer is a prop that defaults to the old behaviour.
- The loader returns only what the page renders. Do not fetch a whole table to show one field.

## Types, copy, names

- Status, type and mode values use `Database["public"]["Enums"][…]` and `z.enum(tuple)`, and accept `| null` rather than `?? ""`.
- Every literal that reaches the UI is wrapped (`t`, `<Trans>`, `<Plural>` for counts, `msg` outside components), and the `.po` catalogs are filled in the same commit. Route-action `message` strings stay plain. [i18n-lingui-system]
- One name per concept. Grep the label across `` t` ``, `aria-label`, `.claude/rules` and `docs/content` before the UI is done.
