---
name: context-audit
description: 'Use to "audit the agent context", "check the guides", or on a schedule (monthly, or after a large rename or module move): measures what the guides and rules cost, finds stale text no check reads, and opens a PR with the fixes. Not for writing one guide (use /create-agents-md) or one skill (use /writing-skills).'
---

# context-audit — keep the agent guides small, true and cheap

Input: the repository on `main`. Output: a report of what the guides cost and what is stale, and one PR that fixes what is safe to fix. The guides are `AGENTS.md` files, `.claude/rules/`, feature guides (`docs/<feature>.md` beside code), skills and `BACKWARD_COMPATIBILITY.md`.

**Announce at start:** "Using the context-audit skill — measuring the agent guides and sweeping for stale text."

## Hard rules

- Never edit `ci/checks/src/conformance/baseline.json`, and never raise `FILE_LOAD_LIMIT`, `GUIDE_LIMITS` or `FEATURE_DOCS_PER_GUIDE_LIMIT` to make a check pass. STOP and ask the user.
- Never add a `CLAUDE.md`. One above a folder turns off every `AGENTS.md` below it.
- Never write a claim about code you did not open in this run. A subagent's claim counts only after you read the lines it quotes.
- Never run a command into a guide that you did not run first.
- Fix lines. Do not rewrite a guide that is still true.
- The repository is public. A PR body never lists what a security check does not cover.

## Step 1: Start clean

```bash
git fetch origin main && git checkout -b docs/context-audit-$(date -u +%Y-%m-%d) origin/main
```

`git status --short` must print nothing. If it prints a file, STOP and ask.

## Step 2: Run the checks

```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
```

Expected: a line `Tests  5 passed (5)`. A failing line names its check, the file and the fix. Fix the guide text. The guide checks are listed in `ci/checks/AGENTS.md`.

## Step 3: Measure

```bash
pnpm --filter @carbon/checks guide-report
```

Copy the whole output into your report as "Before". Then go down this table from the top and do every row that matches:

| The report shows | Do |
| --- | --- |
| "heaviest" is within 3 KB of the limit | Read "What loads for the heaviest file". Narrow the largest rule in that list that is not about that file (Step 4). A test file, for example, does not need a rule about translations |
| A file is "within 10% of its size limit" | Move its detail down one level: a test title, a doc comment on the function, then a feature guide. Do not split a rule to dodge the limit |
| A rule in "Costliest" loads for more than 2,000 files, and its `paths:` is not all of `apps/**` and `packages/**` | Ask of it: is every one of those files about this rule? If not, narrow it (Step 4) |
| A rule in "Costliest" has `paths:` of all of `apps/**` and `packages/**` | It is meant for all code. Never narrow it. Shorten it: move a section that is about one kind of file to the rule that loads for those files |
| "the typical file loads" is more than 50 KB | Take the three costliest rules that are not `AGENTS.md` and do the row above for each |
| None of these | Go to Step 5 |

A rule's cost is its size times the files it loads for. Cut the costliest first, not the largest. An `AGENTS.md` loads for every file under its folder: shorten it, never move it.

## Step 4: Narrow a rule

A rule loads for a file when a glob in its `paths:` frontmatter matches. To narrow one:

1. Count before: `git ls-files '<glob>' | wc -l`.
2. Replace the glob with the files the rule is about. Examples that held: a rule about policies does not load for migrations, where a check forbids policies; a rule about module files loads for `modules/*/*.ts`, not for `ui/`.
3. Count after with the same command. It must be above 0: a glob that matches nothing never loads, and `rule-glob-matches` fails.
4. If the rule has one section for another set of files, move that section to the rule that already loads for them.

STOP and ask before you narrow a rule whose every section applies to the files you would drop.

## Step 5: Sweep what no check reads

The name and path checks do not read skills (they name libraries and removed code on purpose) or the public docs. Run all three. A command that prints nothing found nothing: go to the next.

**A skill named with a slash that does not exist:**

```bash
git ls-files -z '.claude/skills/*.md' '.claude/rules/*.md' '*AGENTS.md' | xargs -0 grep -ohE '`/[a-z][a-z-]+[a-z]`' | tr -d '`' | sort -u | while read -r ref; do [ -d ".claude/skills/${ref#/}" ] || echo "$ref"; done
```

**A call on one of Carbon's own objects, in a skill, that no source file makes:**

```bash
git ls-files -z '.claude/skills/*.md' | xargs -0 grep -ohE '\b(permissions|ctx|api|service|datetime|flags|path\.to)\.[A-Za-z.]+\(' | sort -u | while read -r call; do git grep -q -F -e "$call" -- apps packages ci tests scripts crates || echo "$call"; done
```

**Markdown no check reads, largest first:**

```bash
git ls-files '*.md' '*.mdc' | grep -v -E '(^|/)AGENTS\.md$|^\.claude/(rules|skills)/|^(apps|packages|contrib|crates)/(.+/)?docs/[^/]+\.md$|^(apps|packages|tests|ci)/(.+/)?README\.md$|^\.ai/|^docs/content/|^BACKWARD_COMPATIBILITY\.md$' | while read -r f; do printf '%s %s\n' "$(wc -c < "$f")" "$f"; done | sort -rn | head -15
```

For each line printed, open where it is used and decide:

| It is | Do |
| --- | --- |
| A URL path (`/api`, `/docs`, `/login`), or a made-up name in an example (`path.to.widgetDetails(`) | Nothing |
| A file under `apps/erp/app/modules/agent/kb/`, the root `README.md` or `.github/` | Nothing: product knowledge and contributor pages, not agent guides |
| A skill, function or method of this repo that is gone | Find its replacement with `git log -S'<name>' --oneline -3`, read the new code, fix the line |
| A Markdown file over 12 KB that teaches how the code works | Check three of its claims against the code. If one is false: move what is still true into the nearest feature guide and delete the file |
| Rule files for another editor (`.cursor/`, `.codex/`) | Delete them if they describe a tool the repo no longer uses |

For the public docs, check the one chapter that describes the code. List its `file:line` references, and open the first five:

```bash
grep -oE '`(apps|packages)/[^`: ]+:[0-9]+`' docs/content/docs/building/architecture.mdx | tr -d '`' | sort -u
```

A reference that no longer shows what the text says means the chapter needs the `carbon-docs` skill; report it, do not patch it here.

## Step 6: Verify and measure again

```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts && pnpm exec oxfmt --check && pnpm --filter @carbon/checks guide-report
```

Expected: `Tests  5 passed`, `All matched files use the correct format`, then the report. Copy the report as "After".

## Step 7: Report, then PR

Commit through `/check-and-commit`. Write the PR body with the `pr` skill; the "Before" and "After" reports are its Evidence. Push only when the user says so.

## Output

```markdown
## Context audit {YYYY-MM-DD}

**Checks:** {pass, or the failing check and the fix}

**Load:** typical file {before} → {after}; heaviest {before} → {after}, limit {limit}

**Narrowed:** {rule}: {files before} → {files after}, because {reason}

**Stale text fixed:** {file}: {what it said} → {what the code does, path:line}

**Left for a person:** {what needs a decision, and the question}

**Not checked:** {what this run did not open}
```

## Done when

- [ ] `pnpm --filter @carbon/checks exec vitest run src/run.test.ts` prints `Tests  5 passed`
- [ ] The report has a "Before" and an "After" from `guide-report`
- [ ] Every "stale text fixed" line names a `path:line` you opened
- [ ] "Not checked" is filled in, even if with "nothing"

## Failure → action

| Symptom | Action |
| --- | --- |
| `file-load-budget` fails after your change | You widened a glob or added a rule. Narrow it; do not raise the limit |
| `guide-symbol-exists` fails on a name you wrote | The name is not in the code. Open the code and use the real one |
| `guide-command-exists` fails | The folder or test path moved. Run the command yourself, then write the one that works |
| A fix needs a new check, a code change or a design decision | Put it under "Left for a person". Do not start it here |
| Two attempts at the same failure | STOP and report |

## When the user asks whether the guides help

Bytes are a stand-in. To measure outcomes, read `references/outcome-test.md` and follow it. It costs real money and needs the user's yes for the number of sessions.
