---
paths:
  - "packages/database/src/authz/**"
  - "packages/database/src/event-system/**"
  - "tests/integration/sql/authz-*.test.sql"
  - "tests/integration/sql/item-child-write-policies.test.sql"
  - "ci/checks/src/conformance/authz/**"
  - "ci/checks/src/sources/managed-functions.ts"
  - "packages/dev/src/services/migrations.ts"
---

# Authz manifest: RLS policies, helpers and event triggers

## Do

- Keep `storage.objects` (bucket) policies in migrations; the manifest does not hold them.
- Reach for `company()`, `group()`, `parent()` or `policies({...})` with its pieces. Use `serviceOnly()` for a table only the service role reaches. Use `custom(reason, sql)` last; its SQL may only create policies on its own table.
- Give an UPDATE that can change `companyId` a `check` that pins the company. Without it Postgres reuses USING, and an owner-only USING lets the author move the row anywhere.
- Use `throughIndexed`, not `through`, on a large table whose other OR branch can use an index (`item`, `itemCost`).
- Tables without a `companyId`: reference data the API reads uses `referenceData`; `config`, `plan`, `scriptRun` and `ssoReservedDomain` stay `authenticated` only. A row that belongs to one user uses `owner("userId")`. `authenticated` never admits an API key.
- When another page writes the table at the same action, list the table in that page's `alsoWrittenBy`, not in a per-command `anyOf`. A different action stays in the rule.
- Put a table that holds secrets in its page's `privateReads`, so its SELECT checks that page and not the whole module.
- When a parent's SELECT reads a child back, add the child to `ITEM_CHILDREN_READ_BACK` and read the branch column through a SECURITY DEFINER lookup (`get_item_type`).
- In SQL that reads a `<page>_<action>` key, join `util.action_levels()`; do not spell the action-to-level map.
- Keep a helper that `util.access_level` calls inlinable: no SET, no SECURITY DEFINER, no subquery, no runtime cast.
- Test a missing WITH CHECK with an unfiltered UPDATE or `pg_temp.allows`. A filtered `UPDATE … WHERE` also checks the SELECT policy and passes for the wrong reason.
- Add a case for a new piece to `tests/integration/sql/authz-pieces.test.sql`.

### Event-system functions

- A signature change or a new overload needs a hand-written migration for the `DROP FUNCTION`; the new definition stays in the file.

### Retiring a helper

Move every caller first (rules through `authz migration`; storage policies and function bodies in a hand-written migration). Delete `helpers/<name>.sql`, map it in `RETIRED_HELPERS` to the generated migration that last defined it, then `DROP FUNCTION` it in a later migration without CASCADE. Assert it stays gone in `tests/integration/sql/authz-fixes.test.sql`.

- A trigger or interceptor that fills a default on insert skips only when `app.backup_load` is on, never on `app.sync_in_progress`: the accounting sync re-inserts lines under it.
- Test a policy restricted by `TO <role>` by selecting as that role, not with `pg_temp.allows`: it runs only the clause text and ignores `pg_policies.roles`.

## Never

- Edit a generated authz migration or `baseline.json` by hand.
- Give a moved table's old-module holders a grant on its new page. A read admits View on any page of the owner's module, so that grant reads every table of the new module.
- Write an `exists` over a table the caller cannot read: policy subqueries run under the caller's RLS, so it is always false.
- `REVOKE EXECUTE` on a function: it crashes the backend. Refuse a direct `/rpc/` call by checking `request.path` (`get_company_id_from_foreign_key`).
- Expect `authz sync` to enable RLS on `realtime.messages`: Supabase owns that switch.

## Copy from

All in `packages/database/src/authz/manifest.ts`:

- Defaults with an override: `storageUnit`, `userToCompany`.
- Another page's key at a different action: `supplierProcess`.
- Pieces with an owner and a pinned company: `note`.
- A status in a write: `journal`.
- One user's rows: `notificationPreference`.
- An external table: `"realtime.messages"`.
- A trigger entry: `customer` in `packages/database/src/event-system/attachments.ts`.

## Terms

- Actor — a bare action (`"view"`, `"create"`, `"update"`, `"delete"` of the owning page), a page key, `"employee"`, `"member"`, `anyOf`, `anyPageOf`, a predicate, or `false`.
- Page key — `<page>_<action>`. A read admits View on any page of the owner's module plus its `readers`; `util.module_pages` resolves the pages in SQL.
