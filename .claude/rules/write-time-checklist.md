---
paths:
  - "apps/**"
  - "packages/**"
---

# Write-time checklist

Answer before you write a file, and again over the diff before you commit. `/execute`, `/fix` and `/self-review` run this list.

- Pick the sections the task touches, not only the file in front of you.
- This file holds the questions for all code. Server code also answers `write-time-checklist-server.md`, UI code `write-time-checklist-ui.md`; each loads with its files. Over a diff, answer all three.
- Skip a line marked Only if unless its condition holds.
- A bracketed name is the rule in `.claude/rules/` with the detail; a bracketed path is the feature guide. Each question stands alone.

## Enforced by a check

The commit fails on these; do not re-answer them. If a check fires, fix the code. Never baseline a new hit. `no-unscoped-kysely-write`, `status-write-guarded`, `status-write-through-machine`, `counter-write-relative`, `no-discarded-query-error`, `no-unguarded-submit`, `no-raw-revalidator`, `no-unmounting-dialog`, `no-state-copy-of-loader-data`, `no-inline-unique-violation`, `no-foreign-key-without-on-delete`, `no-local-timezone`, `no-missing-audit-column`, `no-required-column-without-default`, `no-numeric-precision`, `no-raw-rounding`, `route-action-shape`, `service-fn-file`, `no-db-client-in-service`, `function-redefinition-keeps-changes`, `journal-reads-reviewed`.

## Dates and numbers

- No JavaScript `Date` for parsing, formatting or arithmetic. [date-handling]
- "Today" has one source per layer: an engine takes an injected `todayDate` in the company zone; the UI takes the loader's `locationToday` prop; SQL uses `location_today(location_id, company_id)`, never `CURRENT_DATE` in a location function. Memo and cache keys include today. [date-handling]
- Only if a date fallback chain (`promisedDate → orderDate + leadTime`) on a document row: does a sibling engine already have one? Extract one pure function and call it from both. [`packages/planning/docs/mrp-system.md`]
- Only if the logic reads a bounded window: an entity whose evidence lies outside the window gets no verdict. Test the last day in and the first day out.
- Only if the logic compares or converts quantities: measure in the unit the action writes. Check the view definition; a derived sum may include scrap. [numeric-precision]
- A stored number used as a loop step or divisor is clamped (`Math.max(1, …)`) and tested at 0 and NaN. A numeric setting has the same range in its SQL `CHECK` and its `.min()`/`.max()`. [numeric-precision]

## Dead code

- Name the importer before you export. A validator with no caller is deleted.
- Writing the second of a pair (`Production*` / `Purchasing*`)? Extract the shared part first; copies drift.

## Docs, in the same commit

- A new file in a subsystem joins its rule's `paths:`. A new export, table, column or `ui/` file gets its AGENTS.md line. A new enum value, sibling or redefined function updates every list and "newest definition" pointer. A rename is grepped across `.ai/`, `.claude/rules/`, `**/AGENTS.md`, `docs/content` and migration comments. [keep-sources-in-sync]
- Comments state the design reason, not a number that will rot. A comment that names a code path names one that exists.

## Tests, written first

- Every guarded write has a wire-level test that asserts the predicate and its parameters. Precedent: `apps/erp/app/modules/shared/sort-order.test.ts` (a Kysely `DummyDriver`).
- Every read-then-write: list the interleavings, and write a test for each that feeds a different value at the write than at the read.
- Every guard ships with a test that submits what it rejects: a foreign id, a non-open row, a boundary value, a second concurrent call, a 0 or NaN step.
