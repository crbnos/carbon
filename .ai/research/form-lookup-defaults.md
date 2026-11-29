# Research: defaults that a lookup fills into a form

Date: 2026-11-25. Scope: how form and data libraries fill fields from data that arrives after the user picks a value, without losing what the user typed. Form libraries are the reference here, not other ERPs: the problem is UI state, not a domain rule.

## Findings

| Source | What it does | What we take |
| --- | --- | --- |
| React Hook Form, `useForm` (https://react-hook-form.com/docs/useform) | The `values` prop resets the form when async data arrives. By default the reset replaces what the user typed. With `resetOptions: { keepDirtyValues: true }`, a field the user changed keeps its value and the other fields take the new data. | A lookup fills only the fields the user did not change. This is the library default we copy, and the option we turn on always. |
| TanStack Form, basic concepts (https://tanstack.com/form/latest/docs/framework/react/guides/basic-concepts) | Each field has meta: `isTouched` (changed or blurred), `isDirty` (the value changed, stays true after a revert), `isDefaultValue`. No documented API fills a field from async data without overwriting an edit. | "Changed by the user" must be tracked per field. A blur is not a change: a field the user only visited keeps taking defaults. |
| React docs, "You might not need an effect", fetching data (https://react.dev/learn/you-might-not-need-an-effect#fetching-data) | A late answer for an old input must not overwrite state for the current input. The fix is an `ignore` flag that the next request sets. | A lookup answer for a value that is no longer picked is dropped. |
| TanStack Query (already in Carbon, `@carbon/query`) | A query is keyed by its inputs, so an answer belongs to its key and cannot land under another one. It also exposes `isFetching`. | The lookup is keyed by the picked value. Its loading state shows on the fields it fills. |

## Conclusion

Three rules hold across the sources: an answer belongs to the value it was asked for, a field the user changed is not refilled, and the user sees that the fields are loading. Carbon has none of the three in its 52 change handlers today.
