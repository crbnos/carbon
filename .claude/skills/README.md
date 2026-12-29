# Carbon skills — index

Source of truth for agent skills (tracked in git). Claude Code reads them here, and `.agents/skills` is a tracked link to this folder for Codex. A skill another project maintains is not copied in: its package is a devDependency of `.claude/package.json`, pinned to a commit, and `pnpm install` links the skills approved by name in `pnpm-workspace.yaml` (`permissions`) into this folder. Authoring rules: `writing-skills/SKILL.md`.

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

`/fix` runs this pipeline end-to-end: it orchestrates the diagnosis and verification phases **and** implements the fix itself (the minimal change plus a red→green regression test). At start it picks an **autonomy mode** (approval-before-each-phase vs fully autonomous — autonomous auto-resolves the conditional branches and records each choice) and a **phase set** (root-cause + fix are mandatory; runtime instrumentation is conditional on confidence, test is optional, commit runs only on explicit ask), and keeps a run record at `.ai/runs/{date}-{slug}.md`. The two 🛑 hard stops (architectural three-strikes in root-cause, BLOCKED in fix) always surface to the human.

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
| `inngest` | Inngest v4 platform reference (steps, events, flow control, errors) as Carbon runs it | knowledge (no artifact) |
| `rust` | Rust reference for the cargo workspace (tokio+FFI discipline, state choices, perf) | knowledge (no artifact) |
| `carbon-docs` | Author reader-facing docs in the docs app | `docs/content/**` |
| `changelog-entry` | Write a changelog entry and its thumbnail, then check the feed | `docs/content/changelog/*.mdx` + thumbnail |
| `translate` | Fill missing i18n .po translations via cheap Haiku subagents | `packages/locale/locales/*/*.po` |
| `test-driven-development` | The red→green loop with vitest: agree the seams, prove first, commit a test only when it earns it (`.claude/rules/testing.md`). Parts adapted from mattpocock/skills `tdd` (MIT) | tests-first code |
| `resolving-merge-conflicts` | External (mattpocock/skills, MIT, `3216582`; since removed upstream): THE default for any in-progress merge or rebase conflict — find each side's intent, resolve every hunk, run the checks, finish | a finished merge/rebase |
| `writing-skills` | House guide for authoring skills | skills |
| `context-audit` | Measure what the guides and rules cost, sweep for stale text no check reads, fix what is safe | report + PR |
| `explain` | HTML explainer (STE-80 prose + one diagram) for a spec, plan or research file | `{source}.html` beside the `.md` |
| `pr` | External (show-me by Dex Horthy, see `CREDITS.md`): THE format for every PR body — Summary, Evidence, Merge Danger | PR description |
| `carbon-design` | Carbon's design language: principles, page archetypes, components, states, copy, anti-patterns + mandatory design review for any ERP/MES UI | design brief + reviewed UI |
| `agent-browser` | External, copied in and since changed here: browser CLI reference | — |
| `rust-best-practices` | External, linked by pnpm from `apollographql/skills` (MIT): idiomatic Rust. Carbon's own Rust rules are in `rust` | — |
| `postgres` | External, linked by pnpm from `planetscale/database-skills` (MIT): Postgres queries, schema, indexes, connections | — |

## Conventions every skill follows

- Workflow skills announce themselves at start ("Using the {name} skill — …") so the human always knows which playbook is running.
- Typecheck is always scoped: `pnpm exec turbo run typecheck --filter=<pkg>`. Whole-repo typecheck OOMs — no skill may prescribe it.
- `pnpm run generate:types` after any migration, before typechecking.
- `.ai/` is git-ignored: what a skill writes there stays on this machine. Copy what a reviewer needs into the PR body before the PR is ready.
- Every research note, spec, plan and run log a skill writes under `.ai/`, and its hand-off message, is written in STE-80 from the first draft and passes the STE-80 review pass. The human never checks the style. The skill rewrites subagent results in STE-80 before they go into a file, and repeats the review pass after every merge (`.claude/rules/writing-ste.md` → Enforcement).
- Commits only through `/check-and-commit` (explicit file staging, conventional messages); push only when the branch tracks a remote or the user asked.
- Ephemeral output (screenshots, debug logs) goes to `.ai/scratch/`, never into tracked trees.
- A skill linked by pnpm (a symlink into `node_modules`) is never edited here: change its commit in `.claude/package.json` and its approval in `pnpm-workspace.yaml`, then read the new text before you approve it. It is absent until `pnpm install` has run.

## Attribution

The `root-cause`, `fix`, `check-and-commit`, `create-agents-md` and `spec-writing` skills, and the Task Router pattern of the root `AGENTS.md`, are adapted from [Open Mercato](https://github.com/open-mercato/open-mercato).

Copyright (c) 2025-2026 Open Mercato contributors. MIT License:

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### mattpocock/skills

The `resolving-merge-conflicts` skill under `.claude/skills/` is taken, and parts of `test-driven-development` are adapted (from its `tdd` skill), from [mattpocock/skills](https://github.com/mattpocock/skills) (commits `d81f3a1` and `3216582`).

**License:** MIT License (text above) **Copyright:** (c) 2026 Matt Pocock
