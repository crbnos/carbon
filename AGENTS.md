# Carbon — Agent Guidelines

Carbon is a manufacturing ERP/MES/QMS. Apps: `erp`, `mes`, `academy`, `starter`, `assembler` (Rust CAD geometry).

## How this repo keeps its knowledge

- Truth is what executes: schema, types, code, tests and checks.
- A guide or rule holds only what code and tests cannot say, and points at the code for the rest.
- How a feature behaves is in its test titles. List them with `vitest list` before you change it.
- If a guide and the code disagree, the code is right: fix the guide.

## Always

- Before research or coding, read the guides of every Task Router area you touch.
- Use the closest package or module `AGENTS.md` for local architecture, imports and validation commands.
- Follow `.claude/rules/`; each rule loads by its `paths:` frontmatter.
- Before a non-trivial change, search `.ai/lessons.md` for your area (it is too large to read whole). Add nothing to it.
- Answer `write-time-checklist` before writing each file and again over the diff before committing.
- Preserve behavior unless the user or a spec asks for a change.
- Keep changes minimal, focused, and wired through real call sites. Fix the root cause; no temporary fixes.
- Use existing components: search `packages/react/src/` and `apps/erp/app/components/` before writing UI.
- A new record type copies, file for file, the routes and UI of its closest sibling (sales order ↔ purchase order). Name it in spec and plan; ask before deviating.
- Enter plan mode for a non-trivial task (3+ steps or an architectural decision). If something goes wrong, stop and re-plan.
- Plans (`.ai/plans/`) and run logs (`.ai/runs/*.md`) are gitignored: never commit one, write it in the executing worktree, open it by path.
- Use subagents to keep the main context clean: one task each.
- Only the main agent runs the heavy checks (`erp` typecheck, `pnpm generate:mcp`, `pnpm check:manifest`), once, after subagents finish.
- A subagent never runs them, nor raw `tsc` in `apps/erp`: each takes ~10 GB; `packages/dev/bin/heavy-lock` queues them.
- Run `pnpm run generate:types` after a schema or migration change, before typechecking.
- Write each new file's SPDX header with `pnpm --filter @carbon/checks license-headers`; rerun it after a move across `packages/ee/` or `.ee.`.
- Resolve conflicts with the `resolving-merge-conflicts` skill; then scoped typecheck, tests, oxlint, `@carbon/checks clobbers` for migrations.
- Write every PR body with the `pr` skill, loaded before `gh pr create` or `gh pr edit --body`.
- Never claim work is done before running the verification and reading its output.
- After a correction, make the mistake impossible: a check in `@carbon/checks`, a test, or a comment saying why.
- Knowledge no check can see goes in the module `AGENTS.md` or matching rule, never `.ai/lessons.md`.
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

- The pre-commit hook (`scripts/git-hooks/pre-commit`) runs CI's conformance gate: a new violation blocks the commit. Fix the code,
  never the baseline. `CARBON_SKIP_CONFORMANCE_CHECK=1` skips it.
- Both `db:check:*` commands read the live local schema and run from that hook: run `pnpm db:migrate` first.
- Turborepo caches by a package's files, workspace dependencies and lockfile; other paths a task reads go in its `turbo.json`.

## Task Router

Rules: `.claude/rules/<name>.md`. Guides: `apps/erp/app/modules/<module>/AGENTS.md`, `packages/<name>/AGENTS.md`.
Specs: `.ai/specs/`. New module: `.ai/docs/module-conventions.md`. Also `ci/checks/AGENTS.md`, `docs/content/AGENTS.md`,
`e2e/ui/README.md`.

- Code and docs: coding-conventions, write-time-checklist, testing, keep-sources-in-sync, writing-ste, commercial-licensing
- Database: conventions-database, database-patterns, database-migration-patterns, workflow-database-migration, authz-manifest,
  customer-supplier-database-schema, user-employee-job-relationships, company-backup-restore, onboarding-company-templates
- Server: conventions-services, module-files, concurrency, authentication-system, environment-configuration, audit-log-system,
  event-system, workflow-event-system, workflow-edge-function, numeric-precision, date-handling
- UI: conventions-ui, conventions-forms, flash-system, i18n-lingui-system, table-infinite-scroll, table-csv-export, clientAction-patterns,
  realtime-system, service-workers, shipments-receipts-ui-patterns, document-template-customizer
- Items and production: material-tables, method-material-sourcing, revision-system, supersession-system, scheduling-data-structures,
  mes-job-operation-ui, mrp-system, kanban-system, oee-provider
- Inventory, purchasing, quality: inventory-system, traceability-model, purchasing-conversion-factors, inspection-system, issue-module,
  risk-register-module
- Sales, projects, accounting: quote-discount-system, service-jobs, projects-system, project-billing, project-control,
  indirect-rates, government-contracting, contract-financing, accounting-sync-handlers, fixed-asset-lifecycle
- Customer workflows: workflow-event-catalog, workflow-matcher, workflow-engine, workflow-actions, workflow-run-history, workflow-integrations
- Integrations: ramp-integration, jira-integration, linear-integration, issue-sync, xero-api-contact-structure, xero-webhooks, onshape-panel
- Platform: billing-system, chat-ai-sdk-info, mcp-tools-reference, agent-knowledge-base, changelog-authoring, pdf-generation-patterns,
  email-design, printing-system, csv-import-system, sst-deployment-infrastructure, contrib-deploying-swarm, dev-shared-services, dev-shared-redis

Skills: `.claude/skills/<name>/SKILL.md`, index `.claude/skills/README.md`.

- `feature`: research to execution
- `research`: competitor research
- `spec-writing`: a new spec
- `grill`: stress-test a design
- `plan`: a plan from a spec
- `execute`: run an approved plan
- `conductor`: feature build loop
- `root-cause`: read-only bug analysis
- `debugging-difficult-bugs`: runtime instrumentation
- `fix`: a bug from diagnosis to commit
- `test-driven-development`, `tdd`: test-first work
- `check-and-commit`: pre-commit gate
- `self-review`: your branch before a PR
- `improve`: repo audit into plans

## Architecture Quick Reference

- pnpm + Turborepo: 30 packages in `packages/`, `@carbon/checks` in `ci/checks`, `@carbon/content` in `docs/content`.
- React Router v7 (not Remix), flat routes. Supabase Postgres with RLS, typed via `@carbon/database` + Kysely. Inngest jobs.
- Every table has `companyId` and a composite PK `("id", "companyId")`. IDs default to `id('prefix')`.
- Imports: `~/*` is app code; the MES uses `#/*`, and `e2e/` imports it as `@mes/*`. `@carbon/*`: packages.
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
