# Carbon skills — index

Skills another project maintains are linked by pnpm: see `pnpm-workspace.yaml`. Authoring rules: `writing-skills/SKILL.md`.

## Pipelines

**Feature** (phased, human gates at spec + plan):

```
/research → /spec-writing → /plan → /execute → /test → /self-review
                 🛑 open questions      🛑 plan approval
```

No skill runs the whole pipeline: call each phase. The two stops are real: `/spec-writing` ends with its open questions answered, and `/execute` starts only from an approved plan.

**Bug fix**:

```
/root-cause (its runtime path if reading cannot prove the cause) → fix (implements) → /test → /check-and-commit
```

`/fix` runs this pipeline end to end.

**Autonomous loop** (single scoped item, doer→gate→judge, no mid-loop human input, gated PR): `/conductor`.

## Skills

| Skill | Purpose | Produces |
| --- | --- | --- |
| `research` | Competitor/industry survey for a feature | `.ai/research/{slug}.md` |
| `spec-writing` | Design + spec with Open Questions hard stop | `.ai/specs/{date}-{slug}.md` |
| `grill` | Interview stress-test of a plan/spec/design, one question at a time | resolutions in the spec/plan, or `.ai/runs/{date}-grill-{slug}.md` |
| `plan` | Implementation plan from a finalized spec | `.ai/plans/{date}-{slug}.md` |
| `execute` | Run an approved plan task by task | commits on the branch |
| `root-cause` | Read-only bug analysis → brief | root-cause brief (chat) |
| `fix` | End-to-end bug-fix pipeline; diagnoses via /root-cause, implements the minimal fix + red→green regression test, verifies, commits on explicit ask | ready-to-commit change (+ run record) |
| `check-and-commit` | Gate suite, then commit specific files | conventional commit |
| `self-review` | Review your own branch before/at PR time | Must fix / Risks / Suggestions |
| `conductor` | Autonomous doer→gate→judge loop to a gated PR (no mid-loop human input) | PR + ledger |
| `test` | Drive changed flows in the browser; name the flows that need a browser test | pass/fail; `tests/e2e` tests |
| `auth` | Authenticate agent-browser against local dev | authed session (building block) |
| `create-agents-md` | Generate/refresh a grounded AGENTS.md | `AGENTS.md` |
| `inngest` | Inngest v3 platform reference (steps, events, flow control, errors) as Carbon runs it | knowledge (no artifact) |
| `rust` | Rust reference for the cargo workspace (tokio+FFI discipline, state choices, perf) | knowledge (no artifact) |
| `carbon-docs` | Author reader-facing docs in the docs app | `docs/content/**` |
| `translate` | Fill missing i18n .po translations via cheap Haiku subagents | `packages/locale/locales/*/*.po` |
| `test-driven-development` | The red→green loop with vitest: agree the seams, prove first, commit a test only when it earns it (`.claude/rules/testing.md`). Parts adapted from mattpocock/skills `tdd` (MIT) | tests-first code |
| `resolving-merge-conflicts` | External (mattpocock/skills, MIT, `3216582`; since removed upstream): THE default for any in-progress merge or rebase conflict — find each side's intent, resolve every hunk, run the checks, finish | a finished merge/rebase |
| `writing-skills` | House guide for authoring skills | skills |
| `context-audit` | Measure what the guides and rules cost, sweep for stale text no check reads, fix what is safe | report + PR |
| `explain` | HTML explainer (STE-80 prose + one diagram) for a spec, plan or research file | `{source}.html` beside the `.md` |
| `pr` | External (show-me by Dex Horthy, see `CREDITS.md`): THE format for every PR body — Summary, Evidence, Merge Danger | PR description |
| `carbon-design` | Carbon's design language: principles, page archetypes, components, states, copy, anti-patterns + mandatory design review for any ERP/MES UI | design brief + reviewed UI |
| `rust-best-practices` | External, linked by pnpm from `apollographql/skills` (MIT): idiomatic Rust. Carbon's own Rust rules are in `rust` | — |
| `postgres` | External, linked by pnpm from `planetscale/database-skills` (MIT): Postgres queries, schema, indexes, connections | — |
