# Carbon — Agent Guidelines

Carbon is a manufacturing ERP/MES/QMS.

## How this repo keeps its knowledge

- Truth is what executes: schema, types, code, tests and checks. If a guide and the code disagree, the code is right: fix the guide.
- How a feature behaves is in its test titles. List them with `vitest list` before you change it.
- A guide's "Rules no test proves yet" are stated by the code only: add the test before you rely on one, then delete its line.
- A check's failure message says how to fix it. After a correction, make the mistake impossible with a check in `@carbon/checks`, a lint, a test, or a comment saying why, not with new prose.
- Knowledge no check can see goes beside the code: the `AGENTS.md` or a feature guide. A convention for all code is a rule.

## Always

- Before research or coding, read the guides of every Task Router area you touch.
- Answer `write-time-checklist` and its `-server` and `-ui` parts before writing each file and again over the diff before committing.
- Preserve behavior unless the user or a spec asks for a change.
- Keep changes minimal, focused, and wired through real call sites. Fix the root cause; no temporary fixes.
- Use existing components: search `packages/react/src/` and `apps/erp/app/components/` before writing UI.
- A new record type copies, file for file, the routes and UI of its closest sibling (sales order ↔ purchase order). Name it in spec and plan; ask before deviating.
- Enter plan mode for a non-trivial task (3+ steps or an architectural decision). If something goes wrong, stop and re-plan.
- The repo is public: write nothing private in code, commits or `.ai/`.
- Prove a change with the check that covers it, before you call it done:
  - A new or changed operation: `pnpm run generate:mcp` (about 12 seconds). It fails when a tool's contract is wrong.
  - A schema or migration change: `pnpm run generate:types`, then the `@carbon/database` typecheck.
  - ERP code: the `erp` typecheck.
- Only the main agent runs the `erp` typecheck, once, after subagents finish: locally tsrs, 3 GB and 15 s; CI runs `tsc`. A subagent never runs it, nor raw `tsc` or `tsrs`.
- Resolve conflicts with the `resolving-merge-conflicts` skill. Write every PR body with the `pr` skill.
- Before you open a PR that changes app or package code, run the e2e tests it reaches: `pnpm --filter @carbon/tests e2e --changed-since origin/main`, or name folders (`sales/`). A change outside any module runs every test: comment `/e2e` on the PR instead. Put the result in the PR's Evidence.
- Never claim work is done before running the verification and reading its output.
- With the user's permission, verify fixes in the browser with the `auth` and `test` skills.

## Ask First

- Ask before reducing scope, changing architecture, changing public contracts, or adding production dependencies.
- Ask before changing database schema in production-critical tables.
- Ask before modifying authentication, RBAC, or multi-tenancy logic.
- Ask before touching multiple modules in a way not covered by an existing spec.

## Never

- Never use `npm`; always `pnpm`.
- Never use JavaScript `Date` to parse, format or do arithmetic: use `@internationalized/date` and `@carbon/utils/date`.
- Never expose cross-tenant data or skip `companyId` scoping: every table has `companyId` and a composite PK `("id", "companyId")`.
- Never chain Supabase-client writes as a transaction: use a Kysely one (`ctx.transaction`), or an RPC PostgREST must also call.
- Never hand-edit generated DB types (`@carbon/database`).
- Never name a field, column, enum or form label "Kind" (or `*Kind`); name what the choice decides (`revenueType`).
- Never rebuild the database to test changes; wait for the user.
- Never commit credentials, tokens, or private keys.

## Validation

- Typecheck one package at a time, `pnpm exec turbo run typecheck --filter=<pkg>`: a whole-repo run runs out of memory. The ERP package is `erp`.
- The pre-commit hook runs CI's conformance gate: a new violation blocks the commit. Fix the code, never the baseline.
- The hook's `db:check:*` steps read the live local schema: run `pnpm db:migrate` first.

## Task Router

- A rule (`.claude/rules/<name>.md`) is a convention for code anywhere; it loads by its `paths:` frontmatter. Knowledge about one feature never goes in a rule.
- A guide (`AGENTS.md` beside the code) maps one module, package or feature folder. A feature guide (`docs/<feature>.md` beside the code) holds one feature; the nearest `AGENTS.md` names it. A pointer rule (`.claude/rules/feature-guides/<feature>.md`) names a feature's guide for its files elsewhere.
- Specs: `.ai/specs/`. Also `ci/checks/AGENTS.md`, `docs/content/AGENTS.md`, `tests/e2e/README.md`.

Rules, by area:

- Code and docs: coding-conventions, write-time-checklist, write-time-checklist-server, write-time-checklist-ui, testing, keep-sources-in-sync, writing-ste, commercial-licensing
- Database: conventions-database, database-patterns, database-migration-patterns, authz-manifest, user-employee-job-relationships
- Server: conventions-services, module-files, concurrency, lifecycle, authentication-system, environment-configuration, audit-log-system, event-system, workflow-event-system, workflow-edge-function, numeric-precision, date-handling
- UI: conventions-ui, react-patterns, react-composition, conventions-routes, conventions-forms, flash-system, i18n-lingui-system, table-infinite-scroll, table-csv-export, clientAction-patterns, realtime-system, service-workers
- Platform: mcp-tools-reference, agent-knowledge-base, changelog-authoring, pdf-generation-patterns, email-design, csv-import-system, sst-deployment-infrastructure

## Architecture

- React Router v7 (not Remix), flat routes. Supabase Postgres with RLS, typed via `@carbon/database` + Kysely. Inngest jobs.
- An ERP module is `apps/erp/app/modules/{module}/`: operations in `{module}.server.ts`, building blocks in `{module}.service.ts`, zod validators in `{module}.models.ts`, components in `ui/`.
