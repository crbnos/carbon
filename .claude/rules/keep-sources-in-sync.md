---
paths:
  - "**/AGENTS.md"
  - ".claude/rules/**"
  - ".claude/skills/**"
  - "apps/**/docs/*.md"
  - "packages/**/docs/*.md"
  - "docs/**"
  - ".ai/**"
  - "BACKWARD_COMPATIBILITY.md"
---

# Keep docs, rules, and AGENTS.md fresh with their source of truth

## Do

- When you change a subsystem's tables, functions, flows or file layout, update the rule whose `paths:` covers it.
- Document committed code only, never staged or uncommitted work. Mark a fact you cannot verify against the code `<!-- UNVERIFIED: ... -->`.
- When you change a package's public API (exports, key patterns, validation commands), update `packages/{name}/AGENTS.md`.
- When you change a module's data model, business rules or service functions, update `apps/erp/app/modules/{name}/AGENTS.md`.
- When you add a module or package, create its `AGENTS.md` from an existing sibling.
- Update a spec in `.ai/specs/` when the implementation diverges from it. Move it to `.ai/specs/implemented/` when done.
- For a user-facing change (a feature, workflow, field or behavior a customer sees), update its page under `docs/content/`. Use the `carbon-docs` skill and ground every claim in source, not in a rule.
- Prefer deleting a wrong line to leaving it. A confidently wrong doc is worse than a missing one.
- When you review a pull request that touches a package or module folder, check whether its `AGENTS.md` needs an update.

## Never

- Never hand-edit the `*.generated.ts` files under `docs/lib/`. `docs/scripts/generate-api-docs.mjs` writes them from the OpenAPI schema and the MCP tool metadata (`pnpm --filter docs generate:api`; `dev` and `build` run it).

## Enforced by a check

`guide-path-exists`, `guide-symbol-exists` and `guide-command-exists` check that a path, symbol or command a guide names exists. Nothing checks that a doc's claims match the code.
