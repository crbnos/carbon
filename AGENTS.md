# Carbon — Agent Guidelines

Carbon is a manufacturing ERP/MES/QMS. Apps: `erp`, `mes`, `academy`, `starter`, `assembler` (Rust CAD geometry).

## How this repo keeps its knowledge

- Truth is what executes: schema, types, code, tests and checks.
- A guide or rule holds only what code and tests cannot say, and points at the code for the rest.
- How a feature behaves is in its test titles. List them with `vitest list` before you change it.
- A guide's "Rules no test proves yet" are stated by the code only: add the test before you rely on one, then delete its line.
- If a guide and the code disagree, the code is right: fix the guide.
- Claude Code 2.1.277+ reads each `AGENTS.md` itself. Never add a `CLAUDE.md` or `CLAUDE.local.md`: one turns that off below it.

## Always

- Before research or coding, read the guides of every Task Router area you touch.
- Use the closest package or module `AGENTS.md` for local architecture, imports and validation commands.
- Follow `.claude/rules/`; each rule loads by its `paths:` frontmatter. Read the feature guides the closest `AGENTS.md` lists.
- Answer `write-time-checklist` and its `-server` and `-ui` parts before writing each file and again over the diff before committing.
- When a change renames or removes what a guide, rule or product doc names, update it in the same PR (`keep-sources-in-sync`).
- Preserve behavior unless the user or a spec asks for a change.
- Keep changes minimal, focused, and wired through real call sites. Fix the root cause; no temporary fixes.
- Use existing components: search `packages/react/src/` and `apps/erp/app/components/` before writing UI.
- A new record type copies, file for file, the routes and UI of its closest sibling (sales order ↔ purchase order). Name it in spec and plan; ask before deviating.
- Enter plan mode for a non-trivial task (3+ steps or an architectural decision). If something goes wrong, stop and re-plan.
- Commit a plan (`.ai/plans/`), run log (`.ai/runs/*.md`) or review on its branch, and delete it before the PR is ready: CI fails a ready PR that adds one. The repo is public: write nothing private in one.
- Send independent searches and reads in one message. Go in sequence only when a call needs another's result; never guess a parameter.
- Use subagents to keep the main context clean: one task each.
- Prove a change with the check that covers it, before you call it done:
  - A new or changed operation: `pnpm run generate:mcp` (about 12 seconds, any agent). It fails when a tool's contract is wrong.
  - A schema or migration change: `pnpm run generate:types`, then the `@carbon/database` typecheck.
  - ERP code: the `erp` typecheck.
- Only the main agent runs the `erp` typecheck, once, after subagents finish. Locally it runs tsrs, a Rust port of TypeScript 7, on one checker: about 3 GB and 15 seconds (`CARBON_TSC_CHECKERS` sets more). CI runs `tsc`. A subagent never runs it, nor raw `tsc` or `tsrs` in `apps/erp`.
- `packages/dev/bin/heavy-lock` runs the `erp` typecheck, `generate:mcp` and `check:manifest` one at a time across worktrees; never wrap one in it yourself.
- Write each new file's SPDX header with `pnpm --filter @carbon/checks license-headers`; rerun it after a move across `packages/ee/` or `.ee.`.
- Resolve conflicts with the `resolving-merge-conflicts` skill; then scoped typecheck, tests, oxlint, `@carbon/checks clobbers` for migrations.
- Write every PR body with the `pr` skill, loaded before `gh pr create` or `gh pr edit --body`.
- Before you open a PR that changes app or package code, run the e2e tests: `pnpm --filter @carbon/tests e2e`, which brings its own stack (about 3 minutes), or pass the paths the change reaches (`sales/`). Put the result in the PR's Evidence. CI runs them only when someone comments `/e2e` on the PR.
- Never claim work is done before running the verification and reading its output.
- After a correction, make the mistake impossible: a check in `@carbon/checks`, a test, or a comment saying why.
- Knowledge no check can see goes beside the code: the `AGENTS.md` or a feature guide. A convention for all code is a rule.
- With the user's permission, verify fixes in the browser with the `auth` and `test` skills.

## Ask First

- Ask before reducing scope, changing architecture, changing public contracts, or adding production dependencies.
- Ask before changing database schema in production-critical tables.
- Ask before modifying authentication, RBAC, or multi-tenancy logic.
- Ask before touching multiple modules in a way not covered by an existing spec.

## Never

- Never use `npm`; always `pnpm`.
- Never use JavaScript `Date` to parse, format or do arithmetic: use `@internationalized/date` and `@carbon/utils/date`.
- Never expose cross-tenant data or skip `companyId` scoping (`no-unscoped-kysely-write`).
- Never query inside a loop (N+1): collect the ids into one `.in()` call, an embed, or a view.
- Never chain Supabase-client writes as a transaction: use a Kysely one (`ctx.transaction`), or an RPC PostgREST must also call.
- Never construct a DB client in a `{module}.service.ts`; take `db` (`ctx.asSystem.pg`) as an argument (`no-db-client-in-service`).
- Never hand-edit generated DB types (`@carbon/database`).
- Never name a field, column, enum or form label "Kind" (or `*Kind`); name what the choice decides (`revenueType`).
- Never scatter module files: one `.server.ts`, `.service.ts`, `.models.ts` per module, no barrel (`module-shape`, `service-fn-file`).
- Never rebuild the database to test changes; wait for the user.
- Never commit credentials, tokens, or private keys.

## Validation Commands

```bash
pnpm exec turbo run typecheck --filter=<pkg>   # scoped: whole-repo runs out of memory
pnpm run lint          # oxlint
pnpm run format        # oxfmt and import order
pnpm run test          # unit tests
pnpm run build         # full build
pnpm db:migrate:new <name>   # new migration
pnpm db:migrate              # apply pending migrations
pnpm run generate:types      # after migrations, before typecheck
pnpm db:check:datasets       # do the demo datasets still apply
pnpm db:check:backups        # would customer backups still restore
```

- The pre-commit hook (`scripts/git-hooks/pre-commit`) runs CI's conformance gate: a new violation blocks the commit. Fix the code, never the baseline. `CARBON_SKIP_CONFORMANCE_CHECK=1` skips it.
- Both `db:check:*` commands read the live local schema and run from that hook: run `pnpm db:migrate` first.
- Turborepo caches by a package's files, workspace dependencies and lockfile, less guides and READMEs (and tests, for a build); other paths a task reads go in its `turbo.json`.

## Task Router

- A rule (`.claude/rules/<name>.md`) is a convention for code anywhere. It loads by its `paths:` frontmatter.
- A guide (`AGENTS.md` beside the code) maps one module, package or feature folder: `apps/erp/app/modules/<module>/AGENTS.md`, `packages/<name>/AGENTS.md`, `packages/ee/src/<feature>/AGENTS.md`.
- A feature guide (`docs/<feature>.md` beside the code) holds one feature. The nearest `AGENTS.md` lists it; read it on demand.
- A pointer rule (`.claude/rules/feature-guides/<feature>.md`) loads for a feature's files elsewhere and names its guide.
- Knowledge about one feature never goes in a rule. Specs: `.ai/specs/`. New module: `.ai/docs/module-conventions.md`. Also `ci/checks/AGENTS.md`, `docs/content/AGENTS.md`, `tests/e2e/README.md`.

Rules, by area:

- Code and docs: coding-conventions, write-time-checklist, write-time-checklist-server, write-time-checklist-ui, testing, keep-sources-in-sync, writing-ste, commercial-licensing
- Database: conventions-database, database-patterns, database-migration-patterns, workflow-database-migration, authz-manifest, user-employee-job-relationships
- Server: conventions-services, module-files, concurrency, lifecycle, authentication-system, environment-configuration, audit-log-system, event-system, workflow-event-system, workflow-edge-function, numeric-precision, date-handling
- UI: conventions-ui, conventions-routes, conventions-forms, flash-system, i18n-lingui-system, table-infinite-scroll, table-csv-export, clientAction-patterns, realtime-system, service-workers
- Platform: mcp-tools-reference, agent-knowledge-base, changelog-authoring, pdf-generation-patterns, email-design, csv-import-system, sst-deployment-infrastructure

Skills: `.claude/skills/<name>/SKILL.md`, index `.claude/skills/README.md`.

- `research`: competitor research
- `spec-writing`: a new spec
- `grill`: stress-test a design
- `plan`: a plan from a spec
- `execute`: run an approved plan
- `conductor`: feature build loop
- `root-cause`: bug analysis before any fix
- `fix`: a bug from diagnosis to commit
- `test-driven-development`: test-first work
- `check-and-commit`: pre-commit gate
- `self-review`: your branch before a PR

## Architecture Quick Reference

- pnpm + Turborepo: 30 packages in `packages/`, `@carbon/checks` in `ci/checks`, `@carbon/content` in `docs/content`.
- React Router v7 (not Remix), flat routes. Supabase Postgres with RLS, typed via `@carbon/database` + Kysely. Inngest jobs.
- Every table has `companyId` and a composite PK `("id", "companyId")`. IDs default to `id('prefix')`.
- Imports: `~/*` is app code; the MES uses `#/*`, and `tests/` imports it as `@mes/*`. `@carbon/*`: packages.
- `@carbon/utils` has no index: import `@carbon/utils/<module>`. It depends on `@carbon/database`, never the reverse.
- Licensing: `packages/ee/` and `.ee.` files are commercial (`packages/ee/LICENSE`), the rest AGPL-3.0-only (`spdx-license-header`).
- Routes call operations through `authorize(request)` (`@carbon/auth/auth.server`). MES services: `apps/mes/app/services/`.

## ERP Module Layout

```
apps/erp/app/modules/{module}/
├── {module}.server.ts    # defineServiceFn operations
├── {module}.service.ts   # building blocks (server-only)
├── {module}.models.ts    # zod validators
└── ui/                   # components
```
