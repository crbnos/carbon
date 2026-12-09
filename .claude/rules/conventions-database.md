---
paths:
  - "packages/database/**"
---

# Database conventions: tables and columns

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
- Gate writes on the write permission, not on visibility.
- Add a trigger only for real derived state (a status recomputation, a search index, the event dispatch), in its own migration. Use the event system for async side effects (`event-system.md`).
- After the migration, update the module's `{module}.models.ts` validators (`conventions-forms.md`).

## Never

- Never name it "Kind". No column, enum, field or form label named `kind` or `*Kind`. Name what the choice decides: `revenueType` (One-time / Recurring), `entryType`, `billingFrequency`. The enum takes the concept's name (`contractRevenueType`).
- Never use a raw UUID as a key value.
- Never add an `itemReadableId` column.
- Never add a generic `updatedAt` or `companyId` trigger.

## Copy from

- A table with keys, audit columns, indexes and `ON DELETE` on every reference: `plannedOrder` in `packages/database/supabase/migrations/20261126091510_planned-order.sql`, and its rule in `packages/database/src/authz/manifest.ts`.
- A purpose-built trigger: `update_picking_list_status_trigger` in `packages/database/supabase/migrations/20260601143527_picking-lists.sql`.
