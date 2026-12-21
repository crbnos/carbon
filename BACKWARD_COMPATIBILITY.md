# Backward compatibility

A contract is a name or shape that something outside this repository holds: a row in a customer's database, an API or MCP caller, a saved workflow, an old backup, a link in an email, a deployment's settings. Changing one breaks that holder, and no typecheck sees it.

Everything else is inside the repository. Every package is private, so all callers are here: change it and fix the callers in the same PR.

Ask before you break a contract. A break ships with a changelog entry (`.claude/rules/changelog-authoring.md`).

## Contracts

Each entry says what is held outside, how to change it, and what checks it. "Not checked" means only review catches a mistake.

### Published operations

- Held outside: the name, input and response of every `defineServiceFn` const tagged `@mcp` in a `<module>.server.ts`. The const is the MCP tool `<module>_<name>` and `POST /api/v1/<module>/<name>`.
- To change: add an optional input freely. A rename, a removed input or a changed response breaks callers, and a name has no alias. List it in the changelog.
- Checked: CI generates the operations' digest (`pnpm generate:mcp`, `tool-manifest.digest.json`) for the pull request and its base, and writes each changed name, input hash, response hash and permission to the Lint job's summary (`.github/workflows/check.yml`, API contract changes).
- Not checked: that a break is in the changelog. The digest records a break; it does not refuse one.

### Database schema

- Held outside: every table and column in a customer's database and in old backups.
- To change:
  - Add a table, a nullable column, or a `NOT NULL` column with a `DEFAULT`.
  - A renamed or dropped table needs an entry in `TABLE_RENAMES`; a renamed column one in `COLUMN_RENAMES` (`packages/jobs/src/backups/renames.ts`).
  - A text column that holds another row's id without a foreign key goes in `ID_REF_COLUMNS` (`packages/jobs/src/backups/id-refs.ts`).
- Checked:
  - `no-required-column-without-default` and `migration-replay-safe` in the conformance gate.
  - `migration-order` in CI.
  - `pnpm db:check:backups` in the pre-commit hook, when a migration is staged: it fails on a missing table with no `TABLE_RENAMES` entry and on a new required column with no default.
  - `function-redefinition-keeps-changes`: a redefined function keeps what its last definition added.
- Not checked: a missing `ID_REF_COLUMNS` entry; a narrowed type, a new constraint, `SET NOT NULL` or a removed enum value, none of which the backup baseline can see. `db:check:backups` does not run in CI.

### Permissions

- Held outside: page ids such as `purchasing.rfqs` (`packages/database/src/access/pages/`), stored in `permission.page`, with a level of View, Create, Edit or Full.
- To change: add a page freely. A renamed page id orphans every stored grant for it, so the rename ships with a migration that rewrites `permission.page`.
- Checked: `no-module-permission-key` (a gate names a page, never a module); `packages/database/src/access/registry.test.ts` (page ids are unique).
- Not checked: that a renamed page id has that migration.

### Saved workflows

- Held outside: a customer's saved workflow stores trigger event ids (`<entity>.created`, `<entity>.<column>.changed`), action ids, and each integration step's piece and action (`packages/ee/src/workflows/definition/schema.ts`).
- To change: add events and actions freely. Never rename or remove an id a saved workflow may hold. A change to the stored shape raises the format version, with an upgrade in `migrateDefinition`.
- Checked: `scripts/check-workflow-catalog.ts` in CI (the catalog is generated, every event is raised, every action's tool exists).
- Not checked in CI: ids that saved workflows already hold. `pnpm --filter @carbon/checks workflow-events` checks them against a live database; run it by hand.

### Event names

- Held outside: the Inngest event names in `packages/lib/src/events.ts` (`carbon/…`). Database functions send some of them by a hard-coded string.
- To change: add events freely. A rename changes the TypeScript name and every SQL sender in the same PR.
- Not checked: nothing compares the SQL senders with the TypeScript names.

### Route paths

- Held outside: links in sent emails and shared documents (`apps/erp/app/routes/share+/`), OAuth callbacks registered with other services and the assembler's callback (`apps/erp/app/routes/api+/`), and users' bookmarks.
- To change: a moved page keeps a redirect at its old path.
- Checked: `route-maps-to-page` (every page path matches a route; a redirect shim is listed in `UNPAGED_ROUTES`).
- Not checked: that a moved route left a redirect.

### Environment variables

- Held outside: the variable names in every deployment's settings.
- To change: a rename keeps the old name in the variable's `aliases` (`packages/env/src/schema.ts`).
- Checked: `deployments-set-required-env` (each deployment sets every variable that startup requires).
- Not checked: a removed alias.

### Backups

- Held outside: the backup format, `BACKUP_VERSION` in `packages/jobs/src/backups/schema.ts`. A backup of another version is reported as no longer supported.
- To change: see `packages/jobs/src/backups/AGENTS.md`.
- Checked: `pnpm db:check:backups`, with the limits under Database schema.

### API keys and the edge function

- API keys start with `crbn_`. The API also accepts the older `carbon-key` header.
- One Supabase edge function remains, `embedding`.
- Not checked: either.

## Not contracts

Only code in this repository uses these. The typecheck finds every caller.

- Package import paths (`@carbon/*`). Do not leave a re-export at an old path: a module has no barrel (`module-shape`), and `@carbon/utils` has no index.
- Building blocks in `<module>.service.ts`, and operations with no `@mcp` tag.
- `@carbon/react` component props.
- Validators in `<module>.models.ts` that no published operation takes as input.
- RLS policy names. The authz manifest (`packages/database/src/authz/manifest.ts`) drops and recreates a table's policies; `no-authz-ddl-in-migrations` keeps policies out of migrations.
