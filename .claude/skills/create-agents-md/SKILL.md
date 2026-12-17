---
name: create-agents-md
description: Use to create or refresh an AGENTS.md for a Carbon package or ERP module, or when one is flagged stale. Every claim is traced to real source code.
---

<!-- Workflow pattern inspired by Open Mercato (MIT License)
     https://github.com/open-mercato/open-mercato
     Copyright (c) 2025-2026 Open Mercato contributors -->

# create-agents-md — generate or refresh an AGENTS.md

Produce a prescriptive AGENTS.md grounded in source. Every claim MUST trace to a real function name, table name, import path, or file — grep and verify; never describe what "might" exist.

**Announce at start:** "Using the create-agents-md skill — generating/refreshing the AGENTS.md for {target}."

## Step 1: Identify the target

- **Package**: `packages/{name}/` → budget 8,000 characters (`guide-size-budget`)
- **Module**: `apps/erp/app/modules/{name}/` → budget 8,000 characters (`guide-size-budget`)

## Step 2: Read the actual source

```bash
# Module:
ls apps/erp/app/modules/{name}/
grep -n "^export" apps/erp/app/modules/{name}/{name}.server.ts apps/erp/app/modules/{name}/{name}.service.ts
grep -n "export const.*=.*z\." apps/erp/app/modules/{name}/{name}.models.ts
grep -rn "\.from(" apps/erp/app/modules/{name}/{name}.server.ts apps/erp/app/modules/{name}/{name}.service.ts | sed 's/.*\.from("\([^"]*\)").*/\1/' | sort -u
grep -rn "\.rpc(" apps/erp/app/modules/{name}/ | sed 's/.*\.rpc("\([^"]*\)".*/\1/' | sort -u
grep -rn "authorize(" apps/erp/app/routes/x+/{name}* | head -10

# Package:
ls packages/{name}/src/
cat packages/{name}/src/index.ts
cat packages/{name}/package.json | jq '.exports'
```

## Step 3: If refreshing, read the existing file

- **Preserve** human-added notes, warnings, and domain explanations.
- **Update** stale function/table/import names (verify each with grep).
- **Add** new exports/tables/patterns; **remove** references to deleted code.

## Step 4: Read the relevant rules

Find the `.claude/rules/` files that govern this area (via the root `AGENTS.md` Task Router) so the guide does not repeat them. A rule loads by its `paths:` frontmatter; name one only under Design records, and only if it exists.

A feature that needs more than a few lines gets its own file, `docs/<feature>.md` beside the code, named in this `AGENTS.md` under `## Feature guides`. It never goes in `.claude/rules/`: a rule is a convention for code anywhere.

## Step 5: Write it

Write for few tokens: the guide is read by a model on every load. No bold. One line per paragraph (`oxfmt` does this). Do not repeat what the root `AGENTS.md` already says about guides, tests and unproven rules.

### Module template

````markdown
# {Module Name} Module

{One line: what this module holds in the ERP domain.}

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/{name}
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/{name}
```

- {Where else its tests live: browser flows in `tests/e2e/{name}/`, SQL tests. One line each.}

## Rules no test proves yet

- {A rule the code holds that no test proves} (`{function}`). {Delete the line when a test proves it.}

## Where to start reading

- {A task}: `{operation}` (`{name}.server.ts`), which calls `{buildingBlock}` (`{name}.service.ts`).

## Domain terms

- {Term} — {plain-English definition; the table name when the screens say something else; status lifecycles}.

## Never

- {Action} — {what breaks}. Use `{the function that does it right}`.

## How it connects

- {module} — {integration point}.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- {Topic}: `{spec or docs/ path}`

## Feature guides {OPTIONAL — only when `docs/<feature>.md` files exist}

- `apps/erp/app/modules/{name}/docs/{feature}.md`: {Title}
````

### Package template

````markdown
# @carbon/{name}

{One line.}

## The rules are the test titles

```bash
cd packages/{name} && pnpm exec vitest list
```

## Rules no test proves yet

- {Rule} (`{file or function}`).

## Where to start reading

`src/` paths are in this package.

- {A task}: `{export}` (`src/{file}.ts`).

## Domain terms

- {Term} — {definition}.

## Never

- {Action} — {what breaks}.

## How it connects

- {package or app} — {integration point; consuming apps}.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/{name}
```

## Design records

- {Topic}: `{path}`
````

## Done when — verify each line

- [ ] Every function name exists: `grep -n "export.*{name}" {file}` hits
- [ ] Every table name exists: grep in the `.server.ts` or `.service.ts` file hits
- [ ] Every import path is real (check the file, or the package.json `exports` field)
- [ ] Every referenced `.claude/rules/` file exists
- [ ] Tone is prescriptive ("MUST use X"), not descriptive ("X is used")
- [ ] Size within budget; no `{placeholder}` / TBD left
- [ ] Domain terms present; Never section present
- [ ] Refresh: human-added notes preserved

## Anti-patterns

- Listing functions you didn't grep for (renamed/deleted ones will lie)
- Abstract architecture prose ("uses a service layer" says nothing)
- Copying a sibling AGENTS.md and renaming — every module has different tables, functions, and concepts
- Vague bullets: "Services handle data access" ❌ vs "MUST use `insertManualInventoryAdjustment` for quantity changes — it creates ledger entries and updates tracked entities" ✅
