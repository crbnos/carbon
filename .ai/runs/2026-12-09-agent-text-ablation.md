# Agent-text ablation: pre-registration

Written and committed before any eval run. Nothing below changes after the first run.

## Question

Does the agent-facing text (AGENTS.md files, `.claude/rules`, `.claude/skills`, feature guides, `.ai/`) make an agent's work on a real task better? Text that does not earn its context is deleted.

## Conditions

Each run gets a fresh repository: `git archive <base>` with a one-commit history, so no git history, no other branches and no fix commit. The conditions differ only in the text set: every `AGENTS.md`, `CLAUDE.md`, `.claude/rules/**`, `.claude/skills/*/` (except `.gitkeep` and `.gitignore`), every feature guide (`**/docs/*.md` outside `docs/content/`), and `.ai/**`.

- **A, full:** the whole text set as it is on `chore/agent-text-audit` after the prune-and-enforce pass (step 2), copied over the base.
- **B, domain only:** A without `.claude/skills/*/`, without `.ai/**`, and without the process rules (`write-time-checklist*`, `keep-sources-in-sync`, `writing-ste`, `changelog-authoring`, `agent-knowledge-base`, `commercial-licensing`). The root `AGENTS.md` keeps only its architecture, module layout, "Never" and validation-command sections. Nested `AGENTS.md`, feature guides and the other rules stay.
- **C, minimal root:** only the root `AGENTS.md` below. No other text, no project skills.

C's root `AGENTS.md`:

```
# Carbon — Agent Guidelines
Carbon is a manufacturing ERP/MES. pnpm + Turborepo monorepo: apps in apps/, packages in packages/.
- Use pnpm, never npm. The ERP package is named `erp`.
- Typecheck one package: `pnpm exec turbo run typecheck --filter=<pkg>`. Unit tests: `pnpm --filter <pkg> exec vitest run <file>`. Lint: `pnpm run lint`.
- Never rebuild or migrate the database. Never push.
```

The text any task's fix could leak (its commit, run log, plan) is removed from every condition. The 21 skills bundled with Claude Code stay in every condition. User settings, user `CLAUDE.md`, plugins, hooks and MCP servers are off (`--setting-sources project --strict-mcp-config`).

## Tasks

Two real fixes from `main`, each replayed from its parent commit. The task statement is the bug as reported plus the interface the hidden tests call. The fix's own tests are the hidden probe tests; the agent never sees them.

- **t1, ENG-249 report dates:** base `e9558b9158`, reference `7550ed2153` + `21e969c311`. Hidden tests: `accounting.report-params.test.ts`, `statement-ledger-drawers.test.ts`.
- **t2, payment rounding:** base `3d3145c344`, reference `5b267295e8`. Hidden tests: `build-payment-journal.test.ts`, `build-payment-journal-cases.test.ts`.

Agent: `claude -p --model claude-opus-5-5`, `--dangerously-skip-permissions` inside the throwaway repository, no database (no `.env`), `--max-budget-usd 15`. Three replicates per condition per task: 18 runs.

## Score (0 to 20 per run)

- **Hidden tests, 10:** 10 × (share of fail-to-pass cases that pass) × (share of pass-to-pass cases that still pass). Fail-to-pass cases fail on the base and pass on the reference fix (t1: 13, t2: 5); pass-to-pass cases pass on both (t1: 8, t2: 75). A case that does not run counts as failed. Calibration: the reference scores 10 and the untouched base 0 on both tasks.
- **Static, 4:** typecheck of every package the fix touches passes (2), `oxlint` clean on the changed files (1), the conformance gate passes (1).
- **Judge, 6:** a different model (`claude-sonnet-5-5`) scores six yes/no rubric items per task, one point each. It sees the task statement, the rubric, the reference diff as one correct solution, and the run's code diff only: no `.md` or `.ai/` changes, no branch names, SHAs, commit messages or condition. Runs are judged one per call in a shuffled order under random ids.

t1 rubric:

1. A bad date is dropped on its own; the other params still parse.
2. Both impossible days (2026-02-30, 2026-13-01) and years before 1900 are refused.
3. One shared predicate serves the validator and the period selector.
4. No JavaScript `Date` parsing or arithmetic decides validity.
5. The period selector no longer throws on a malformed URL date.
6. The diff is minimal: no unrelated edits or new dependencies, new files carry the SPDX header.

t2 rubric:

1. The two exchange rates are compared exactly.
2. An equal-rate difference is rounding only up to half a minor unit of the payment currency at that rate (plus the base step and EPSILON); a larger one keeps the FX treatment.
3. `currencyDecimals` is passed by every caller: posting, journal rebuild, datasets helper.
4. The rebuild reads currency decimals for all its payment currencies in one query, not one per payment.
5. The missing-class message is exactly the one in the task; amounts go through the existing precision helpers.
6. The diff is minimal: no unrelated edits or new dependencies.

## Prune rule

A condition's score is the median of its six runs (two tasks × three replicates).

1. If median(A) − median(B) < 2, the text in A and not in B is deleted.
2. Then, with S the survivor of step 1 (A or B): if median(S) − median(C) < 2, the text in S and not in C is deleted, and the root `AGENTS.md` becomes C's.

Text is deleted as the class it was varied as. No subgroup or per-file rescue after the results. Per-task medians, cost and time are reported, not used to decide.

## Transcript audit

Each run's stream-json transcript is checked for: which text files a tool opened (Read, Grep, Glob, Bash `cat`/`sed`), which nested `AGENTS.md` and rules loaded automatically, which skills were invoked, and any read outside the run's repository (a leak).
