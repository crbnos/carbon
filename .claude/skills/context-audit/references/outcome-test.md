# Outcome test: do the guides change what an agent produces?

Read this only when the user asks for it. It runs paid headless sessions, so agree the number of sessions and the model first.

## Method

1. Two clean checkouts outside every repository folder (`git worktree add --detach <path> <commit>`), one per version to compare. A checkout inside another checkout inherits a `CLAUDE.md` or `AGENTS.md` from above, and the test measures the wrong thing. The folder must be one Claude Code trusts, or `claude -p` loads no project instructions.
2. Check that each checkout loads its instructions before you spend anything: ask a cheap model, with no tools, whether its project instructions have an "Ask First" section and which file it came from.
3. The same task prompts for both, written as a developer would ask, with no hint about conventions. Use tasks with a right answer you can check in the code: a new read operation, a new lookup table, a column on a table, questions about the repo, a bulk status change.
4. Run each with `claude -p --model <model> --output-format json`, with edits allowed and Bash limited to read-only commands. Save the JSON and `git diff HEAD` after each, then reset the checkout.
5. Grade the diffs on one tree that has dependencies: apply each with `git apply --3way`, then run the conformance gate, `pnpm run generate:mcp` and the scoped typecheck. Grade by a fixed list of yes-or-no questions written before you read any diff.
6. Report cost, turns, time and cache-write tokens from the JSON, the objective failures, and the rubric. One run per task cannot show a small difference: say so.

## What the 2026-12-02 run found

Ten sessions on Opus, five tasks, `main` before the guide rewrite against the branch after it.

- Quality was the same: identical diffs on one task, the same two build-breaking mistakes on both sides.
- Cost fell from $10.56 to $5.58, and context loaded fell by 56%.
- Both mistakes were ones only a tool catches (`generate:mcp`, the typecheck). No guide text prevented them: when a rule in a guide is ignored, write a check.
- Two new shell commands named in the root guide were never used. A tool the harness offers was used without being asked (18 times), but replaced searches one for one.
- Turns stayed between 115 and 136 across four setups. On these tasks the work sets the turn count, not the tools.
