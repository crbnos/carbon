# @carbon/harness

The loop an agent build runs in: it reads a binding, plans tasks, runs a doer, gates and a judge for each, keeps a ledger and opens a pull request.

## The rules are the test titles

```bash
cd packages/harness && pnpm exec vitest list
```

No test in `tests/integration/` covers this package.

## Rules no test proves yet

- The floor gates are lint, conformance and clobbers (`FLOOR_GATES`, `runGates`).
- A run works in a worktree made from `origin/main` (`createWorktree`).
- `sq` quotes every value that goes into a shell command.

## Where to start reading

- The whole run, task by task: `runLoop` in `src/runner/loop.ts`.
- Splitting a binding into tasks, and resuming a run: `buildPlan`, `resolvePlan` (`packages/harness/src/runner/plan.ts`).
- Reading a binding: `parseBinding` (`packages/harness/src/binding.ts`).
- The pull request: `openPr` (`packages/harness/src/runner/pr.ts`).
- Where a run's files are: `src/layout.ts` (`RUNS_DIR`).
- The words sent to each session: `src/runner/prompts.ts`.

## Domain terms

- Binding — the task given to a run: frontmatter (id, risk, title, acceptance criteria, optional issue) and a body kept as notes for every prompt.
- Doer, judge — the session that writes the change, and the session that reads one task's diff against its criteria.
- Gate — a command that must pass. Floor gates are cheap and run on every attempt. The behavior gate checks the running app.
- Checkpoint — a doer pass is committed and pushed before its gates run. A failure is fixed on top of it, never discarded.
- Slice — a doer that cannot finish stops at a coherent part and reports what remains. A green slice skips the judge and is not a failed attempt.
- Unverified — the behavior gate could not prove the change either way. That is absence of proof: the work is kept and ships as a draft. Only a failed verdict is disproof.
- Missing verdict — a doer or judge that returns nothing readable is not a rejection. The task goes on with a new session or is kept flagged.
- Terminal state — shipped, blocked, plateau or error (`TerminalState`). Blocked and plateau still open a draft pull request for the kept commits.
- Ledger — one JSON line per iteration, with its decision: keep, checkpoint or revert.
- Resume — a later run of the same binding reads the `outcome.json` the last run left in the same worktree and skips the tasks that ended. A run's files are git-ignored, so a new worktree plans again from the commits on the branch.

## Never

- Merge a pull request from harness code. A person merges.
- Run the loop on `main`.
- Skip a gate because the doer calls the change trivial.
- Throw away kept or checkpointed work.
- Add a floor gate, change the terminal states or edit the prompts without asking.

## How it connects

- ci/checks — two floor gates run `@carbon/checks`.
- packages/dev — `createWorktree` calls `crbn new`; the behavior gate needs a running stack.
- The conductor skill drives this package: `.claude/skills/conductor/SKILL.md`.
- No app or package imports it, and it imports no workspace package. It is run through its scripts in `src/scripts/`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/harness
```

## Design records

- `packages/harness/README.md` — the scripts and how to run them.

## Feature guides

- `packages/harness/docs/outer-loop.md`: how the outer loop picks issues, starts a run, reads its outcome and recovers from a crash.
