# .ai

Working files for agents. The code and the schema are the source of truth. These
files describe them (see `.claude/rules/keep-sources-in-sync.md`).

| Path | Holds | Keep it when |
|---|---|---|
| `lessons.md` | Old pitfall notes. Add none: a new pitfall becomes a check, a test or a comment beside the code | Until its lessons are moved or deleted |
| `ds-rules.md`, `docs/` | Design system rules, domain and system docs | The thing they describe exists |
| `specs/` | Live designs. `implemented/` holds shipped designs, `archived/` superseded ones (see `specs/AGENTS.md`) | Always |
| `research/` | Competitor and industry surveys | Always |
| `playbooks/` | Old notes on driving a page. Being emptied: add none | No test in `e2e/ui` replaces it yet |
| `plans/` | Implementation plans. Local and gitignored: commit none | A plan tracked before that rule: something names it |
| `runs/` | Run logs (`runs/*.md`), local and gitignored: commit none. `runs/<id>/` holds harness run artifacts (`packages/harness/src/layout.ts`) | A run log tracked before that rule: something names it |
| `reviews/` | Point-in-time reviews. Local and gitignored: commit none | A review tracked before that rule: something names it |
| `issues/` | Deferred issues | The issue is open |
| `scripts/` | Agent tooling | Something uses it |
| `scratch/` | Runtime output, gitignored | Never commit it |

## Removing a file

Git keeps the history, so a finished plan or an old run log does not need to stay
in the tree. Before you remove one:

1. Search the repo for its full path and its bare filename. Do not remove a file
   that a rule, an `AGENTS.md`, source code, or a kept `.ai` file names. For a
   playbook, a plan, spec, research file or run log that only says it was written
   does not count.
2. Do not trust checkboxes alone. Many plans shipped with their boxes unticked. A
   plan is finished when every box is ticked or its spec is in `specs/implemented/`.
3. Before you remove a tracked plan with *Execution notes*, move what still matters
   into the rule or `AGENTS.md` that names the plan. A new plan's deviations go in
   the PR body, never in a committed plan.
