# @carbon/harness

The loop an agent build runs in: it reads a binding, plans tasks, runs a doer,
gates and a judge for each, keeps a ledger and opens a pull request.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/harness && pnpm exec vitest list
```

No test in `e2e/database/` covers this package.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- The floor gates are lint, conformance and clobbers (`FLOOR_GATES`,
  `runGates`).
- A run works in a worktree made from `origin/main` (`createWorktree`).
- `sq` quotes every value that goes into a shell command.

## Where to start reading

- The whole run, task by task: `runLoop` in `src/runner/loop.ts`.
- Splitting a binding into tasks, and resuming a run: `buildPlan`,
  `resolvePlan`.
- Reading a binding: `parseBinding`.
- The pull request: `openPr`.
- Where a run's files are: `src/layout.ts` (`RUNS_DIR`).
- The words sent to each session: `src/runner/prompts.ts`.

## Domain terms

- **Binding** — the task given to a run: frontmatter (id, risk, title,
  acceptance criteria, optional issue) and a body kept as notes for every prompt.
- **Doer, judge** — the session that writes the change, and the session that
  reads one task's diff against its criteria.
- **Gate** — a command that must pass. Floor gates are cheap and run on every
  attempt. The behavior gate checks the running app.
- **Checkpoint** — a doer pass is committed and pushed before its gates run. A
  failure is fixed on top of it, never discarded.
- **Slice** — a doer that cannot finish stops at a coherent part and reports
  what remains. A green slice skips the judge and is not a failed attempt.
- **Unverified** — the behavior gate could not prove the change either way.
  That is absence of proof: the work is kept and ships as a draft. Only a
  failed verdict is disproof.
- **Missing verdict** — a doer or judge that returns nothing readable is not a
  rejection. The task goes on with a new session or is kept flagged.
- **Terminal state** — shipped, blocked, plateau or error (`TerminalState`).
  Blocked and plateau still open a draft pull request for the kept commits.
- **Ledger** — one JSON line per iteration, with its decision: keep,
  checkpoint or revert.
- **Resume** — a later run of the same binding reads the committed
  `outcome.json` and skips the tasks that ended.

## Never

- Merge a pull request from harness code. A person merges.
- Run the loop on `main`.
- Skip a gate because the doer calls the change trivial.
- Throw away kept or checkpointed work.
- Add a floor gate, change the terminal states or edit the prompts without
  asking.

## How it connects

- **ci/checks** — two floor gates run `@carbon/checks`.
- **packages/dev** — `createWorktree` calls `crbn new`; the behavior gate needs
  a running stack.
- **The conductor skill** drives this package:
  `.claude/skills/conductor/SKILL.md`.
- No app or package imports it, and it imports no workspace package. It is run
  through its scripts in `src/scripts/`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/harness
```

## Design records

- `.ai/docs/outer-loop.md`
- `packages/harness/README.md` — the scripts and how to run them.
