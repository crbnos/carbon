---
paths: ["packages/database/supabase/migrations/**"]
---

# Database migration patterns

Applies when you write SQL in a migration: views, functions, guards, enums. The steps are in `workflow-database-migration.md`; the table template is in `conventions-database.md`.

## Do

- Read the newest migration that touches a table or function for its current shape. Renames and revised functions are common.
- Make every statement safe to re-run: `IF [NOT] EXISTS`, `CREATE OR REPLACE`, `DROP … IF EXISTS` before re-creating a trigger or constraint, `ON CONFLICT` or `WHERE NOT EXISTS` on an `INSERT`.
- Create an enum in a DO block that ignores `duplicate_object`; `CREATE TYPE` has no `IF NOT EXISTS`.
- Add an enum value with `ALTER TYPE "<enum>" ADD VALUE IF NOT EXISTS '<v>'`. A statement that uses the new value cannot run in the same transaction; put it in a later migration.
- State `WITH(SECURITY_INVOKER=true)` on every `CREATE VIEW` and every `CREATE OR REPLACE VIEW`. A replace without it resets the view to owner rights, which bypasses RLS for every caller, anon included.
- Revoke `SELECT` from `anon, authenticated` on a materialized view; it cannot run as the caller.
- Redefine a function by copying the body from its newest definition, never from memory or from the migration a comment names. A `CREATE OR REPLACE FUNCTION` replaces the whole body.
- Default a function to `SECURITY INVOKER`. Every public table has RLS, so an invoker function can do nothing through the API that REST could not. Use `SECURITY DEFINER` only when the function must see across RLS, and guard it.
- In a `SECURITY DEFINER` function that only servers may call, raise first when `current_setting('role', true)` is `anon` or `authenticated` (`USING ERRCODE = 'insufficient_privilege'`).
- In a `SECURITY DEFINER` function that takes a company id from the caller, call `assert_company_access(company_id[, '<module>.<page>_<action>'])` first. A user id from the caller needs the same care.
- Make an internal helper of a `SECURITY DEFINER` function `SECURITY INVOKER`, or put it in `util` (no API access). Inside the nested call the role still reads `authenticated`, so the role guard would refuse it.
- Make an event interceptor `SECURITY INVOKER` (see `event-system.md`).
- Gate write policies on the write permission, not visibility; a visibility predicate on a write is a privilege escalation. Policies live in `packages/database/src/authz/` (`authz-manifest.md`).
- Test a new guard in a throwaway container (`docker run --rm supabase/postgres:<tag>`), never a shared database. Call the function as `anon`; `has_function_privilege` does not show the failure.
- Regenerate types after adding a migration (`pnpm db:migrate`, or `pnpm db:types`). Stale types fail typecheck with SelectQueryError or "excessively deep" errors.

```sql
CREATE OR REPLACE FUNCTION public.example(company_id text) RETURNS … SECURITY DEFINER AS $$
BEGIN
  PERFORM assert_company_access(company_id);  -- raises; first statement
  …
```

- In a migration that inserts `account` rows, find the parent by `"isGroup" = TRUE AND name`, never by `number`: group headers have no number (`seed-data.ts`).
- Before a `DELETE` in a migration, read `confdeltype` in `pg_constraint` for every table it can reach. A CASCADE edge (`c`) deletes history such as `productionEvent` silently.
- A migration that deletes tenant rows copies each to `util."migrationDeletedRow"` in the same statement (`WITH removed AS (DELETE … RETURNING *) INSERT …`) and raises a `NOTICE` with the count. Copy `20261219090002_console-operator-none-rows.sql`.
- A migration cannot clear the Redis claims cache. Every deploy sends `carbon/permission-cache.flush` after migrations apply (`ci/src/migrations.ts`, the self-host `deploy.sh migrate`; `crbn migrate` flushes directly), and again from the new ERP right after its boot Inngest self-sync succeeds (`apps/erp/app/utils/inngest-self-sync.server.ts`; a Vercel ERP's from `ci/src/post-deploy.ts`), so a release that adds the job still gets a flush. `permission-cache-flush` drops every `permissions:*` key (`flushAllClaims`). Nothing to bump; a send that fails only warns, and cached claims then expire within the hour.
- Before `ADD CONSTRAINT ... CHECK` + `VALIDATE`, fix every writer of the column that can violate it, and `UPDATE` the violating rows in the same migration ahead of the VALIDATE.
- When you add a FK to a widely embedded table (salesInvoiceLine, salesOrderLine, jobMaterial), name the FK in each embed of its parent (salesInvoice!salesInvoiceLine_invoiceId_fkey) to avoid TS2589.

## Never

- Never `REVOKE EXECUTE` on a public function from `anon` or `authenticated`. Calling a revoked function segfaults the backend and restarts every connection. A table `REVOKE` is fine.
- Never write a company check inline as `IF NOT (x = ANY(helper()) OR …)`. When the lookup finds nothing the expression is NULL, `IF NOT NULL` does not raise, and the guard fails open.
- Never add a generic boilerplate trigger. Use the event system for async side effects.
- Never write a bare `ON DELETE SET NULL` on a foreign key that includes `companyId`; name the column, `ON DELETE SET NULL ("pointerId")`, or the parent delete fails NOT NULL.
- Never undo a join fan-out with `sum(DISTINCT …)`: it collapses equal amounts from different rows. Sum the table in its own lateral, as `20260812211507` does for `salesOrders`.
- Never add a second foreign key between two tables that already embed each other: PostgREST refuses those embeds (PGRST201). Skip the FK or name `table!constraint(…)` in each embed.
- Never rely on a UNIQUE key with a nullable column to dedupe rows where it is NULL; use `NULLS NOT DISTINCT`, and give every writer `ON CONFLICT` in the same change.

## Enforced by a check

- Re-runnable statements: `migration-replay-safe`.
- A redefinition keeps what its predecessor added: `function-redefinition-keeps-changes`.
- A view states `security_invoker`: `no-view-without-invoker`; the live catalog: the `view-without-security-invoker` invariant.
- Every public `SECURITY DEFINER` function guards its caller: the `public-definer-function-authorizes-caller` invariant (`pnpm --filter @carbon/checks invariants`).
- A branch's migration that redefines a view or function another migration also redefines: `pnpm --filter @carbon/checks clobbers` (run it after a merge or rebase that touches migrations).
- No policy or managed function in a migration: `no-authz-ddl-in-migrations`.
- Tenant isolation of RPCs: `tests/integration/sql/rpc-privileges.test.sql`.

## Copy from

- An enum: `plannedOrderType` in `packages/database/supabase/migrations/20261126091510_planned-order.sql`.
- A role guard: `get_claims` in `packages/database/supabase/migrations/20261116142814_console-operator-claims.sql`.
- An enum value added later: `packages/database/supabase/migrations/20261118204100_credit-card-account-type.sql`.

## See also

- `.claude/rules/workflow-database-migration.md`, `.claude/rules/conventions-database.md`
- `.claude/rules/authz-manifest.md`, `.claude/rules/event-system.md`
- `ci/checks/src/invariants/public-definer-function-authorizes-caller.sql` — the accepted guards
