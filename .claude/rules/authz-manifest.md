---
paths:
  - "packages/database/src/authz/**"
  - "packages/database/src/access/registry.ts"
  - "packages/database/src/event-system/**"
  - "tests/integration/sql/authz-*.test.sql"
  - "tests/integration/sql/item-child-write-policies.test.sql"
  - "ci/checks/src/conformance/authz/**"
  - "ci/checks/src/sources/managed-functions.ts"
  - "packages/dev/src/services/migrations.ts"
---

# Authz manifest: RLS policies, helpers and event triggers

Applies when you add a table, change who may read or write one, or change an RLS helper, an event-system function, a table handler or a table's triggers.

## Do

- Write every policy on a `public` table and every RLS or auth helper in `packages/database/src/authz/`: a rule in `manifest.ts`, a helper in `helpers/<name>.sql`. A migration only creates the table.
- Keep `storage.objects` (bucket) policies in migrations; the manifest does not hold them.
- Name in a rule only what differs from the default. A rule never names a module: the registry (`placeOf`) decides which page owns a table.
- Reach for `company()`, `group()`, `parent()` or `policies({...})` with its pieces. Use `serviceOnly()` for a table only the service role reaches. Use `custom(reason, sql)` last; its SQL may only create policies on its own table.
- Give an UPDATE that can change `companyId` a `check` that pins the company. Without it Postgres reuses USING, and an owner-only USING lets the author move the row anywhere.
- Use `throughIndexed`, not `through`, on a large table whose other OR branch can use an index (`item`, `itemCost`).
- Tables without a `companyId`: reference data the API reads uses `referenceData`; `config`, `plan`, `scriptRun` and `ssoReservedDomain` stay `authenticated` only. A row that belongs to one user uses `owner("userId")`. `authenticated` never admits an API key.
- When another page writes the table at the same action, list the table in that page's `alsoWrittenBy`, not in a per-command `anyOf`. A different action stays in the rule.
- Put a table that holds secrets, or whose page's None must hide its records (`timeCardEntry`), in its page's `privateReads`, so its SELECT checks that page and not the whole module. Another page that shows those records reads them as the system, scoped by `companyId` and the record.
- On a child whose composite key pins its parent's `companyId`, gate SELECT with `inCompany("companyId", …)`, not `viaParent`: it uses the `companyId` index (`supplierLocation`).
- On a table no page owns, name a page key: a bare action throws.
- When a parent's SELECT reads a child back, add the child to `ITEM_CHILDREN_READ_BACK` and read the branch column through a SECURITY DEFINER lookup (`get_item_type`).
- When a table moves to a page of another module: list it in the new page's `alsoWrittenBy` with a page of the old module, and in that page's `readers` when its read is restricted. Keep the old screen's gate accepting both pages (`storageTypesGate`).
- In SQL that reads a `<page>_<action>` key, join `util.action_levels()`; do not spell the action-to-level map.
- Keep a helper that `util.access_level` calls inlinable: no SET, no SECURITY DEFINER, no subquery, no runtime cast.
- Test a missing WITH CHECK with an unfiltered UPDATE or `pg_temp.allows`. A filtered `UPDATE … WHERE` also checks the SELECT policy and passes for the wrong reason.
- Add a case for a new piece to `tests/integration/sql/authz-pieces.test.sql`.

### Shipping a change

1. A migration creates the table, with no policies.
2. Add or edit its rule in `manifest.ts`, or edit the helper or function file.
3. `pnpm db:migrate`. It runs `authz sync` last, so the local database gets the change. A public table with no rule fails the sync.
4. `pnpm --filter @carbon/database authz migration <name>`. Production does not sync; this generated migration is the only way the change deploys. `migration.test.ts` fails until it exists.

Other commands: `authz check` (exit 3 is drift), `authz sync`, and `authz migration <name> --tables=a,b` to ship named tables again as rendered.

### Event-system functions

`packages/database/src/event-system/functions/<name>.sql` holds dispatch, the queue, the audit log, search and broadcast functions. Table handlers (interceptors and statement handlers) are in `event-system/handlers/<name>.sql`. Both are loaded, synced and shipped like the RLS helpers.

- The file name is the function: `util.<name>.sql` for one in the `util` schema. `validateHelper` refuses any other.
- To change one, edit the file, `pnpm db:migrate`, then `authz migration <name>`.
- A new interceptor is a new file in `handlers/`, never a function in a migration.
- A signature change or a new overload needs a hand-written migration for the `DROP FUNCTION`; the new definition stays in the file.
- `util.send_inngest_event` and `public.set_inngest_event_url` are not managed: they live in migrations.

### Event triggers

Which handlers run on which table is declared once, in `packages/database/src/event-system/attachments.ts`: `before` and `after` interceptors (per row, in order), `events` (queued for `dispatch_event_batch`) and `statement` handlers.

- Add or change a table's entry, `pnpm db:migrate`, then `authz migration <name>`.
- Make a table realtime by adding `broadcast_table_changes`, `broadcast_reference_changes` or `broadcast_user_changes` to its entry. `REALTIME_TABLES` and its siblings derive from it.

### Retiring a helper

Move every caller first (rules through `authz migration`; storage policies and function bodies in a hand-written migration). Delete `helpers/<name>.sql`, map it in `RETIRED_HELPERS` to the generated migration that last defined it, then `DROP FUNCTION` it in a later migration without CASCADE. Assert it stays gone in `tests/integration/sql/authz-fixes.test.sql`.

- A trigger or interceptor that fills a default on insert skips only when `app.backup_load` is on, never on `app.sync_in_progress`: the accounting sync re-inserts lines under it.
- Test a policy restricted by `TO <role>` by selecting as that role, not with `pg_temp.allows`: it runs only the clause text and ignores `pg_policies.roles`.

## Never

- Edit a generated authz migration or `baseline.json` by hand.
- Fork a managed function's definition into a hand-written migration.
- Widen `alsoWrittenBy` only so a side-effect write passes: a rule admits every database API caller, not one action. Write the side effect as the system (`conventions-services.md`).
- Give a moved table's old-module holders a grant on its new page. A read admits View on any page of the owner's module, so that grant reads every table of the new module.
- Write an `exists` over a table the caller cannot read: policy subqueries run under the caller's RLS, so it is always false.
- `REVOKE EXECUTE` on a function: it crashes the backend. Refuse a direct `/rpc/` call by checking `request.path` (`get_company_id_from_foreign_key`).
- Expect `authz sync` to enable RLS on `realtime.messages`: Supabase owns that switch.

## Enforced by a check

- `no-authz-ddl-in-migrations`: a policy, a managed function or handler, or a call of `attach_event_trigger`, `attach_statement_handler` or `set_event_triggers` in a migration.
- `no-module-permission-key`: a `<module>_<action>` key in a function file or migration.
- `registry-helpers-fresh`: a stale `util.module_pages`, `util.page_max_level` or `util.action_levels` file.
- `moved-tables-covered`: a moved table whose old module lost its read or write.
- `journal-reads-reviewed`: a function that reads journal records needs a reviewed entry, with its reason, in `ci/checks/src/conformance/authz/journal-reads.json`. A function whose own gate names `accounting.journalEntries`, or that writes or locks journal records, needs none; a gate set by a caller is not seen.
- Tests in `packages/database/src/authz/`: `rules.test.ts` (no SELECT cycle, no write that reads back), `migration.test.ts` (every rule shipped), `registry.test.ts` in `src/access/` (every checked key is a page).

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
- Baseline — `baseline.json`, the policies production had when the manifest took over. Written once.

## See also

- `packages/database/AGENTS.md` (managed SQL, page registry)
- `.claude/rules/event-system.md`, `.claude/rules/realtime-system.md`
- `.claude/rules/authentication-system.md` (gates and claims)
