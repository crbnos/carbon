---
paths:
  - "**/AGENTS.md"
  - ".claude/rules/**"
  - ".claude/skills/**"
  - "apps/**/docs/*.md"
  - "packages/**/docs/*.md"
  - "docs/**"
  - "BACKWARD_COMPATIBILITY.md"
---

# Keep docs, rules, and AGENTS.md fresh with their source of truth

Applies whenever you change code or schema that a rule, an `AGENTS.md` or a product doc describes.

The sources of truth, highest first: the code and database schema; the product docs in `docs/`; the rules in `.claude/rules/`; the `AGENTS.md` guides and the feature guides (`docs/<feature>.md`) beside the code. A lower tier describes a higher one, never the reverse. When a doc disagrees with the code, the code wins: fix the doc.

## Do

- When you change a subsystem's tables, functions, flows or file layout, update the rule whose `paths:` covers it.
- A rule is a convention for code anywhere. What one feature does goes in a feature guide, `docs/<feature>.md` beside its code, named in the nearest `AGENTS.md` (`feature-doc-linked`). A folder with one feature takes an `AGENTS.md` instead.
- Document committed code only, never staged or uncommitted work. Mark a fact you cannot verify against the code `<!-- UNVERIFIED: ... -->`.
- When you add, rename or remove a service function, table, export or import path that an `AGENTS.md` names, update that `AGENTS.md` in the same pull request.
- When you change a package's public API (exports, key patterns, validation commands), update `packages/{name}/AGENTS.md`.
- When you change a module's data model, business rules or service functions, update `apps/erp/app/modules/{name}/AGENTS.md`.
- When you add a module or package, create its `AGENTS.md` from an existing sibling.
- Update the root `AGENTS.md` Task Router only when a subsystem, guide or top-level rule is added or removed. It points at guides, not code.
- When the component library adds, removes or renames a component or variant, update `.claude/skills/carbon-design/references/components.md`.
- When the module layout conventions change, update `.claude/rules/module-files.md`.
- For a user-facing change (a feature, workflow, field or behavior a customer sees), update its page under `docs/content/`. Use the `carbon-docs` skill and ground every claim in source, not in a rule.
- Fix a stale reference (a file, function, table or command that no longer exists) the moment you see it.
- Prefer deleting a wrong line to leaving it. A confidently wrong doc is worse than a missing one.
- When you review a pull request that touches a package or module folder, check whether its `AGENTS.md` needs an update.
- When a build (the conductor skill) finds an `AGENTS.md` inaccurate, fix it in the same pull request.

## Never

- Never name a file under `.ai/` in code, a guide or a rule: the folder is git-ignored, so nobody else has it. Applied migrations and a few handlers in `packages/database/src/event-system/handlers/` still do, because a handler's text changes only with a migration. Remove a handler's mention in the next migration that changes it.
- Never keep a pitfall as a note. It becomes a check, a test, or a comment beside the code.
- Never hand-edit the `*.generated.ts` files under `docs/lib/`. `docs/scripts/generate-api-docs.mjs` writes them from the OpenAPI schema and the MCP tool metadata (`pnpm --filter docs generate:api`; `dev` and `build` run it).
- Never copy a stale reference into a new doc.

## Enforced by a check

- A path, code name or `cd <folder> && vitest` command a guide or rule names exists: `guide-path-exists`, `guide-symbol-exists`, `guide-command-exists`.
- A rule's `paths:` globs match files, and the root Task Router lists every top-level rule: `rule-glob-matches`, `rule-in-task-router`, `rule-covers-one-feature`.
- A feature doc is named in its nearest `AGENTS.md`, no `CLAUDE.md` exists, and guides stay in their size budgets: `feature-doc-linked`, `no-claude-md`, `guide-size-budget`, `file-load-budget`.
- No check reads whether a sentence is still true.

## See also

- `.claude/skills/create-agents-md/SKILL.md` (writing an `AGENTS.md`)
- `.claude/skills/carbon-docs/SKILL.md` (product docs)
