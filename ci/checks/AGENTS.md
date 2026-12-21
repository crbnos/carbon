# @carbon/checks

Two kinds of rule about the code: the `carbon` oxlint rules, for what one TypeScript file shows, and the conformance gate, for the rest: one rule per check, failed on any violation the committed baseline does not list. Also clobber detection, migration order, guarded-code warnings, SQL invariants and license headers.

## The rules are the test titles

```bash
cd ci/checks && pnpm exec vitest list
# One lint rule, or one check
cd ci/checks && pnpm exec vitest list src/oxlint/rules/no-literal-test-id
cd ci/checks && pnpm exec vitest list src/conformance/routes/no-bare-outlet
```

- A rule's or a check's comment says why it exists: the rule, its exemptions, the incident. This guide does not repeat it.
- `src/provenance.test.ts` fails a check that does not replay its past fix, and a check a `conformance/` file exports that is not in `CHECKS`.
- `src/oxlint/plugin.test.ts` fails a lint rule that `oxlint.config.ts` does not turn on.
- `src/checks.test.ts` fails a message that names a path which does not exist.
- No folder of `tests/integration/` tests this package. The invariants and the workflow event check need a database and no CI job runs them.

Write a title as the rule ("flags a status write with no lock"), never as the mechanism. A test is a fixture string in and the literal violations out, with the case that must not match beside it.

## A lint rule or a check

- Write a lint rule (`src/oxlint/rules/`) when one TypeScript file shows the mistake and the code has none left. It shows in the editor and fails the commit of that file.
- Write a check when the rule reads SQL, guides or several files, or when old violations stay: only a check has a baseline.
- First look for a rule oxlint already has (`no-restricted-imports`, `no-restricted-exports`).
- Fix a check's last baselined violation and it can become a lint rule.

## Rules no test proves yet

- A lint rule does not say which files it reads: the `overrides` of the root `oxlint.config.ts` do.
- A file under `src/oxlint/` imports nothing at run time but its own files, with their `.ts`: Node loads the plugin, for every lint.
- One line is exempt with `// oxlint-disable-next-line carbon/<rule> -- <reason>`. An unused one is a warning.
- A check file holds one `defineCheck` and no constant, helper or type at module level. What only one check uses is inside its `rule()`.
- A file of `src/sources/` does not import a check, and neither does its test.
- Checks share nothing but their loaders. The gate runs them on worker threads in any order (`collectFindings`).
- A second occurrence of a baselined snippet in the same file is not reported (`src/baseline.ts` keys by check id, file and snippet).
- The guarded-code script always exits 0 (`src/scripts/guarded-code.ts`).

## Where to start reading

- The three forms of a check, first that fits: `defineCheck` in `src/check.ts` (banned patterns as data, `rule()` over `files`, `rule()` over `reads`).
- A lint rule: `src/oxlint/syntax.ts` (types and helpers), `findings` in `src/oxlint/findings.ts` (its test), then `src/oxlint/plugin.ts` and `oxlint.config.ts`.
- Registering a check: import it in `src/checks.ts` and add it to `CHECKS`.
- The gate: `collectFindings` and `newViolations` in `src/run.ts`.
- Shared inputs: `src/sources/inputs.ts`. Look there before you write a loader.
- Parsed SQL: the header of `src/sources/sql.ts`. Parsed TypeScript: `parseTypescript` in `src/sources/syntax.ts`.
- Proof a check must give: `src/provenance.ts`.
- What the guides cost (sizes, what one file loads, the costliest rules): `guideReport` in `src/guide-report.ts`, printed by `pnpm --filter @carbon/checks guide-report`.
- The agent guide checks (`src/conformance/guides/`): rules (any `.md` under `.claude/rules/`, subfolders included), `AGENTS.md` files, feature docs, the root `BACKWARD_COMPATIBILITY.md`, and the READMEs beside code with `.ai/docs` (path, name and command checks only), all read by `loadGuides` in `src/sources/guides.ts`. `guide-path-exists`, `guide-command-exists` (a `cd <folder> &&` command names a real folder, and its vitest filters match files there), `guide-symbol-exists` (a camelCase name in backticks is in some source file), `guide-size-budget` (per file, and 48 KB of feature docs per `AGENTS.md`), `file-load-budget` (the guides above a source file plus the rules matching it, summed, at most 70 KB), `rule-glob-matches`, `feature-doc-linked` (a feature doc its nearest `AGENTS.md` names), `no-claude-md` (no tracked `CLAUDE.md`), `rule-in-task-router` (top-level rules and the root Task Router list agree) and `rule-covers-one-feature` (a top-level rule whose globs all sit in one feature's folder moves there). `skill-frontmatter` reads the skills: a `SKILL.md` opens with frontmatter and its `name:` is its folder.

## Domain terms

- Baseline — `src/conformance/baseline.json`, the violations that existed before a check did. It only grandfathers; a new violation is fixed in the code.
- Loader — a function `(root) => T` that reads one input. The repo runs each once and shares the result. The gate groups checks by the first loader each declares, so a check that reads the migrations declares them first.
- Input — anything a rule reads from the repo: a file, a JSON list, a pinned value. It is a loader in `reads`, never a read inside `rule()`, so a test passes its own value to `check.find`.
- Incident — `provenance.incidents`: the commit of the past fix. The test replays the code from before it and expects a finding.
- Guard — `provenance.guards`: the file that states a rule nobody broke yet. A check declares incidents or guards, never both.
- SQL fixture — text that is not a whole statement parses to nothing, so its test passes without testing anything. Write `CREATE TABLE t (…)`.
- Clobber — a view or function redefined on the branch and on main since the merge base.
- Guarded code — `guarded-code.json` maps race-protected functions to the database tests that prove them. A warning, not a gate.
- Invariant — a `.sql` file in `src/invariants/` that returns the rows breaking a rule. None means healthy.

## Never

- Regenerate the baseline, or remove a check, to silence a violation. Ask before `pnpm --filter @carbon/checks baseline`.
- Ignore a clobber warning. Rebase first.
- Write a rule about what SQL does as a regex. Read `sqlFragments`.
- Change what an existing check reports, or add to `OBJECT_PATTERNS`, without asking: both change the CI gate.
- Run `oxlint --fix-suggestions` or `--fix-dangerously`. They can change what the code does.

## How it connects

- CI — `.github/workflows/check.yml` runs the gate (`gate`, `src/run.test.ts`) on its own, in Lint: on a pull request, and each night on main. The package's `test` script excludes `src/run.test.ts`, so the Test job's `pnpm test` does not run it again. It also runs the guarded-code script; the database tests job runs `migration-order`.
- pre-commit — `scripts/git-hooks/pre-commit` runs the same gate; `CARBON_SKIP_CONFORMANCE_CHECK=1` skips it.
- harness — `FLOOR_GATES` in `packages/harness/src/gates.ts` runs the tests and `clobbers`.
- Reads, never is read — this package reads every app and package as text. No app or package imports a check; only the root `oxlint.config.ts` loads the lint rules.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/checks
```

The other tools are the `scripts` of `package.json`.

## Design records

- The rules the concurrency checks enforce: `.claude/rules/concurrency.md`
- Test house style: `.claude/rules/testing.md`
