---
paths: ["packages/database/supabase/migrations/**"]
---

# Workflow: add a database migration

Applies when you create a migration in `packages/database/supabase/migrations/`. Follow the steps in order. Table conventions are in `conventions-database.md`; SQL patterns (enums, views, functions) are in `database-migration-patterns.md`.

## Do

- Step 1 — prerequisites. Start from the latest `main`, with the worktree's stack provisioned once by `crbn up` (it writes the `.env.local` that `crbn migrate` reads).
- Step 2 — create the file with `pnpm db:migrate:new <name>`. It makes `packages/database/supabase/migrations/<timestamp>_<name>.sql`.
- Never use `000000` as the HHMMSS of the timestamp; the timestamp is the migration's key, so pick a random time. The file must sort after the newest migration on `main`; if it does not, `git mv` it to a later time. Check with `git fetch origin main && pnpm --filter @carbon/checks migration-order`.
- Step 3 — write the SQL. Read the newest migration that touches the same table or function, never the first match. Follow `conventions-database.md` for the table and `database-migration-patterns.md` for the statements.
- Put no policy in the migration. Add the table's rule to `packages/database/src/authz/manifest.ts` and ship it with `pnpm --filter @carbon/database authz migration <name>` (see `authz-manifest.md`).
- Step 3b — a renamed or dropped table. If the table can appear in a company backup, add it to `TABLE_RENAMES` in `packages/jobs/src/backups/renames.ts` in the same commit: the new name for a rename, `null` for a table dropped with its feature. A table scoped only through a foreign key to a scoped parent is in backups too. Only you know whether it was a rename: a restore that guessed "dropped" would discard a customer's rows, so an unmapped missing table refuses the restore.
- Step 3c — a column that holds a row id with no foreign key. Add a `TEXT` or `TEXT[]` column that stores another tenant row's id without a foreign key (a generic reference, an `...Ids` array) to `ID_REF_COLUMNS` in `packages/jobs/src/backups/id-refs.ts` in the same commit. A restore into another company rewrites only foreign-key columns; an unlisted column keeps the source company's ids. Leave out readable numbers, external ids and user references.
- Step 4 — update the validators in `apps/erp/app/modules/{module}/{module}.models.ts` to match the schema (see `conventions-forms.md`).
- Step 5 — apply with `pnpm db:migrate`. It applies every pending migration to the worktree's database and, when one applied, regenerates the types and swagger. `pnpm db:types` regenerates the types alone. After merging branches that add migrations, regenerate before you typecheck.
- Step 6 — update the demo data in `packages/database/src/datasets/` when the migration adds, renames or drops a table or column, or changes a status enum or CHECK. A table or feature a user can see gets realistic rows in all four datasets and a floor in `packages/database/src/datasets/coverage.ts`; a new enum value a user can reach appears in the data. Then run `pnpm db:check:datasets` (see `packages/database/src/datasets/docs/onboarding-company-templates.md`).
- Run `pnpm db:check:backups` when in doubt about step 3b or 3c; it fails on the tables that need an entry. Run `pnpm db:migrate` first: both `db:check:*` commands read the live local schema.

## Never

- Never pass a name to `pnpm db:migrate`. Creating is `db:migrate:new <name>`; applying takes no name.
- Never run a `db:build` script. There is none.
- Never rebuild the database to test a migration. Ask the user.
- Never use `npm`. Every script runs with `pnpm`.
- Never add statements to a migration file that has already run anywhere; it is tracked by file name and never re-read. Put new SQL in a new `pnpm db:migrate:new` file.
- Never trust typecheck after a column is dropped, renamed or moved: grep its old name in string selects (`.select("…")`, `fetchAllFromTable` column lists, embeds).

## Write-time checklist

Answer before you write the migration and again over the diff.

- Every foreign key has an index (partial when nullable). Check the parent's key shape first; a composite reference needs a UNIQUE in the same migration. [database-migration-patterns]
- A `CREATE OR REPLACE FUNCTION` says `-- Forked from <file>` and keeps every guard the newest definition had.
- Only if a new table has a CHECK across nullable FK columns: add it to the dataset wipe and run `pnpm db:check:datasets`. [`packages/database/src/datasets/docs/onboarding-company-templates.md`]
- Only if a SQL `SECURITY DEFINER` read: is `PERFORM assert_company_access(company_id)` the first statement? [authz-manifest]
- Only if the task writes SQL functions: `LANGUAGE sql` reads are `STABLE`; `CREATE OR REPLACE ... plpgsql` restates `SET search_path`; a signature change drops both signatures. [database-migration-patterns]

## Enforced by a check

- A migration sorts after the newest on its base: `migration-order` (script, run by the Integration tests workflow).
- Every statement succeeds when re-run over a failed deploy's partial state: `migration-replay-safe`.
- No policy, RLS helper, event function or event trigger in a migration: `no-authz-ddl-in-migrations`.
- The authz manifest's migration is shipped: `packages/database/src/authz/migration.test.ts`.
- A new `NOT NULL` column ships a `DEFAULT`, so old backups restore: `no-required-column-without-default`.
- Restores of existing backups still work: `pnpm db:check:backups` (pre-commit hook).
- Demo datasets still apply: `pnpm db:check:datasets` (pre-commit hook).
- A renamed or dropped column listed in `ID_REF_COLUMNS` fails the `@carbon/jobs` typecheck.

## Copy from

- A recent migration that creates a table with its index and constraint: the newest `CREATE TABLE` in `packages/database/supabase/migrations/`.
- Rename entries: `TABLE_RENAMES` in `packages/jobs/src/backups/renames.ts`.
- Id-reference entries: `ID_REF_COLUMNS` in `packages/jobs/src/backups/id-refs.ts`.

## See also

- `.claude/rules/conventions-database.md` — the table template
- `.claude/rules/database-migration-patterns.md` — SQL patterns
- `.claude/rules/authz-manifest.md` — policies
- `packages/jobs/src/backups/AGENTS.md` — why backups need the maps
- `packages/database/src/datasets/docs/onboarding-company-templates.md` — demo datasets
- `packages/database/AGENTS.md`
