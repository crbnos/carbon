# @carbon/form

- A form takes the schema; the `validator` wrapper is for route actions only. Write no new `assertIsPost` actions. The ERP imports fields from `~/components/Form`.
- In an action never `parse` or `safeParse` the body (use `validator`) or answer with `json` (use `data`). Never import `t` from `@lingui/core/macro` in a component. `@carbon/form` depends on `@carbon/react`, never the reverse.
- Ask before adding a field component or changing `ValidatedForm` props.
