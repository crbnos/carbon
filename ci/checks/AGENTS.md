# @carbon/checks

## The rules are the test titles

- A check's comment says why it exists: the rule, its exemptions, the incident. This guide does not repeat it.
- No folder of `tests/integration/` tests this package. The invariants and the workflow event check need a database and no CI job runs them.

Write a title as the rule ("flags a status write with no lock"), never as the mechanism. A test is a fixture string in and the literal violations out, with the case that must not match beside it.

## Rules no test proves yet

- A check file holds one `defineCheck` and no constant, helper or type at module level. What only one check uses is inside its `rule()`.
- A file of `src/sources/` does not import a check, and neither does its test.
- Checks share nothing but their loaders. The gate runs them on worker threads in any order (`collectFindings`).

## Domain terms

- Baseline — `src/conformance/baseline.json`, the violations that existed before a check did. It only grandfathers; a new violation is fixed in the code.
- Loader — a function `(root) => T` that reads one input. The repo runs each once and shares the result. The gate groups checks by the first loader each declares, so a check that reads the migrations declares them first.
- Input — anything a rule reads from the repo: a file, a JSON list, a pinned value. It is a loader in `reads`, never a read inside `rule()`, so a test passes its own value to `check.find`.
- Guard — `provenance.guards`: the file that states a rule nobody broke yet. A check declares incidents or guards, never both.
- Plugin rule — a rule about TypeScript syntax lives in `oxlint-plugins/carbon.mjs`, enabled at `warn` in the root `oxlint.config.ts`, and a check reads its findings (`src/sources/oxlint.ts`). Report the callee, not the whole call: the baseline key is the matched text.
- SQL fixture — text that is not a whole statement parses to nothing, so its test passes without testing anything. Write `CREATE TABLE t (…)`.

## Never

- Regenerate the baseline, or remove a check, to silence a violation. Ask before `pnpm --filter @carbon/checks baseline`.
- Ignore a clobber warning. Rebase first.
- Write a rule about what SQL does as a regex. Read `sqlFragments`.
- Change what an existing check reports, or add to `OBJECT_PATTERNS`, without asking: both change the CI gate.
- Run `oxlint --fix-suggestions` or `--fix-dangerously`. They can change what the code does.
