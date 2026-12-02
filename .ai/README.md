# .ai

Working files for agents. The code and the schema are the source of truth. These files describe them (see `.claude/rules/keep-sources-in-sync.md`).

| Path | Holds | Keep it when |
| --- | --- | --- |
| `ds-rules.md`, `docs/` | Design system rules, domain and system docs | The thing they describe exists |
| `specs/` | Live designs. `implemented/` holds shipped designs, `archived/` superseded ones (see `specs/AGENTS.md`) | Always |
| `research/` | Competitor and industry surveys | Always |
| `playbooks/` | Old notes on flows that no test covers whole. Add none | No test replaces it yet |
| `plans/` | Implementation plans. Working file: commit it on the branch, delete it before the PR is ready (CI checks) | The PR is a draft. An older plan: something names it |
| `runs/` | Run logs (`runs/*.md`). Working file: commit it on the branch, delete it before the PR is ready (CI checks). `runs/<id>/` holds harness run artifacts (`packages/harness/src/layout.ts`) | The PR is a draft. An older run log: something names it |
| `reviews/` | Point-in-time reviews. Working file: commit it on the branch, delete it before the PR is ready (CI checks) | The PR is a draft. An older review: something names it |
| `issues/` | Deferred issues | The issue is open |
| `scripts/` | Agent tooling | Something uses it |
| `scratch/` | Runtime output, gitignored | Never commit it |

## Removing a file

Git keeps the history, so a finished plan or an old run log does not need to stay in the tree. Before you remove one:

1. Search the repo for its full path and its bare filename. Do not remove a file that a rule, an `AGENTS.md`, source code, or a kept `.ai` file names.
2. Do not trust checkboxes alone. Many plans shipped with their boxes unticked. A plan is finished when every box is ticked or its spec is in `specs/implemented/`.
3. Before you remove a tracked plan with _Execution notes_, move what still matters into the rule or `AGENTS.md` that names the plan. A new plan's deviations go in the PR body, never in a committed plan.
