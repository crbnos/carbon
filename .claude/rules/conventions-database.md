---
paths:
  - "packages/database/**"
---

# Database conventions: tables and columns

Applies when you add or change a table, column, view or trigger. The steps are in `workflow-database-migration.md`; statement patterns (enums, functions, guards) are in `database-migration-patterns.md`; database access is in `database-patterns.md`.

## Do

- Read the newest migration that touches a table for its current shape. Tables are renamed and functions revised; never trust the first match or this file over the live SQL.
- Give the primary key `"id" TEXT NOT NULL DEFAULT id()`, bare or with a short prefix (`id('plo')`).
- Make the key composite: `PRIMARY KEY ("id", "companyId")`, with `"companyId" TEXT NOT NULL` and a foreign key to `"company"("id") ON DELETE CASCADE`.
- Add the audit columns: `createdBy` (`NOT NULL`), `createdAt`, `updatedBy`, `updatedAt`, the `*By` columns referencing `"user"("id")`.
- Give every table that has `createdBy` an `updatedBy` too (nullable), append-only ledgers included. The shared audit stamping writes `updatedBy` on every write, and a table without it fails with `column "updatedBy" does not exist`.
- Set `updatedAt` in the app on write.
- Index `companyId` and every foreign key, `createdBy` included.
- Add company-scoped uniqueness as a named constraint with `ALTER TABLE … ADD CONSTRAINT … UNIQUE ("companyId", …)`, not inline.
- Use `TEXT` for ids, names and strings; bare `NUMERIC` for amounts and fractional quantities; `INTEGER` for whole counts; `TIMESTAMP WITH TIME ZONE` for instants; `DATE` for calendar dates; `BOOLEAN NOT NULL DEFAULT …` for flags; `JSONB` for custom fields and structured config; `TEXT[]` for tags and id arrays. `customFields JSONB` and `tags TEXT[]` are the optional extension columns.
- When adding a `customFields` column, attach the `apply_custom_field_patch` trigger as in `packages/database/supabase/migrations/20261221125824_merge-custom-fields-on-edit.sql`. It merges PostgREST form edits. The ERP Kysely client uses `util.merge_custom_fields` in the update itself.
- Add the table's row-level security rule to `packages/database/src/authz/manifest.ts`. For a table without `companyId`, reach the company through the parent (`viaParent`). See `authz-manifest.md`.
- Gate writes on the write permission, not on visibility.
- Add a trigger only for real derived state (a status recomputation, a search index, the event dispatch), in its own migration. Use the event system for async side effects (`event-system.md`).
- When a CHECK needs one of several nullable foreign keys set (`a IS NOT NULL OR b IS NOT NULL`, a discriminator) and the demo datasets seed the table, add the table to `PARENT_CHECK_TABLES` in `packages/database/src/datasets/wipe.ts`. Re-applying demo data nulls those keys and trips the CHECK.
- When a unique index counts a NULL foreign key as a value (a partial index on `fk IS NULL`, `COALESCE(fk, '')`, `NULLS NOT DISTINCT`), add the table to `UNIQUE_INDEX_TABLES` in the same file, seeded or not. Nulling the key makes distinct rows collide.
- After the migration, update the module's `{module}.models.ts` validators (`conventions-forms.md`).

## Never

- Never name it "Kind". No column, enum, field or form label named `kind` or `*Kind`. Name what the choice decides: `revenueType` (One-time / Recurring), `entryType`, `billingFrequency`. The enum takes the concept's name (`contractRevenueType`).
- Never use a raw UUID as a key value.
- Never add an `itemReadableId` column.
- Never add a generic `updatedAt` or `companyId` trigger.
- Never write a policy in a migration.

## Enforced by a check

- Bare `NUMERIC`, never `NUMERIC(x,y)` (columns, `RETURNS TABLE`, casts): `no-numeric-precision`.
- Every foreign key states `ON DELETE`: `no-foreign-key-without-on-delete`.
- A foreign key to `account` is `ON DELETE RESTRICT` and classified: `account-fk-restrict`, `account-fk-classified`.
- A new `NOT NULL` column ships a `DEFAULT`: `no-required-column-without-default`.
- A view states `security_invoker`: `no-view-without-invoker`.
- A percent or rate column is stored, never a generated division: `no-derived-percent-column`.
- No policy or managed function DDL in a migration: `no-authz-ddl-in-migrations`.
- Use `get_companies_with_employee_permission(...)`, not the removed helpers: `no-legacy-rls`.
- A write never names `createdBy` or `updatedBy` on a table without them: `no-missing-audit-column`.

## Copy from

- A table with keys, audit columns, indexes and `ON DELETE` on every reference: `plannedOrder` in `packages/database/supabase/migrations/20261126091510_planned-order.sql`, and its rule in `packages/database/src/authz/manifest.ts`.
- A purpose-built trigger: `update_picking_list_status_trigger` in `packages/database/supabase/migrations/20260601143527_picking-lists.sql`.

## See also

- `.claude/rules/workflow-database-migration.md`, `.claude/rules/database-migration-patterns.md`
- `.claude/rules/authz-manifest.md`, `.claude/rules/numeric-precision.md`
- `packages/database/AGENTS.md`
