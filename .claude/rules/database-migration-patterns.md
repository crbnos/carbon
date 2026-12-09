---
paths: ["packages/database/supabase/migrations/**"]
---

# Database migration patterns

## Do

- Start from the latest `main`, with the worktree's stack provisioned once by `crbn up` (it writes the `.env.local` that `crbn migrate` reads).
- Give the file name's timestamp a random HHMMSS, never `000000`: the timestamp is the migration's key.
- Index every foreign key (partial when nullable). Check the parent's key shape first; a composite reference needs a UNIQUE in the same migration.
- Mark a `CREATE OR REPLACE FUNCTION` with `-- Forked from <file>`, and keep every guard the newest definition had.
- Make a `LANGUAGE sql` read `STABLE`. Restate `SET search_path` in a `CREATE OR REPLACE ... plpgsql`. On a signature change, drop both signatures.
- Add an enum value with `ALTER TYPE "<enum>" ADD VALUE IF NOT EXISTS '<v>'`. A statement that uses the new value cannot run in the same transaction; put it in a later migration.
- Revoke `SELECT` from `anon, authenticated` on a materialized view; it cannot run as the caller.
- Make an internal helper of a `SECURITY DEFINER` function `SECURITY INVOKER`, or put it in `util` (no API access). Inside the nested call the role still reads `authenticated`, so the role guard would refuse it.
- Make an event interceptor `SECURITY INVOKER` (see `event-system.md`).
- Gate write policies on the write permission, not visibility; a visibility predicate on a write is a privilege escalation. Policies live in `packages/database/src/authz/` (`authz-manifest.md`).
- Test a new guard in a throwaway container (`docker run --rm supabase/postgres:<tag>`), never a shared database. Call the function as `anon`; `has_function_privilege` does not show the failure.
- In a migration that inserts `account` rows, find the parent by `"isGroup" = TRUE AND name`, never by `number`: group headers have no number (`seed-data.ts`).
- Before a `DELETE` in a migration, read `confdeltype` in `pg_constraint` for every table it can reach. A CASCADE edge (`c`) deletes history such as `productionEvent` silently.
- Before `ADD CONSTRAINT ... CHECK` + `VALIDATE`, fix every writer of the column that can violate it, and `UPDATE` the violating rows in the same migration ahead of the VALIDATE.
- When you add a FK to a widely embedded table (salesInvoiceLine, salesOrderLine, jobMaterial), name the FK in each embed of its parent (salesInvoice!salesInvoiceLine_invoiceId_fkey) to avoid TS2589.

## Never

- Never add statements to a migration that has already run anywhere: it is tracked by file name and never re-read. Put new SQL in a new `pnpm db:migrate:new` file.
- Never trust typecheck after a column is dropped, renamed or moved: grep its old name in string selects (`.select("…")`, `fetchAllFromTable` column lists, embeds).
- Never `REVOKE EXECUTE` on a public function from `anon` or `authenticated`. Calling a revoked function segfaults the backend and restarts every connection. A table `REVOKE` is fine.
- Never write a company check inline as `IF NOT (x = ANY(helper()) OR …)`. When the lookup finds nothing the expression is NULL, `IF NOT NULL` does not raise, and the guard fails open.
- Never write a bare `ON DELETE SET NULL` on a foreign key that includes `companyId`; name the column, `ON DELETE SET NULL ("pointerId")`, or the parent delete fails NOT NULL.
- Never undo a join fan-out with `sum(DISTINCT …)`: it collapses equal amounts from different rows. Sum the table in its own lateral, as `20260812211507` does for `salesOrders`.
- Never add a second foreign key between two tables that already embed each other: PostgREST refuses those embeds (PGRST201). Skip the FK or name `table!constraint(…)` in each embed.
- Never rely on a UNIQUE key with a nullable column to dedupe rows where it is NULL; use `NULLS NOT DISTINCT`, and give every writer `ON CONFLICT` in the same change.

## Copy from

- An enum: `plannedOrderType` in `packages/database/supabase/migrations/20261126091510_planned-order.sql`.
- A role guard: `get_claims` in `packages/database/supabase/migrations/20261116142814_console-operator-claims.sql`.
- An enum value added later: `packages/database/supabase/migrations/20261118204100_credit-card-account-type.sql`.
