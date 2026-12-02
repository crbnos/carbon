# Permission Foundations — implementation plan

**Spec:** .ai/specs/2026-11-30-permission-foundations.md
**Closest sibling:** the prior permissions plan (`.ai/plans/2026-10-18-page-level-permissions.md`) and its editors (`EmployeeTypeForm.ee.tsx`, `EmployeePermissionsForm.ee.tsx`, `BulkEditPermissionsForm.ee.tsx`)
**Branch:** fix/permission-foundations. Do not cut another branch.

> 🛑 Do not commit. No task commits. The user commits by hand.

## Progress

Schema — migrations and the authz manifest
- [x] Task 1: Add the Admin role migration (D, ENG-345)
- [x] Task 2: Add the employee role company foreign key migration (D)
- [x] Task 3: Add the console operator None rows migration (C, ENG-331)
- [x] Task 4: Add the app shell migration without printers (B)
- [x] Task 5: Change the registry readers and the supplier process rule (A, B)
- [x] Task 6: Apply migrations, regenerate types and write the authz migration
- [x] Task 7: Add the database drift tests for RLS and the foreign key (A, D)

Foundation A — cross-page writes and `needsAccess`
- [x] Task 8: Add the `needsAccess` refusal reason
- [x] Task 9: Build `needsAccess` in service functions and `requireAffected`
- [x] Task 10: Capture the real PostgREST message for an RLS refusal
- [x] Task 11: Write the intercompany journal as the system (ENG-359)
- [x] Task 12: Add the shared gate constants and the server gates (356, 357, 358, 361, 364)
- [x] Task 13: Make the five buttons read the shared gate constants

Foundation H — a refused link stays on screen
- [x] Task 14: Refuse ERP loaders with an in-place 403 and fix the auth log

Foundation B — exact record tools, search, pickers, printing
- [x] Task 15: Add the `exactReads` page flag
- [x] Task 16: Re-gate the callers of the four exact pages
- [x] Task 17: Show the exact pages in the MCP text, the access grid and the Timecard tab
- [x] Task 18: Filter search results by the page each result opens
- [x] Task 19: Gate the six picker routes on the table read rule
- [x] Task 20: Read printer routes as the system in the ERP shell

Foundation C — role changes reach people
- [x] Task 21: Expand bulk edit module rows into page rows
- [x] Task 22: Evaluate the bulk merge inside the `writeAccessGrants` transaction
- [x] Task 23: Run bulk permissions through the bulk job and report counts
- [x] Task 24: Bump the claims cache key salt
- [x] Task 25: Count and reset own settings per role
- [x] Task 26: Show own settings on the role page and use page rows in the bulk grid

Foundation D — safe access saves
- [x] Task 27: Add `lockActiveAdmins` and `accessVersion`
- [x] Task 28: Add the guards inside `writeAccessGrants` and `saveEmployeeType`
- [x] Task 29: Guard deactivation with the last-admin lock
- [x] Task 30: Prove the last-admin lock with a two-connection test
- [x] Task 31: Send the version from the editors and refuse a failed role load
- [x] Task 32: Show the Admin role read-only and the remove-only person view

Foundation E — the shop floor acts as the operator
- [x] Task 33: Return the operator's client and refuse unpinned requests
- [x] Task 34: Require `SUPABASE_JWT_SECRET` for console mode
- [x] Task 35: Refuse a pin-in for a non-member and make operator create atomic (ENG-354)
- [x] Task 36: Post from the MES as the operator (caller mode)
- [x] Task 37: Gate the MES-only production actions
- [x] Task 38: Gate the MES picking, maintenance and service actions
- [x] Task 39: Add the three default Console Operator grants
- [x] Task 40: Confirm console mode in the MES and show a terminal page in the ERP

Docs and verification
- [x] Task 41: Update the rules, AGENTS.md files, docs and the prior spec
- [x] Task 42: Run the final verification

## Dependencies

- Tasks 1 to 5 can run in parallel. Each touches different files. Create the four migration files in order 1, 2, 3, 4, so their timestamps sort in that order.
- Task 6 needs Tasks 1 to 5. The main agent runs it.
- Task 7 needs Task 6.
- Foundation A: Task 8 needs nothing. Task 9 needs Task 8. Task 10 needs Task 9. Task 11 needs Task 9. Task 12 needs Task 9. Task 13 needs Task 12. Tasks 10, 11 and 12 can run in parallel.
- Foundation H: Task 14 needs Task 8.
- Foundation B: Task 15 needs nothing. Task 16 needs Task 15. Task 17 needs Task 16. Task 18 needs Task 15. Task 19 needs Task 6. Task 20 needs Task 6. Tasks 18, 19 and 20 can run in parallel with Task 16.
- Foundation C: Task 21 needs nothing. Task 22 needs Task 21. Task 23 needs Task 22. Task 24 needs nothing. Task 25 needs Task 23. Task 26 needs Task 25.
- Foundation D: Task 27 needs Task 6. Task 28 needs Tasks 22 and 27 (both edit `permissions.server.ts`; run them one after the other). Task 29 needs Task 27. Task 30 needs Tasks 28 and 29. Task 31 needs Task 28. Task 32 needs Task 31.
- Foundation E: Task 33 needs nothing. Task 34 needs Task 33. Task 35 needs Task 33. Task 36 needs Task 33. Tasks 37 and 38 need Task 36 and can run in parallel. Task 39 needs nothing. Task 40 needs Task 34.
- Foundations A, B, C, D and E can run in parallel after Task 6, with one exception. Tasks 14 and 33 both edit `requirePermissions` in `packages/auth/src/services/auth.server.ts`. Run Task 14 before Task 33.
- Task 41 needs Tasks 1 to 40. Task 42 needs Task 41. The main agent runs Task 42.

## Rules for every task

- Read `.ai/lessons.md`, `.claude/rules/write-time-checklist.md`, `.claude/rules/module-files.md`, `.claude/rules/authz-manifest.md` and `.claude/rules/testing.md` before your first task.
- Answer `.claude/rules/write-time-checklist.md` before you write each file.
- 🛑 Never run the erp typecheck, `pnpm generate:mcp` or `pnpm check:manifest` in a task. Only Task 42 runs them. Never run raw `tsc` in `apps/erp`.
- A database test needs `SUPABASE_DB_URL` for the local stack. If the variable is not set, the test skips. Report a skipped test as "skipped", never as "passed".
- Run a `.test.sql` file with `pnpm exec tsx scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f <file>`.
- Never create or edit a migration file while `pnpm db:migrate` or `crbn up` runs (`.ai/lessons.md`, "A migration file created while migrations are running").
- Start every new source file with its SPDX header. Run `pnpm --filter @carbon/checks license-headers` after `git add -N <new files>`.
- Wrap every new UI string with Lingui (`t`, `<Trans>`, `msg`). Route-action `message` strings stay plain English.
- Each step that adds a refusal names the exact message from the spec. Copy it character for character.
- If an assumption in a task is false, re-decide with the ship-it resolution ladder (codebase precedent, then the spec, then plain product judgement). Record it in the spec's "Autonomous Decisions" section and continue. Never improvise silently.
- 🛑 Do not commit.

---

## Task 1: Add the Admin role migration (D, ENG-345)

**Depends on:** none
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_admin-role-per-company.sql` (via `pnpm db:migrate:new admin-role-per-company`)
- Copy from (precedent): `packages/database/supabase/migrations/20260401000000_protect-console-operator-type.sql` (the `systemType` backfill and the partial unique index)

**Steps:**
1. Run `pnpm db:migrate:new admin-role-per-company`.
   If `crbn up` or `pnpm db:migrate` runs, write the SQL outside the folder first. Then move the file in with a UTC timestamp (spec, "Autonomous Decisions").
2. If the file name ends in `000000_admin-role-per-company.sql`, rename it to a random HHMMSS.
3. Write this SQL:

```sql
-- Every company has exactly one Admin role (systemType 'Admin').
-- A company that renamed its admin role before the systemType backfill
-- (20260401000000_protect-console-operator-type.sql) has none.
-- The renamed role stays a normal role, with its grants and members.

-- 1. Create the missing Admin role. Move the company group owner onto it
--    only when the owner is an active employee of that company.
--    A replay creates nothing, so it moves nobody.
WITH created AS (
  INSERT INTO "employeeType" ("name", "companyId", "protected", "systemType")
  SELECT 'Admin', c.id, true, 'Admin'
  FROM "company" c
  WHERE NOT EXISTS (
    SELECT 1 FROM "employeeType" a
    WHERE a."companyId" = c.id AND a."systemType" = 'Admin'
  )
  RETURNING "id", "companyId"
)
UPDATE "employee" e
SET "employeeTypeId" = created."id"
FROM created
JOIN "company" c ON c."id" = created."companyId"
JOIN "companyGroup" cg ON cg."id" = c."companyGroupId"
JOIN "user" u ON u."id" = cg."ownerId" AND u."active" = true
JOIN "userToCompany" utc
  ON utc."userId" = cg."ownerId"
 AND utc."companyId" = created."companyId"
 AND utc."role" = 'employee'
WHERE e."id" = cg."ownerId"
  AND e."companyId" = created."companyId"
  AND e."active" = true;

-- 2. An employee on another company's role moves to the role of the same
--    name in their own company. Skip the employee when the match is the
--    Admin role or when the name matches more than one role: a migration
--    must not create admins, and must not guess. Those stay on the manual list.
UPDATE "employee" e
SET "employeeTypeId" = own."id"
FROM "employeeType" et, "employeeType" own
WHERE et."id" = e."employeeTypeId"
  AND et."companyId" <> e."companyId"
  AND own."companyId" = e."companyId"
  AND lower(own."name") = lower(et."name")
  AND own."systemType" IS DISTINCT FROM 'Admin'
  AND NOT EXISTS (
    SELECT 1 FROM "employeeType" dup
    WHERE dup."companyId" = e."companyId"
      AND lower(dup."name") = lower(et."name")
      AND dup."id" <> own."id"
  );
```

4. Check the `userToCompany` role column name in `packages/database/src/types.ts`. If it is not `role`, fix the SQL and record it.
5. Do not write RLS policies. Do not apply the migration. Task 6 applies it.

**Verify:**
```bash
ls packages/database/supabase/migrations | tail -1
# Expected: <timestamp>_admin-role-per-company.sql, with a non-000000 HHMMSS
grep -c "INSERT INTO \"employeeType\"" packages/database/supabase/migrations/*_admin-role-per-company.sql
# Expected: 1
```

**Out of scope:** `VALIDATE CONSTRAINT` and any repair of the manual-fix list. The triage pass does both.

## Task 2: Add the employee role company foreign key migration (D)

**Depends on:** Task 1 (file order only)
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_employee-type-company-fk.sql` (via `pnpm db:migrate:new employee-type-company-fk`)
- Copy from (precedent): `.claude/rules/database-migration-patterns.md` (composite references need a UNIQUE)

**Steps:**
1. Run `pnpm db:migrate:new employee-type-company-fk` after Task 1's file exists.
2. Write this SQL:

```sql
-- An employee's role must belong to the employee's company.
-- NOT VALID: it refuses every new or changed cross-company assignment and
-- tolerates the rows still on the manual-fix list. The triage pass
-- validates it once that list is empty.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employeeType_id_companyId_key'
  ) THEN
    ALTER TABLE "employeeType"
      ADD CONSTRAINT "employeeType_id_companyId_key" UNIQUE ("id", "companyId");
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "employee_employeeTypeId_companyId_idx"
  ON "employee" ("employeeTypeId", "companyId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'employee_employeeTypeId_companyId_fkey'
  ) THEN
    ALTER TABLE "employee"
      ADD CONSTRAINT "employee_employeeTypeId_companyId_fkey"
      FOREIGN KEY ("employeeTypeId", "companyId")
      REFERENCES "employeeType" ("id", "companyId")
      ON DELETE RESTRICT
      NOT VALID;
  END IF;
END $$;
```

3. If the `migration-replay-safe` check rejects the `DO` guards, use `ALTER TABLE … DROP CONSTRAINT IF EXISTS` before each `ADD CONSTRAINT`. Record the change.

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: no new finding for the new migration file
```

**Out of scope:** dropping the old single-column `employee_employeeTypeId_fkey`. It stays.

## Task 3: Add the console operator None rows migration (C, ENG-331)

**Depends on:** Task 2 (file order only)
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_console-operator-none-rows.sql` (via `pnpm db:migrate:new console-operator-none-rows`)

**Steps:**
1. Run `pnpm db:migrate:new console-operator-none-rows` after Task 2's file exists.
2. Write this SQL:

```sql
-- The page-permission conversion stored a Console Operator's empty legacy
-- permissions as module rows at None (convertedFrom = '{}'). Those rows beat
-- every page of the role, so operators were locked out. A row an admin saved
-- since has convertedFrom NULL and stays: an edit is intent.
DELETE FROM "permission" p
USING "employee" e, "employeeType" et
WHERE p."userId" = e."id" AND p."companyId" = e."companyId"
  AND et."id" = e."employeeTypeId" AND et."companyId" = e."companyId"
  AND et."systemType" = 'Console Operator'
  AND p."page" IS NULL AND p."level" = 'None' AND p."convertedFrom" = '{}';
```

3. Read `.ai/lessons.md` "Enumerate the full ON DELETE graph before writing a data-deleting migration". If any table references `permission` with `ON DELETE CASCADE`, record it in the spec and continue.

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: no new finding for the new migration file
```

**Out of scope:** clearing Redis. Task 24 bumps the claims cache salt.

## Task 4: Add the app shell migration without printers (B)

**Depends on:** Task 3 (file order only)
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_app-shell-without-printers.sql` (via `pnpm db:migrate:new app-shell-without-printers`)
- Copy from (precedent): `packages/database/supabase/migrations/20261110045731_user-module-submodule-order.sql:6-74`

**Steps:**
1. Confirm the newest definition: `grep -l 'FUNCTION "get_app_shell"' packages/database/supabase/migrations/* | sort | tail -1`.
2. If the newest file is not `20261110045731_user-module-submodule-order.sql`, fork from the newest one instead and record it.
3. Run `pnpm db:migrate:new app-shell-without-printers`.
4. Write this SQL. It is the newest body with the `printerRoutes` key removed:

```sql
-- Forked from 20261110045731_user-module-submodule-order.sql.
-- printerRoutes leaves the shell: the ERP shell reads printer routes with the
-- system connection, as the MES does, so a label printer needs only View on
-- the source document's page, not Settings › Printing.
CREATE OR REPLACE FUNCTION "get_app_shell"(company_id TEXT, user_id TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'companies', (
      SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c."name"), '[]'::jsonb)
      FROM "companies" c
      WHERE c."userId" = user_id
    ),
    'companyIntegrations', (
      SELECT COALESCE(jsonb_agg(to_jsonb(ci)), '[]'::jsonb)
      FROM "companyIntegration" ci
      WHERE ci."companyId" = company_id
    ),
    'companySettings', (
      SELECT to_jsonb(cs)
      FROM "companySettings" cs
      WHERE cs."id" = company_id
    ),
    'savedViews', (
      SELECT COALESCE(jsonb_agg(to_jsonb(tv) ORDER BY tv."name"), '[]'::jsonb)
      FROM "tableView" tv
      WHERE tv."createdBy" = user_id AND tv."companyId" = company_id
    ),
    'user', (
      SELECT to_jsonb(u)
      FROM "user" u
      WHERE u."id" = user_id AND u."active" = true
    ),
    'groups', to_jsonb(groups_for_user(user_id)),
    'defaults', (
      SELECT to_jsonb(ud)
      FROM "userDefaults" ud
      WHERE ud."userId" = user_id AND ud."companyId" = company_id
      LIMIT 1
    ),
    'modulePreferences', (
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'module', mp."module",
            'position', mp."position",
            'hidden', mp."hidden",
            'hiddenSubmodules', mp."hiddenSubmodules",
            'submoduleOrder', mp."submoduleOrder"
          )
          ORDER BY mp."position"
        ),
        '[]'::jsonb
      )
      FROM "userModulePreference" mp
      WHERE mp."userId" = user_id AND mp."companyId" = company_id
    ),
    'implementationHub', (
      SELECT to_jsonb(h)
      FROM "implementationHub" h
      WHERE h."id" = company_id
    )
  );
$$;
```

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: no function-redefinition-keeps-changes finding (only printerRoutes was removed)
```

**Out of scope:** the ERP shell loader change. Task 20 does it.

## Task 5: Change the registry readers and the supplier process rule (A, B)

**Depends on:** none
**Files:**
- Modify: `packages/database/src/authz/manifest.ts` — `supplierProcess` gains `update: anyOf("update", "purchasing.suppliers_update")` (`:1715-1718`)
- Modify: `packages/database/src/access/pages/sales.ts` — `sales.customers.readers` adds `customerPartToItem` (`:29`)
- Modify: `packages/database/src/access/pages/invoicing.ts` — readers for `salesInvoices`, `purchaseInvoices`, `payments`, `creditMemos`, `supplierCredits`
- Modify: `packages/database/src/access/pages/quality.ts` — readers for `quality.issues`
- Modify: `packages/database/src/access/pages/inventory.ts` — readers for `inventory.receipts`, `inventory.shipments`
- Copy from (precedent): the existing `create` and `delete` overrides on `supplierProcess` (`manifest.ts:1715-1718`); `readers: ["paymentTerm"]` on `sales.customers`

**Steps:**
1. In `manifest.ts`, add `update: anyOf("update", "purchasing.suppliers_update")` to `supplierProcess`, beside its `create` and `delete`.
2. Add `customerPartToItem` to the `readers` of `sales.customers`.
3. Add these readers. Keep any reader the page already lists.

| Page | New readers |
|---|---|
| `invoicing.salesInvoices` | `customer`, `customerContact`, `customerLocation`, `contact`, `address`, `paymentTerm` |
| `invoicing.purchaseInvoices` | `supplier`, `supplierContact`, `supplierLocation`, `contact`, `address`, `paymentTerm` |
| `invoicing.payments` | `customer`, `supplier` |
| `invoicing.creditMemos` | `customer` |
| `invoicing.supplierCredits` | `supplier` |
| `quality.issues` | `customer`, `supplier` |
| `inventory.receipts` | `supplier`, `customer` |
| `inventory.shipments` | `customer`, `supplier` |

4. Do not touch `journal`'s `alsoWrittenBy`.
5. If a page id in the table does not exist in `pages/*.ts`, stop. Re-decide with the ladder and record it.

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/access
# Expected: all tests pass (registry.test.ts accepts the new readers)
pnpm --filter @carbon/database typecheck
# Expected: no "error TS" lines
```

**Out of scope:** `src/authz/migration.test.ts`. It fails until Task 6 writes the generated migration. That is expected here.

## Task 6: Apply migrations, regenerate types and write the authz migration

**Depends on:** Tasks 1 to 5
**Files:**
- Modify: `packages/database/src/types.ts` and the other generated type files (by the generator)
- Create: `packages/database/supabase/migrations/<timestamp>_permission-foundations.sql` (by `authz migration`)

**Steps:**
1. Confirm the commands in the root `package.json`: `db:migrate` is `packages/dev/bin/crbn migrate`; `generate:types` is `tsx scripts/generate-db-types.ts`.
2. Run `pnpm db:migrate`. It applies Tasks 1 to 4, then runs `authz sync`.
3. If `pnpm db:migrate` fails on a Task 1 to 4 file, fix that file, then run it again.
4. Run `pnpm run generate:types`.
5. Run `pnpm --filter @carbon/database authz migration permission-foundations`.
6. Read the generated file. It must hold only the `supplierProcess` policy and the policies of the tables whose readers changed in Task 5.
7. Run `pnpm db:migrate` again, so the local ledger records the generated file.
8. Never edit the generated file by hand.
9. If the generated migration fails locally with "must be owner", follow `.ai/lessons.md` "A new table handler's generated migration fails locally".

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/authz/migration.test.ts
# Expected: all tests pass
pnpm --filter @carbon/database authz check
# Expected: exit code 0 (no drift)
grep -n "printerRoutes" packages/database/src/types.ts | wc -l
# Expected: 0
```

**Out of scope:** `pnpm db:check:datasets` and `pnpm db:check:backups`. Task 42 runs them.

## Task 7: Add the database drift tests for RLS and the foreign key (A, D)

**Depends on:** Task 6
**Files:**
- Create: `packages/database/supabase/tests/permission-foundations.test.sql`
- Copy from (precedent): `packages/database/supabase/tests/item-child-write-policies.test.sql:1-19,111-171` (`act_as`, `SET LOCAL ROLE authenticated`, `insufficient_privilege` catch, rollback)

**Steps:**
1. Copy the header, `BEGIN`, `SET LOCAL` lines and `pg_temp.act_as` from the precedent.
2. Build two companies, one role per company, and four users in company A. The fourth user has no `employee` row; the foreign key insert case uses it. Insert each user's `employee`, `userToCompany` (role `employee`) and `permission` rows as the precedent does.
3. Give user 1 `accounting.intercompany` at `Create` only.
4. Give user 2 `purchasing.suppliers` at `Edit` only.
5. Give user 3 `sales.customers` at `Edit` only.
6. Case 359: act as user 1. `INSERT INTO journal` with a Draft row in company A. Assert it raises `insufficient_privilege`.
7. Case 360: insert a `supplierProcess` row as `postgres`. Act as user 2. Update its row. Assert one row changed.
8. Case 334: insert a `customerPartToItem` row as `postgres`. Act as user 3. Select it. Assert one row returns.
9. Case FK: as `postgres`, insert an `employee` row in company A whose `employeeTypeId` is company B's role. Assert it raises `foreign_key_violation`.
10. Case FK update: update user 1's `employee` row to company B's role. Assert it raises `foreign_key_violation`.
11. End with `ROLLBACK`.
12. Prove cases 359, 360, 334 and both foreign key cases red (Autonomous decision, Task 7):
    1. Open one transaction as `supabase_admin`.
    2. Set the case's policy back to its old rule, or drop `employee_employeeTypeId_companyId_fkey`.
    3. Run this test file inside that transaction with `\i`. The case must fail.
    4. Let the transaction roll back. Do not edit the manifest. Do not run `authz sync`.
    5. Record the proof in the Run log section at the end of this plan.

**Verify:**
```bash
pnpm exec tsx scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f packages/database/supabase/tests/permission-foundations.test.sql
# Expected: exit code 0, ends with ROLLBACK
```

**Out of scope:** a generic test harness for every write (spec non-goal).

---

## Task 8: Add the `needsAccess` refusal reason

**Depends on:** none
**Files:**
- Modify: `packages/utils/src/error-reason.ts` — `FailureReasonCode` gains `"needsAccess"` (`:11-26`); `reasonText` case (`:188-229`); `databaseFields` reads two more patterns (`:60-65`); a builder and a label helper
- Modify: `packages/utils/src/error-reason.test.ts` — new cases; the `42501` case at `:194-196` now expects `values.table`
- Modify: `packages/react/src/ErrorReason.tsx` — `useReasonText` case (`:55-58`)
- Create: `packages/react/src/useLevelWord.ts` — moved from `AccessGrid.ee.tsx:67-77`
- Modify: `packages/react/src/index.ts` — export `useLevelWord`
- Modify: `apps/erp/app/modules/users/ui/components/AccessGrid.ee.tsx` — import `useLevelWord` from `@carbon/react`; delete the local copy
- Modify: `apps/erp/app/modules/users/ui/EmployeeTypes/AccessHolders.ee.tsx` — import `useLevelWord` from `@carbon/react` (it imported the local copy; spec "Autonomous Decisions")
- Copy from (precedent): the `forbidden` and `notApplied` cases in both switches

**Steps:**
1. Add `"needsAccess"` to `FailureReasonCode`.
2. Export `needsAccessReason(pages: readonly string[], level?: GateLevel): FailureReason`. It returns `{ code: "needsAccess", values: { pages: pages.join("|"), ...(level ? { level } : {}) } }`.
3. Export `accessLabel(pageId: string): string`. Use `pageById` and `MODULES` from `@carbon/database/access`. Return `"{Module} › {Page}"`. For a module with no sub pages, return the module label. For an unknown id, return the id.
4. Export `ACCESS_LEVEL_WORD: Record<GateLevel, string>` with `View → "View"`, `Create → "Create"`, `Edit → "Update"`, `Full → "Delete"`. Derive it from `LEVEL_ACTION` (`packages/database/src/access/levels.ts:25-35`).
5. In `reasonText`, add the `needsAccess` case:
   1. Split `values.pages` on `|`.
   2. Map each to `accessLabel`. Join with `" or "`.
   3. With a level: `You need ${labels}: ${ACCESS_LEVEL_WORD[level]}`.
   4. Without a level: `You need access to ${labels}`.
6. In `databaseFields`, also match `/policy for table "([^"]+)"/` and `/permission denied for table "?([^"\s]+)"?/` into `table`.
7. Map `42501` with a table to `reason("forbidden", { table })`. With no table, keep `values: {}`.
8. Move `useLevelWord` into `packages/react/src/useLevelWord.ts`. Keep its Lingui strings. Import `Level` as a type only: `@carbon/database` is a devDependency of `@carbon/react`.
9. In `useReasonText`, add `needsAccess`. Use `accessLabel` for the labels and `useLevelWord` for the level word. Translate the frame with `t`: "You need {labels}: {level}" and "You need access to {labels}". Join labels with a translated " or ".
10. Write tests in `error-reason.test.ts`:
    - one page with a level → `"You need Accounting › Journal Entries: View"`
    - `Edit` → the word `Update`
    - two pages, no level → `"You need access to Items › Parts or Items › Materials"`
    - `new row violates row-level security policy for table "journal"` with code `42501` → `forbidden` with `values.table = "journal"`
    - `permission denied for table journal` → `values.table = "journal"`
11. Check the real labels in `packages/database/src/access/pages/*.ts` before you write the literals.

**Verify:**
```bash
pnpm --filter @carbon/utils exec vitest run src/error-reason.test.ts
# Expected: all tests pass, including the new needsAccess cases
pnpm --filter @carbon/utils typecheck
# Expected: no "error TS" lines
pnpm --filter @carbon/react typecheck
# Expected: no "error TS" lines
```

**Out of scope:** translating registry labels (spec: separate i18n work).

## Task 9: Build `needsAccess` in service functions and `requireAffected`

**Depends on:** Task 8
**Files:**
- Modify: `packages/api/src/service-fn.server.ts` — keep the authored permission (`:510`); `forbidden` (`:389-396`); `ctx.refuse`; `refusalFromDatabase` (`:617-649`); log level (`:546-554`)
- Modify: `packages/api/src/permissions.ts` — pure `needsAccessOf`
- Modify: `packages/api/src/permissions.test.ts`, `packages/api/src/service-fn.server.test.ts`
- Modify: `packages/utils/src/require-affected.ts` and `require-affected.test.ts`
- Copy from (precedent): `ctx.can` (`service-fn.server.ts:291`); `refusalDetail` (`:657-675`)

**Steps:**
1. In `permissions.ts`, export `needsAccessOf(authored: unknown, row?: unknown): FailureReason | null`:
   1. A page gate `{ page: level }` with one key → `needsAccessReason([page], level)`.
   2. A page gate with several keys → name every page whose level the caller lacks. Take the highest level of those. If the caller is unknown, name all pages.
   3. `{ anyOf: [...] }` → its pages, and the level when every entry has the same one.
   4. A row rule → the row's case pages, with the level of the matched case.
   5. `"system"` or `"employee"` → `null`.
2. Give `needsAccessOf` a third argument `held?: (gate) => boolean`, so step 1.2 can test pages one by one.
3. In `defineServiceFn`, keep `definition.permission` as `authored` beside `readGate(definition.permission)`.
4. Change `forbidden(ctx, required, authored)`. Build the reason with `needsAccessOf(authored ?? required, row, ctx.can)`. Put it in `detail`.
5. For a widened one-page View gate, `authored` is the one page. The reason names that page only.
6. Add `refuse(gate: AccessRequirement): CarbonError` to the context. It returns the `forbidden` error with the reason for `gate`. It adds no check.
7. In `refusalFromDatabase`, for SQLSTATE `42501` with a known table: build `needsAccessReason([...ownersOf(table), ...writersOf(table)])` with no level. Dedupe the pages.
8. If the table is unknown, keep the plain `forbidden` reason.
9. Log a database refusal inside a gated function at `error`, not `warning`. Only a `forbidden` one; the refusals the caller can fix stay at `warning`. An RLS refusal with a known table also takes the `needsAccess` text as its message.
10. In `require-affected.ts`, add an optional second argument `target?: { table: string; level: Level }`. When given and the result is empty, return an error whose reason is `needsAccessReason([...ownersOf(table), ...writersOf(table)], level)`. Without it, keep today's `CARBON_NOT_APPLIED`.
11. Write tests:
    - `permissions.test.ts`: one case per shape in step 1, by value.
    - `service-fn.server.test.ts`: a function gated `{ "accounting.journalEntries": "View" }`, called by a user with `production.jobs` View only (not `accounting.paymentTerms`: the widened gate admits it until Task 15), returns `forbidden` whose `detail.reason` is `{ code: "needsAccess", values: { pages: "accounting.journalEntries", level: "View" } }`.
    - `service-fn.server.test.ts`: `ctx.refuse({ "parts.parts": "Create" })` returns the same shape for `parts.parts`.
    - `require-affected.test.ts`: an empty result with `{ table: "journal", level: "Create" }` gives `needsAccess`; without it, `notApplied`.
12. Check the page ids against `packages/database/src/access/pages/*.ts` before you write the literals.

**Verify:**
```bash
pnpm --filter @carbon/api exec vitest run src/permissions.test.ts src/service-fn.server.test.ts
# Expected: all tests pass
pnpm --filter @carbon/utils exec vitest run src/require-affected.test.ts
# Expected: all tests pass
pnpm --filter @carbon/api typecheck
# Expected: no "error TS" lines
```

**Out of scope:** the other 27 `ctx.can` sites and 20 hand-written forbidden refusals. They keep their sentence until the triage pass.

## Task 10: Capture the real PostgREST message for an RLS refusal

**Depends on:** Task 9
**Files:**
- Create: `apps/erp/test/database/rls-refusal-message.test.ts`
- Copy from (precedent): `apps/erp/test/database/fiscal-year-periods.test.ts` (`postgrestTest`, `localApiKeyClient`)

**Steps:**
1. Create a company and an API key whose grants hold no `accounting.journalEntries` and no `accounting.intercompany`.
2. Through `localApiKeyClient(rawKey)`, insert a Draft `journal` row for that company.
3. Assert `error.code === "42501"`.
4. Assert `error.message` contains `for table "journal"`.
5. Pass the error through `describeCause` from `@carbon/utils`. Assert the reason is `forbidden` with `values.table === "journal"`.
6. Use `postgrestTest`, so the test skips with no local PostgREST.

**Verify:**
```bash
pnpm --filter erp exec vitest run test/database/rls-refusal-message.test.ts
# Expected: 1 test passes (or skipped with no local stack; report it as skipped)
```

**Out of scope:** the node-postgres path. The spec asks for the PostgREST message only.

## Task 11: Write the intercompany journal as the system (ENG-359)

**Depends on:** Task 9
**Files:**
- Modify: `apps/erp/app/modules/accounting/accounting.service.ts` — the intercompany building block takes `db: Kysely<KyselyDatabase>` (`:7062-7072`)
- Modify: `apps/erp/app/modules/accounting/accounting.server.ts` — `createIntercompanyTransaction` (`:4097-4113`)
- Modify: `apps/erp/app/routes/x+/accounting+/intercompany.new.tsx` — call `api.accounting.createIntercompanyTransaction` (`:15,46`)
- Create: `apps/erp/test/database/intercompany-create.test.ts`
- Copy from (precedent): `postMemo` (`apps/erp/app/modules/invoicing/invoicing.server.ts:1724-1729`, `invoicing.service.ts:13208-13212`)

**Steps:**
1. Change the building block to take `db` (a transaction handle). Replace each supabase-js write with a Kysely write that carries `companyId`.
2. Take the journal number with `getNextSequence(trx, "journalEntry", companyId)` inside the transaction (`packages/database/src/sequence.ts:20`). Read the real sequence key from `postMemo`.
3. In `createIntercompanyTransaction.run`:
   1. If `input.sourceCompanyId !== ctx.company.id`, return `ctx.error("forbidden", "The source company must be the current company")`.
   2. Refuse with `notFound` unless the target company and both accounts belong to `ctx.company.groupId` (`service.missingIntercompanyRecord`). `refuseUnlessOwned` cannot read `account`: the table has `companyGroupId` and no `companyId` (decided in Task 11, see the spec's Autonomous Decisions).
   3. Run the building block in `ctx.transaction` on `asSystem.pg`.
4. In the route, replace the building block call with `api.accounting.createIntercompanyTransaction`. Use `respond` as the sibling routes do.
5. Do not change `journal`'s `alsoWrittenBy`.
6. Write the database test, calling the real service function through `operationContext` (`apps/erp/test/database/fixtures/local-supabase.ts`):
   - A user with only `accounting.intercompany` Create saves a transaction. Assert one journal row exists and the sequence moved by exactly 1.
   - The same user with `sourceCompanyId` set to another company is refused. Assert the sequence did not move and no journal row exists.

**Verify:**
```bash
pnpm --filter erp exec vitest run test/database/intercompany-create.test.ts
# Expected: 2 tests pass (or skipped with no local stack)
pnpm exec oxlint apps/erp/app/modules/accounting/accounting.server.ts apps/erp/app/modules/accounting/accounting.service.ts apps/erp/app/routes/x+/accounting+/intercompany.new.tsx
# Expected: 0 errors
```

**Out of scope:** other intercompany flows (elimination, settlement).

## Task 12: Add the shared gate constants and the server gates (356, 357, 358, 361, 364)

**Depends on:** Task 9
**Files:**
- Modify: `apps/erp/app/modules/production/production.models.ts` — `productionQuantityEditGate`
- Modify: `apps/erp/app/modules/production/production.server.ts` — `updateProductionQuantity` uses it (`:5585-5605`); delete the "needs accounting update" remark
- Modify: `apps/erp/app/modules/sales/sales.models.ts` — `returnLineEscalateGate`
- Modify: `apps/erp/app/modules/sales/sales.server.ts` — `escalateReturnOrderLine` uses it (`:3181`)
- Modify: `apps/erp/app/modules/items/items.models.ts` — `changeNoticeNewPartGate(type)`, `supplierPartCreateGate(type)`
- Modify: `apps/erp/app/modules/items/items.server.ts` — the change notice function (`:6867-6882`) checks `ctx.can` when `newPart` is sent
- Modify: `apps/erp/app/modules/projects/projects.models.ts` — `missingTimeReminderGate`
- Modify: `apps/erp/app/modules/projects/projects.server.ts` — `sendMissingTimeReminders` uses it (`:4987`)
- Create: `apps/erp/app/modules/shared/permission-gates.test.ts` — pins the five constants
- Create: `apps/erp/test/database/change-notice-new-part-gate.test.ts`
- Copy from (precedent): `accountingActivationGate` (`apps/erp/app/modules/accounting/accounting.models.ts:1286-1289`)

**Steps:**
1. Export each constant as a literal, as `accountingActivationGate` is, so the MCP manifest can read it:
   - `productionQuantityEditGate = { "production.jobs": "Edit" } as const`
   - `returnLineEscalateGate = { "sales.returns": "Edit", "quality.issues": "Create" } as const`
   - `changeNoticeNewPartGate = (type: ItemType) => ({ [ITEM_TYPE_PAGES[type]]: "Create" }) as const`
   - `supplierPartCreateGate = (type: ItemType) => ({ [ITEM_TYPE_PAGES[type]]: "Create" }) as const`
   - `missingTimeReminderGate = { "projects.reports": "View", "people.employees": "Edit" } as const`
2. Set `permission: productionQuantityEditGate` on `updateProductionQuantity`. Remove `accounting.reporting`.
3. Set `permission: returnLineEscalateGate` on `escalateReturnOrderLine`.
4. Set `permission: missingTimeReminderGate` on `sendMissingTimeReminders`.
5. In the change notice function's `run`, when `input.newPart` is sent and before any write: if `!ctx.can(changeNoticeNewPartGate(input.newPart.itemType))`, return `ctx.refuse(changeNoticeNewPartGate(input.newPart.itemType))`. (The field is `itemType`, `Part` or `Tool`; spec "Autonomous Decisions".)
6. Read the real input field names before you write step 5.
7. Leave the supplier part server check as it is (`items.server.ts:937`). Make it read `supplierPartCreateGate(type)` if it builds the same gate inline.
8. If the MCP manifest generator cannot read a function-valued gate, keep the function constants out of `permission:` and use them in `run` and the UI only. Record it.
9. In `permission-gates.test.ts`, write one `it.each` table that pins the value of each constant. Use `ITEM_TYPE_PAGES` literals for `Part` and `Material`.
10. In `change-notice-new-part-gate.test.ts`, call the real function as a user with `parts.changeNotices` Create:
    - with no Parts page and `newPart.type = "Part"`: refused, `detail.reason.values.pages === "parts.parts"`, `level === "Create"`
    - with `parts.tools` Create and `newPart.itemType = "Tool"`: the item is created (the input takes only `Part` or `Tool`; spec "Autonomous Decisions")
11. Check the real page ids in `packages/database/src/access/pages/parts.ts` before you write the literals.

**Verify:**
```bash
pnpm --filter erp exec vitest run app/modules/shared/permission-gates.test.ts
# Expected: all cases pass
pnpm --filter erp exec vitest run test/database/change-notice-new-part-gate.test.ts
# Expected: 2 tests pass (or skipped with no local stack)
```

**Out of scope:** gate constants for any other action (spec: these cases only).

## Task 13: Make the five buttons read the shared gate constants

**Depends on:** Task 12
**Files:**
- Modify: `apps/erp/app/modules/production/ui/Jobs/ProductionQuantitiesTable.tsx` — menu at `:201` reads `productionQuantityEditGate`
- Modify: `apps/erp/app/modules/sales/ui/SalesReturnOrders/SalesReturnOrderExplorer.tsx` — Scrap and Rework at `:495` read `returnLineEscalateGate`
- Modify: `apps/erp/app/modules/items/ui/ChangeNotice/AffectedItemForm.tsx` — the New Part option of the change-type select reads `changeNoticeNewPartGate("Part")` (the option is not in `lock-ui.tsx`; spec "Autonomous Decisions")
- Modify: `apps/erp/app/routes/x+/supplier+/$supplierId.parts.new.tsx` — stop passing `type="Part"` (`:88`)
- Modify: `apps/erp/app/modules/items/ui/Item/SupplierPartForm.tsx` — Save reads `supplierPartCreateGate(type)` of the picked item (`:210-211`)
- Modify: `apps/erp/app/routes/x+/projects+/reports.missing-time.tsx` — Remind at `:346` reads `missingTimeReminderGate`
- Copy from (precedent): `apps/erp/app/modules/accounting/ui/Activation/TrialBalanceEditor.tsx:96` (`permissions.has(accountingActivationGate("Edit"))`)

**Steps:**
1. In each file, import the constant from its `{module}.models.ts`.
2. Replace the inline check with `permissions.has(<constant>)`.
3. Hide a menu option the user cannot use. Disable the supplier part Save button when the picked item's gate fails.
4. In `SupplierPartForm.tsx`, read the item type from the picked item, not from a prop.
5. If the New Part option lives where the item type is not known yet, read the type from the form's type field. Record it.

**Verify:**
```bash
pnpm exec oxlint apps/erp/app/modules/production/ui/Jobs/ProductionQuantitiesTable.tsx apps/erp/app/modules/sales/ui/SalesReturnOrders/SalesReturnOrderExplorer.tsx apps/erp/app/modules/items/ui/ChangeNotice/lock-ui.tsx apps/erp/app/modules/items/ui/Item/SupplierPartForm.tsx apps/erp/app/routes/x+/projects+/reports.missing-time.tsx 'apps/erp/app/routes/x+/supplier+/$supplierId.parts.new.tsx'
# Expected: 0 errors
grep -rn "accounting.reporting" apps/erp/app/modules/production/ui/Jobs/ProductionQuantitiesTable.tsx | wc -l
# Expected: 0
```

**Out of scope:** any other button whose gate differs from its server (triage pass).

---

## Task 14: Refuse ERP loaders with an in-place 403 and fix the auth log

**Depends on:** Task 8
**Files:**
- Modify: `packages/auth/src/services/session-access.ts` — pure `refusalOutcome` and `routeRefusalReason`; `staysOnForm` moves here
- Modify: `packages/auth/src/services/session-access.test.ts` — also takes the `staysOnForm` tests
- Modify: `packages/api/src/carbon.server.ts` — imports `staysOnForm` from `@carbon/auth/auth.server`
- Delete: `packages/api/src/stay-on-form.ts`, `packages/api/src/stay-on-form.test.ts` (spec Autonomous Decisions)
- Modify: `packages/auth/src/services/auth.server.ts` — the refusal at `:409-419`; `registerLoaderRefusal`
- Modify: `apps/erp/app/modules/carbon.server.ts` — call `registerLoaderRefusal("in-place")`
- Modify: `apps/erp/app/routes/x+/_layout.tsx` — `export { RouteErrorBoundary as ErrorBoundary }`
- Copy from (precedent): `registerApi` (`auth.server.ts:475`, called in `packages/api/src/carbon.server.ts:40`); any ERP module `_layout.tsx` that exports `RouteErrorBoundary`; `staysOnForm` (`packages/api/src/stay-on-form.ts:14-23`)

**Steps:**
1. Before you change MES behavior, read 5 MES routes that call `authorize(request, <page gate>)` in a loader. Note what the redirect to `/x` does today. Record it in the run log.
2. In `session-access.ts`, export `refusalOutcome(input: { method: string; staysOnForm: boolean; inPlace: boolean }): "in-place-403" | "stay-on-form" | "redirect"` (spec Autonomous Decisions):
   1. If `inPlace` and the method is `GET` or `HEAD`, return `"in-place-403"`.
   2. If `staysOnForm`, return `"stay-on-form"`.
   3. Else return `"redirect"`.
3. Build the reason in `requirePermissions`:
   1. If the console terminal account was refused on `{}`, keep the plain `forbidden` reason.
   2. Else build `needsAccessReason` from the route `gate` (Task 8) with `routeRefusalReason` in `session-access.ts`. Auth cannot import `needsAccessOf` from `@carbon/api` (spec Autonomous Decisions).
4. On `"in-place-403"`, `throw data({ message: reasonText(reason), reason }, { status: 403 })`.
5. On `"stay-on-form"`, throw a redirect to the path and search of the `Referer` (the action's own page), with the `needsAccess` reason in the flash. `authorize` can only throw, and a thrown non-redirect replaces the page with the boundary (spec Autonomous Decisions).
6. On `"redirect"`, keep today's redirect to `/x`. Pass `error({ reason }, "Access Denied")`, not `{ myClaims, gate }`.
7. Export `registerLoaderRefusal(mode: "in-place" | "redirect")`. The default is `"redirect"`, so MES keeps today's behavior.
8. Call `registerLoaderRefusal("in-place")` in `apps/erp/app/modules/carbon.server.ts`.
9. Leave `result.ts` as it is. Step 6 passes `{ reason }`, so no claims reach the log. The auth log line keeps the gate (`auth.server.ts:396-408`) (spec Autonomous Decisions).
10. Export `RouteErrorBoundary` as `ErrorBoundary` from `apps/erp/app/routes/x+/_layout.tsx`. Task 40 wraps it to show the terminal page on a console terminal.
11. Write `session-access.test.ts` cases: a GET with `inPlace` → `"in-place-403"`; a POST that stays on the form → `"stay-on-form"`; a GET with `inPlace: false` (MES) → `"redirect"`.
12. Read `.ai/lessons.md` "A flash on a fetcher's redirect back to the same page is never shown". Task 42 checks acceptance criterion A13 in the browser with a navigating form and with a fetcher. If the fetcher loses the toast, add a lesson and list it for the triage pass. Do not throw a 403 from an action.

**Verify:**
```bash
pnpm --filter @carbon/auth exec vitest run src/services/session-access.test.ts
# Expected: all tests pass, including the three refusalOutcome cases
pnpm --filter @carbon/auth typecheck
# Expected: no "error TS" lines
grep -n "myClaims" packages/auth/src/services/auth.server.ts | grep -c "error("
# Expected: 0
```

**Out of scope:** MES in-place 403 (MES keeps the redirect). The console terminal refusal sentence.

---

## Task 15: Add the `exactReads` page flag

**Depends on:** none
**Files:**
- Modify: `packages/database/src/access/registry.ts` — `Page.exactReads?: true` (`:49-73`); `readPages` (`:356-365`)
- Modify: `packages/database/src/access/pages/accounting.ts` — `journalEntries`, `bankAccounts`
- Modify: `packages/database/src/access/pages/people.ts` — `timecards`, `payrollTotals`
- Modify: `packages/database/src/access/registry.test.ts`
- Copy from (precedent): `privateReads` handling in `readPages` (`registry.ts:363-365`)

**Steps:**
1. Add `exactReads?: true` to `Page`, with a one-line comment: service-function reads check this page only; RLS stays module-wide.
2. Set `exactReads: true` on `accounting.journalEntries`, `accounting.bankAccounts`, `people.timecards` and `people.payrollTotals`.
3. In `readPages`, treat `exactReads` as `privateReads` is treated: return the page plus its cross-module readers.
4. Leave `readAccessOf` and `tableReadGate` unchanged.
5. Write `registry.test.ts` cases:
   - `readPages("accounting.journalEntries")` does not contain `accounting.paymentTerms`.
   - `readPages("accounting.paymentTerms")` still contains other accounting pages.
   - `tableReadGate("journal")` is the same as before (module-wide).

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/access/registry.test.ts
# Expected: all tests pass
pnpm --filter @carbon/database typecheck
# Expected: no "error TS" lines
```

**Out of scope:** `privateReads` on these tables, and any RLS change (spec non-goals).

## Task 16: Re-gate the callers of the four exact pages

**Depends on:** Task 15
**Files:**
- Modify: `apps/erp/app/modules/accounting/accounting.server.ts` — `getPeriodRunRelatedItems` (`:4700`), `getAccountLedger` (`:2241`), `getDimensionPivotLines` (`:2610`), `getAccountingSyncTieOutCell` (`:5005`)
- Modify: `apps/erp/app/modules/people/people.server.ts` — `getTimeCardEntries` (`:1155`), `clockInPerson` and `clockOutPerson` (`:162-196`), `getOpenClockEntry` (`:1112`)
- Modify: `apps/erp/app/routes/x+/accounting+/sync-tieout.$cellId.tsx` — the route gate needs both pages (`:70`)
- Create: `apps/erp/test/database/exact-reads.test.ts`
- Modify: `apps/erp/test/mcp-tool-permissions.test.ts` — the two bank account read pins (spec "Autonomous Decisions", Task 16)
- Copy from (precedent): an existing `anyOf([...], "View")` gate in `accounting.server.ts`

**Steps:**
1. Set these gates:

| Function | Gate |
|---|---|
| `getPeriodRunRelatedItems` | `anyOf(["accounting.depreciation", "accounting.revenueRecognition", "accounting.leases"], "View")` |
| `getTimeCardEntries` | `anyOf(["people.employees", "people.timecards"], "View")` |
| `getOpenClockEntry` | `anyOf(["people.employees", "people.timecards"], "View")` |
| `clockInPerson`, `clockOutPerson` | `{ "people.timecards": "View" }` (now exact) |
| `getAccountLedger` | its gate plus `"accounting.journalEntries": "View"` |
| `getDimensionPivotLines` | its gate plus `"accounting.journalEntries": "View"` |
| `getAccountingSyncTieOutCell` | its gate plus `"accounting.journalEntries": "View"` |

2. Read the real `anyOf` helper name and import before you write the gates.
3. Make the `sync-tieout.$cellId.tsx` route gate ask for both pages.
4. Leave `getLeaseRelatedDocuments` as it is.
5. Write the database test, as real users: real `permission` rows read back through `get_claims`. A refusal calls the function. A pass checks the gate with `refusalOf(ctx, fn.permission, input)`.
   - Payment Terms View only: `getJournalEntries` and `getJournalEntry` are refused with `needsAccess` naming `accounting.journalEntries` and `View`.
   - Payment Terms View only: the payment terms list function still passes.
   - Depreciation View only: `getPeriodRunRelatedItems` passes.
   - Employees View only: `getTimeCardEntries` passes; `clockInPerson` is refused.
   - Chart of Accounts View only: `getAccountLedger` is refused. With Journal Entries View too, it passes.
6. Check every page id against `packages/database/src/access/pages/*.ts`.

**Verify:**
```bash
pnpm --filter erp exec vitest run test/database/exact-reads.test.ts
# Expected: all tests pass (or skipped with no local stack)
pnpm exec oxlint apps/erp/app/modules/accounting/accounting.server.ts apps/erp/app/modules/people/people.server.ts
# Expected: 0 errors
```

**Out of scope:** a later compute tool on these pages. It needs a two-page gate or `anyOf`.

## Task 17: Show the exact pages in the MCP text, the access grid and the Timecard tab

**Depends on:** Task 16
**Files:**
- Modify: `apps/erp/app/routes/api+/mcp+/lib/manifest.ts` — setup text at `:143`
- Modify: `apps/erp/app/modules/users/ui/components/AccessGrid.ee.tsx` — one line under the four exact pages
- Modify: `apps/erp/app/routes/x+/person+/$personId.timecard.tsx` — hide the clock buttons without `people.timecards` View (`:131`)
- Copy from (precedent): the existing page notes in `AccessGrid.ee.tsx` (`:412`, `:498`); the existing `permissions.has` checks in `$personId.timecard.tsx`

**Steps:**
1. Add to the MCP setup text: "The record tools of Journal Entries, Bank Accounts, Timecards and Payroll Totals check that exact page. The database checks the module."
2. In the access grid, under a row whose page has `exactReads`, show: "None hides these records in the app, API, MCP and search." Wrap it with `t`.
3. On the person Timecard tab, show the clock buttons only when `permissions.has({ "people.timecards": "View" })`.

**Verify:**
```bash
pnpm exec oxlint apps/erp/app/routes/api+/mcp+/lib/manifest.ts apps/erp/app/modules/users/ui/components/AccessGrid.ee.tsx 'apps/erp/app/routes/x+/person+/$personId.timecard.tsx'
# Expected: 0 errors
```

**Out of scope:** the MCP digest regeneration (Task 42).

## Task 18: Filter search results by the page each result opens

**Depends on:** Task 15
**Files:**
- Modify: `apps/erp/app/routes/api+/search.server.ts` — `searchableTypes` and row filter (`:12-45`)
- Modify: the search route that calls `search_company_index` (find it with `grep -rln "search_company_index" apps/erp/app/routes/api+`)
- Modify: `apps/erp/app/routes/api+/search.test.ts`
- Copy from (precedent): `pageOfUrl`, `pageOfRow`, `ITEM_PAGES` (`packages/database/src/access/registry.ts:177,446,458`); `holdsGate` (`resolve.ts:400`)

**Steps:**
1. In `searchableTypes`, keep an entity type when the person can open at least one of its pages. Get its pages from `pageOfUrl` of the link pattern, or `ITEM_PAGES` for items. Stop using `tableReadGate`.
2. Export `visibleSearchRows(rows, permissions, companyId)`. Keep a row when `holdsGate(permissions, { [page]: "View" }, companyId)` passes.
3. Get `page` from `pageOfUrl(row.link)`. For an item, use `pageOfRow` on the item type. The item type is the row's first tag.
4. Drop a row whose link maps to no page.
5. Ask `search_company_index` for 40 rows. Return at most 20 after the filter.
6. Update `search.test.ts`:
   - employees follow `people.employees`, not Users
   - purchase orders and sales orders follow their own pages, not their readers
   - Price Lists View only: no customer row for "Acme Fixtures"; Customers View: the row stays
   - Materials View only: a material row stays, a part row with the same name goes
   - a Fixture item row with no page is dropped

**Verify:**
```bash
pnpm --filter erp exec vitest run app/routes/api+/search.test.ts
# Expected: all tests pass
```

**Out of scope:** any SQL change to `search_company_index`.

## Task 19: Gate the six picker routes on the table read rule

**Depends on:** Task 6
**Files:**
- Modify: `apps/erp/app/routes/api+/sales.customers.ts` — `tableReadGate("customer")`
- Modify: `apps/erp/app/routes/api+/sales.customer-contacts.$customerId.ts` — `tableReadGate("customerContact")`
- Modify: `apps/erp/app/routes/api+/sales.customer-locations.$customerId.ts` — `tableReadGate("customerLocation")`
- Modify: `apps/erp/app/routes/api+/purchasing.suppliers.ts` — `tableReadGate("supplier")`
- Modify: `apps/erp/app/routes/api+/purchasing.supplier-contacts.$supplierId.ts` — `tableReadGate("supplierContact")`
- Modify: `apps/erp/app/routes/api+/purchasing.supplier-locations.$supplierId.ts` — `tableReadGate("supplierLocation")`
- Copy from (precedent): any ERP route that already calls `authorize(request, tableReadGate("…"))` (find it with `grep -rln "tableReadGate(" apps/erp/app/routes`)

**Steps:**
1. In each file, replace the loader's gate with the `tableReadGate` call in the list above. Pass its `.anyOf` list: `authorize` takes a `Gate`, not an `AnyOfGate`.
2. Leave `apps/erp/app/routes/api+/accounting.payment-terms.ts` unchanged. Task 5's readers fix it.
3. If no route uses `tableReadGate` today, import it from `@carbon/database/access`. Record the precedent you used.

**Verify:**
```bash
grep -l "tableReadGate" apps/erp/app/routes/api+/sales.customers.ts 'apps/erp/app/routes/api+/sales.customer-contacts.$customerId.ts' 'apps/erp/app/routes/api+/sales.customer-locations.$customerId.ts' apps/erp/app/routes/api+/purchasing.suppliers.ts 'apps/erp/app/routes/api+/purchasing.supplier-contacts.$supplierId.ts' 'apps/erp/app/routes/api+/purchasing.supplier-locations.$supplierId.ts' | wc -l
# Expected: 6
```

**Out of scope:** the other picker routes.

## Task 20: Read printer routes as the system in the ERP shell

**Depends on:** Task 6
**Files:**
- Modify: `apps/erp/app/routes/x+/_layout.tsx` — `printerRoutes` from `getPrinterRoutes(serviceRole, companyId)` (`:257`, `:387`)
- Modify: the `getAppShell` type that names `printerRoutes` (find it with `grep -rn "printerRoutes" apps/erp/app/modules`)
- Copy from (precedent): `apps/mes/app/routes/x+/_layout.tsx:178,219` (`getPrinterRoutes(serviceRole, companyId)`)

**Steps:**
1. Import `getPrinterRoutes` from `@carbon/printing` and `getCarbonServiceRole` as the MES layout does.
2. Read printer routes with `getPrinterRoutes(getCarbonServiceRole(), companyId)`. Scope by `companyId`.
3. Read its `{ error }`. On an error, log it and return `[]`, as the shell does for its other optional reads.
4. Remove `printerRoutes` from the app shell type and its reader.
5. Leave `x+/settings+/printing.tsx` on the caller's client. Settings › Printing is now "manage printers" only.

**Verify:**
```bash
grep -n "getPrinterRoutes" apps/erp/app/routes/x+/_layout.tsx | wc -l
# Expected: 2 (the import and the call)
pnpm exec oxlint apps/erp/app/routes/x+/_layout.tsx
# Expected: 0 errors
```

**Out of scope:** an own Printing module (spec: no).

---

## Task 21: Expand bulk edit module rows into page rows

**Depends on:** none
**Files:**
- Modify: `packages/ee/src/permission-grants.ts` — `bulkEditGrants` (`:108-151`)
- Modify: `packages/ee/src/permission-grants.test.ts`
- Copy from (precedent): `pagesOf` (`packages/database/src/access/registry.ts:160`), `clampLevel`, `overrideSubject` (`permission-grants.ts:82-98`)

**Steps:**
1. In `bulkEditGrants`, expand each chosen module row into one row per page with `pagesOf(moduleId)`. A module with no sub pages keeps its one row.
2. For each page row, compute `base`: the role's level alone. Drop the person's own setting on that page and on its module.
3. For `update`, set `clampLevel(page, chosen)`.
4. For `add`, set the higher of today's effective level on that page and `clampLevel(page, chosen)`.
5. If the level equals `base`, store no row.
6. Drop the person's module own setting for every module the bulk touched.
   - Keep its level as a page row on each page of that module the bulk did not choose, where it differs from the role (spec, Autonomous Decisions).
   - A module that is its own page (`documents`) keeps its one module row.
   - A page row chosen with its module wins: expand module rows first.
7. Keep the function pure: inputs `{ own, role, admin, grants, addOnly }`, output `GrantInput[]`. Read its current signature first, and update every caller. The input was `chosen`; `updatePermissions` now passes `grants: chosen`.
8. Write tests by value:
   - Add Sales: Edit; role holds Sales › Quotes: Full and the Sales module at View → Quotes stays Full; every other Sales page gets Edit; no Sales module row.
   - Update Sales: View on a person with a Sales module own row at Edit → page rows at View only where the role differs; no module row.
   - A level equal to the role stores nothing.

**Verify:**
```bash
pnpm --filter @carbon/ee exec vitest run src/permission-grants.test.ts
# Expected: all tests pass
```

**Out of scope:** the grid change (Task 26).

## Task 22: Evaluate the bulk merge inside the `writeAccessGrants` transaction

**Depends on:** Task 21
**Files:**
- Modify: `packages/ee/src/permissions.server.ts` — `writeAccessGrants` `change.merge` (`:352-548`); return `changed`; `updatePermissions` (`:605-672`)
- Modify: `apps/erp/test/database/ee/access-grants.ee.test.ts`
- Copy from (precedent): `readGrants` and `grantChanges` (`permissions.server.ts:153-175`)

**Steps:**
1. Add `change: { merge: (own: StoredGrant[], role: StoredGrant[], admin: boolean) => GrantInput[] }` to the change union. Refuse `merge` with `validation` for a role or a key (spec, Autonomous Decisions).
2. Evaluate `merge` inside `writeInTransaction`, after `ownedSubject`. Read `own` and `role` with `readGrants(tx, …)` on the person and their role.
3. Write the merged rows with `replaceGrants`.
4. Return `changed: boolean` from `grantChanges(before, after)`, also true after a type move. Add it to the success result type.
5. Change `updatePermissions` to pass `merge: (own, role, admin) => bulkEditGrants({ own, role, admin, grants, addOnly })`. Delete its reads outside the transaction. It returns `BulkPermissionResult`: `changed` on success, the refusal `code` on failure.
6. Write a database test: a single-person save that commits after the bulk read is kept.
   1. Hold the person row lock on a second connection.
   2. Start the bulk `updatePermissions`.
   3. Commit a single-person save from the second connection, then release.
   4. Assert the single-person row is in the final grants.
   5. Use `backendPid` and `waitUntilBlocked` (`apps/erp/test/database/fixtures/row-lock-race.ts`). `raceBehindRowLock` takes only a `trackedEntity` row, and its holder cannot write (spec, Autonomous Decisions).
7. Note: until Task 28 adds `.forUpdate()` to `ownedSubject`, this test fails. Write it now. Expect it red until Task 28. Record that in the run log.

**Verify:**
```bash
pnpm --filter @carbon/ee typecheck
# Expected: no "error TS" lines
pnpm --filter erp exec vitest run test/database/ee/access-grants.ee.test.ts
# Expected: existing tests pass; the new lock test fails until Task 28 (or all skipped with no local stack)
```

**Out of scope:** the version check (Task 28). Bulk sends no version.

## Task 23: Run bulk permissions through the bulk job and report counts

**Depends on:** Task 22
**Files:**
- Modify: `apps/erp/app/utils/table-jobs.server.ts` — `users.permissions.run` (`:513-540`); always background (`:776-787`)
- Modify: `apps/erp/app/routes/x+/users+/bulk-edit-permissions.tsx` — the selected-users path calls `startBackgroundBulkAction` with explicit `ids`
- Modify: `packages/jobs/src/inngest/functions/tasks/update-permissions.ts` — comment: kept one release for queued events
- Copy from (precedent): another `BULK_ACTIONS` entry that returns `{ done, skipped, failed, problemLines }`; the notify step in `packages/jobs/src/inngest/functions/tasks/table-bulk-action.ts:211-227`

**Steps:**
1. In `users.permissions.run`, call `updatePermissions` for each allowed id directly. Each call runs in its own transaction.
2. Count `done` when `changed` is true.
3. Count `skipped` when nothing changed, or when the write is refused with a reason. Add a problem line naming the person and the reason.
4. Count `failed` for an `internal` error.
5. Return `{ done, skipped, failed, problemLines }`.
6. Delete the `queuePermissionUpdates` call from this path.
7. Make `users.permissions` always take the background path in `startBackgroundBulkAction`, with an `alwaysInBackground` field on `BulkActionDefinition`.
8. In `bulk-edit-permissions.tsx`, send the selected ids through `startBackgroundBulkAction`. Answer that path with `respond(...).redirect`, because it posts as a navigating form.
9. Keep the `carbon/update-permissions` consumer. Do not delete it.
10. If `problemLines` does not exist in the bulk result type, add it to the shared result type and to the notify step. Record it.

**Verify:**
```bash
pnpm exec oxlint apps/erp/app/utils/table-jobs.server.ts apps/erp/app/routes/x+/users+/bulk-edit-permissions.tsx
# Expected: 0 errors
pnpm --filter @carbon/jobs exec vitest run src/inngest/functions/tasks
# Expected: all tests pass
```

**Out of scope:** removing `carbon/update-permissions` (next release).

## Task 24: Bump the claims cache key salt

**Depends on:** none
**Files:**
- Modify: `packages/auth/src/services/users.server.ts` — `CLAIMS_CACHE_EPOCH` in `getPermissionCacheKey` (`:34-36`)
- Modify: `packages/auth/src/services/users-claims-cache.test.ts`

**Steps:**
1. Add `const CLAIMS_CACHE_EPOCH = "2026-11-30";` with a one-line comment: bump it when a migration changes grants, because a migration cannot reach Redis.
2. Put it in the key returned by `getPermissionCacheKey`.
3. Add a test: the key for a user contains the epoch, so a key written before the bump is never read.

**Verify:**
```bash
pnpm --filter @carbon/auth exec vitest run src/services/users-claims-cache.test.ts
# Expected: all tests pass
```

**Out of scope:** any other cache key.

## Task 25: Count and reset own settings per role

**Depends on:** Task 23
**Files:**
- Modify: `apps/erp/app/modules/users/users.service.ts` — `readRoleOverrideCounts(db, companyId)`, `readRoleOverridePeople(db, companyId, employeeTypeId)`
- Modify: `apps/erp/app/modules/users/users.server.ts` — `getRoleOverrideCounts`, `getRoleOverridePeople` with `ACCESS_READER_GATE`
- Modify: `apps/erp/app/utils/table-jobs.server.ts` — new bulk action `users.resetToRole`
- Modify: `apps/erp/app/modules/users/users.models.ts` — input validators
- Create: `apps/erp/test/database/ee/role-override-counts.ee.test.ts`
- Copy from (precedent): `ACCESS_READER_GATE` (`packages/ee/src/permission-grants.ts:237-239`); the `users.permissions` bulk action

**Steps:**
1. Write `readRoleOverrideCounts(db, companyId): Promise<Record<string, number>>`. Use one query:

```sql
SELECT e."employeeTypeId", count(DISTINCT p."userId") AS people
FROM permission p
JOIN employee e ON e.id = p."userId" AND e."companyId" = p."companyId"
JOIN "userToCompany" utc ON utc."userId" = e.id AND utc."companyId" = e."companyId" AND utc.role = 'employee'
JOIN "user" u ON u.id = e.id AND u.active
WHERE p."companyId" = $1 AND p."userId" IS NOT NULL AND e.active
GROUP BY e."employeeTypeId";
```

2. Write `readRoleOverridePeople(db, companyId, employeeTypeId)`. It returns `{ userId, name, avatarUrl }` for the same active members of one role.
3. Expose both as service functions gated `ACCESS_READER_GATE`.
4. Add the bulk action `users.resetToRole`:
   1. Its params are `{ employeeTypeId, ip? }`. Its ids are the role's people from step 2. The run keeps only the ids that step 2 still returns, and skips the rest (spec, Autonomous Decisions, Task 25).
   2. Each person runs one `writeAccessGrants` with `change: { set: [] }` and audit reason `role-reset`. The actor is the starting user, from their fresh claims.
   3. It returns `{ done, skipped, failed, problemLines }` as Task 23 does.
   4. Its gate is the gate of `bulkUpdatePermissions`. It has no plan `feature` (spec, Autonomous Decisions, Task 25).
5. Write the database test: a role with 3 active members, 2 with own settings → count 2. Reset through `tableJobHandlers.runBulkAction` → count 0. A deactivated member with own settings is not counted.

**Verify:**
```bash
pnpm --filter erp exec vitest run test/database/ee/role-override-counts.ee.test.ts
# Expected: all tests pass (or skipped with no local stack)
pnpm exec oxlint apps/erp/app/modules/users/users.service.ts apps/erp/app/modules/users/users.server.ts apps/erp/app/utils/table-jobs.server.ts
# Expected: 0 errors
```

**Out of scope:** making own settings lose to the role (ENG-336 stays partly fixed, by design).

## Task 26: Show own settings on the role page and use page rows in the bulk grid

**Depends on:** Task 25
**Files:**
- Modify: `apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx` — load the count
- Modify: `apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypeForm.ee.tsx` — count line, reset button, copy at `:98-102`
- Modify: `apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypesTable.ee.tsx` — count column
- Modify: `apps/erp/app/routes/x+/users+/employee-types.tsx` — load the counts for the table
- Create: `apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.overrides.tsx` — the list of people
- Modify: `apps/erp/app/modules/users/ui/components/AccessGrid.ee.tsx` — `setModule` takes the per-row branch in bulk mode (`:221-237`)
- Modify: `apps/erp/app/utils/path.ts` — `path.to.employeeTypeOverrides(id)` (spec, Autonomous Decisions, Task 26)
- Copy from (precedent): `apps/erp/app/routes/x+/users+/operators.reset-pin.$operatorId.tsx` (modal route); `apps/erp/app/modules/users/ui/EmployeeTypes/AccessHolders.ee.tsx` (person rows with avatars); an existing `ConfirmDelete`-style confirm modal in `apps/erp/app/modules/users/ui`

**Steps:**
1. In the role loader, call `api.users.getRoleOverrideCounts`. Read its error. Return this role's count.
2. Above the grid, show `<Plural>`: "# person has their own settings" / "# people have their own settings". Link it to the overrides route.
3. Change the copy at `EmployeeTypeForm.ee.tsx:98-102` to: "A change reaches everyone with this type on their next request, except N people with their own settings." Link N to the overrides route. Use `<Plural>`.
4. In the overrides route, list the people. Each row links to `path.to.employeeAccount(userId)`. The role route renders `<RecordOutlet />`, so the list opens over the role form.
5. Add one button, "Reset all to role", on the role page beside the count. It opens a `Confirm` outside the role's `ValidatedForm`. On confirm, it posts to the overrides route action, which reads the people again and starts the `users.resetToRole` bulk action (spec, Autonomous Decisions, Task 26).
6. In the types table, add a column with the count per role.
7. In `AccessGrid.ee.tsx`, change `setModule` so bulk mode takes the per-row branch (`inherits || mode.edits === "bulk"`).
8. Hide the count, link and button when the count is 0, and on the Admin role.

**Verify:**
```bash
pnpm exec oxlint apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypeForm.ee.tsx apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypesTable.ee.tsx apps/erp/app/modules/users/ui/components/AccessGrid.ee.tsx 'apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx' 'apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.overrides.tsx' apps/erp/app/routes/x+/users+/employee-types.tsx
# Expected: 0 errors
```

**Out of scope:** the Admin role read-only view (Task 32).

---

## Task 27: Add `lockActiveAdmins` and `accessVersion`

**Depends on:** Task 6
**Files:**
- Modify: `packages/database/src/access/registry.ts` — export `fnv1a` (`:484`)
- Modify: `packages/database/src/access/write.ts` — `lockActiveAdmins`, `accessVersion`
- Create: `packages/database/src/access/write.test.ts` — `accessVersion` cases
- Copy from (precedent): `readGrants` and `replaceGrants` in `write.ts`

**Steps:**
1. Export `fnv1a` from `registry.ts`.
2. In `write.ts`, export:

```ts
export async function lockActiveAdmins(
  tx: KyselyTx,
  companyId: string,
  adminTypeId: string
): Promise<string[]>
```

3. Lock first: select `employee.id` where `companyId = companyId` and `employeeTypeId = adminTypeId`, `orderBy("employee.id")`, `.forUpdate()`. If you join, use `.forUpdate().of("employee")`.
4. Under the lock, return the ids that are active: `employee.active = true`, a `userToCompany` row with `role = 'employee'`, and `user.active = true`.
5. Export `accessVersion(rows: readonly { module: string; page: string | null; level: string }[], extra: string | null): string`:
   1. Keep only `module`, `page` and `level` of each row (spec, Autonomous Decisions, Task 27).
   2. Sort the rows by `module`, then `page` (null first).
   3. Hash `JSON.stringify({ extra, rows })` with `fnv1a`.
6. Write `write.test.ts`:
   - the same rows in a different order give the same version
   - a changed level gives a different version
   - an empty set gives a stable non-empty version
   - a different `extra` gives a different version

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/access/write.test.ts
# Expected: all tests pass
pnpm --filter @carbon/database typecheck
# Expected: no "error TS" lines
```

**Out of scope:** the callers (Tasks 28 and 29).

## Task 28: Add the guards inside `writeAccessGrants` and `saveEmployeeType`

**Depends on:** Tasks 22 and 27
**Files:**
- Modify: `packages/ee/src/permissions.server.ts` — guards 1 to 6 (`:177-207`, `:391-394`, `:452-490`); `AccessWriteError.code` gains `conflict` (`:101`); `saveEmployeeType` (`:555-598`)
- Modify: `apps/erp/app/modules/users/users.service.ts` — `writeEmployeeType` passes `ctx.actor` (`:3423-3437`)
- Modify: `apps/erp/test/database/ee/access-grants.ee.test.ts`
- Copy from (precedent): `adminTypeChangeRefusal` (`permissions.server.ts:287-320`); the `Refusal` throws already in `writeInTransaction`

**Steps:**
1. Guard 1: on a plan without the entitlement, skip `subjectEntitlement` when the subject is a person and the change is `remove`, or a `set` whose rows are a subset of the old ones at the same level. Check the subset inside the transaction, under the lock, against `before` (spec, Autonomous Decisions, Task 28).
2. Guard 2: make `ownedSubject` the first statement inside the transaction. Add `.forUpdate()` to the `employee`, `employeeType` and `apiKey` reads. Select `systemType` and `name` for a role. If the subject is a person on the Admin role and `employeeType` is given, call `lockActiveAdmins` before it (spec, Autonomous Decisions, Task 28).
3. Move `subjectRow?.(tx)` after `ownedSubject` for an existing role. For a new role (insert), keep it first.
4. Guard 3: if the subject is a role with `systemType = 'Admin'`, throw `Refusal("forbidden", "The Admin role always has full access. Create a new role instead.")`. Apply it to `set`, `remove` and `merge`.
5. Guard 4: if `expectedVersion` is given, compute `accessVersion` under the lock. For a person, `extra` is `employeeTypeId`. For a role, `extra` is `name`. On a mismatch, throw `Refusal("conflict", "Someone changed this since you opened it. Reload and try again.")`.
6. Add `expectedVersion?: string` to the `writeAccessGrants` input. Add `conflict` to `AccessWriteError.code`.
7. Guard 5: in the `moveTo` branch, after `adminTypeChangeRefusal`, when the old type is the Admin type: call `lockActiveAdmins`. If the subject is in the list and the list has 1 id, throw `Refusal("forbidden", "This is the last active Admin. Make someone else an Admin first.")`.
8. Guard 6, after `replaceGrants` or `removeGrant`, still in the transaction:
   1. Run it only when the actor is a user, and the write touches the actor's own person, the actor's role, or a move of the actor.
   2. Skip API keys and the system.
   3. Compute the actor's levels on `users.accounts` and `users.employeeTypes` before the write and after it, with `overrideSubject` and `levelOf`.
   4. If either was `Edit` or above before and is below `Edit` after, throw `Refusal("forbidden", "This change removes your own access to manage users.")`.
9. In `saveEmployeeType`, refuse a rename of the Admin role. Guard 3 does it: `writeAccessGrants` runs an existing subject's `subjectRow` after the lock and guard 3 (spec, Autonomous Decisions, Task 28).
10. Pass `actor` from `saveEmployeeType` into `writeAccessGrants`. Make `writeEmployeeType` pass `ctx.actor`. Make `updatePermissions` pass the actor that its claims give.
11. Keep cache clearing and audit after commit.
12. Write database tests in `access-grants.ee.test.ts`:
    - a `set` on the Admin role is refused; a rename of it is refused
    - moving the last active admin off Admin is refused; with a second active admin it passes
    - a non-Admin user with Accounts Edit lowering their own Accounts to View is refused; the same through their role is refused
    - a stale `expectedVersion` is refused as `conflict`; the current one passes
    - an unentitled plan: a `remove` passes; a raise is refused with the entitlement message
13. Run Task 22's lock test again. It must pass now.

**Verify:**
```bash
pnpm --filter @carbon/ee typecheck
# Expected: no "error TS" lines
pnpm --filter erp exec vitest run test/database/ee/access-grants.ee.test.ts
# Expected: all tests pass, including Task 22's lock test (or skipped with no local stack)
```

**Out of scope:** ENG-346 and ENG-349 (triage pass).

## Task 29: Guard deactivation with the last-admin lock

**Depends on:** Task 27
**Files:**
- Modify: `packages/auth/src/services/users.server.ts` — `deactivateAs` employee branch (`:163-180`, `:196-300`)
- Modify: `packages/auth/src/services/deactivate-employee.test.ts`
- Create: `packages/auth/src/services/deactivate-employee.ts` — `lastAdminRefusal`, `withoutCompany` (spec, Autonomous Decisions, Task 29)
- Modify: `packages/auth/package.json`, `pnpm-lock.yaml` — `kysely` dependency for `PostgresDriver`
- Copy from (precedent): `getProcessPool` in `@carbon/database/client`; `getJobDatabaseClient` (`packages/jobs/src/db.ts`); a Kysely transaction in `packages/ee/src/permissions.server.ts` (`db.transaction().execute`)

**Steps:**
1. Get a Kysely handle from `@carbon/database/client` (`getProcessPool`).
2. Move the employee branch's five writes into one Kysely transaction: the `userPermission` update, the `userToCompany` delete, the `employee` update, the `permission` delete and the group `membership` delete.
3. Every Kysely write carries `companyId`.
4. As the first statement, read the company's Admin type id. Then lock the person's `employee` row. If the person is on the Admin type, call `lockActiveAdmins`.
5. If the person is in the list and the list has 1 id, refuse with "This is the last active Admin. Make someone else an Admin first."
6. Return the refusal as the function's error. Do not throw a 500.
7. Leave the customer and supplier branches as they are.
8. Update `deactivate-employee.test.ts` so it tests the decision, not the Supabase calls. If it mocks first-party modules, extract the decision into a pure function and test that.

**Verify:**
```bash
pnpm --filter @carbon/auth exec vitest run src/services/deactivate-employee.test.ts
# Expected: all tests pass
pnpm --filter @carbon/auth typecheck
# Expected: no "error TS" lines
```

**Out of scope:** the customer and supplier deactivation branches.

## Task 30: Prove the last-admin lock with a two-connection test

**Depends on:** Tasks 28 and 29
**Files:**
- Create: `apps/erp/test/database/ee/last-admin-concurrency.ee.test.ts`
- Modify: `packages/checks/guarded-code.json` — register `lockActiveAdmins`, `writeAccessGrants` and `deactivateEmployeeAs` with the test
- Modify: `packages/auth/src/services/users.server.ts` — `deactivateEmployeeAs` locks the Admins first, then the person's row (spec, Autonomous Decisions, Task 30)
- Copy from (precedent): `apps/erp/test/database/period-close-concurrency.test.ts`; `backendPid` (`apps/erp/test/database/fixtures/row-lock-race.ts`)

**Steps:**
0. In `deactivateEmployeeAs`, call `lockActiveAdmins` before the person's row lock. If the person is on Admin and not in the list, call it again.
1. Build a company with exactly 2 active admins.
2. Case 1: start two moves off Admin, one per connection, with the test's `raceBehindAdminRow`. Assert one commits and the other is refused with the last-admin message.
3. Case 2: race a move of admin A against a deactivation of admin B. Assert one commits and the other is refused.
4. Prove the test red: remove the `lockActiveAdmins` call locally. Both commit. Restore it. Record the proof in the run log.
5. Add entries to `guarded-code.json` in the shape of the existing entries.

**Verify:**
```bash
pnpm --filter erp exec vitest run test/database/ee/last-admin-concurrency.ee.test.ts
# Expected: 2 tests pass (or skipped with no local stack)
pnpm --filter @carbon/checks guarded-code
# Expected: exit code 0
```

**Out of scope:** advisory locks (spec: row locks).

## Task 31: Send the version from the editors and refuse a failed role load

**Depends on:** Task 28
**Files:**
- Modify: `apps/erp/app/routes/x+/users+/employees.$employeeId.tsx` — loader returns `version` (`:83-122`)
- Modify: `apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx` — loader returns `version`; redirect on a failed read (`:33-53`)
- Modify: `apps/erp/app/modules/users/users.models.ts` — `employeeValidator`, `employeeTypeValidator` accept `version: z.string().optional()` (`:225-235`)
- Modify: `apps/erp/app/modules/users/ui/Employees/EmployeePermissionsForm.ee.tsx`, `apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypeForm.ee.tsx` — `<Hidden name="version" />`
- Modify: `apps/erp/app/modules/users/users.server.ts` and `users.service.ts` — pass `version` as `expectedVersion`
- Modify: `packages/ee/src/permissions.server.ts` — `saveEmployeeType` passes `expectedVersion` to `writeAccessGrants` (spec, Autonomous Decisions, Task 31)
- Copy from (precedent): the person editor's failed-load redirect (`employees.$employeeId.tsx:95-110`); an existing `<Hidden>` field in `EmployeeTypeForm.ee.tsx`

**Steps:**
1. In both loaders, compute `accessVersion(grants, extra)` from what the page shows. For a person, `extra` is `employeeTypeId`. For a role, `extra` is `name`.
2. Return `version` from both loaders.
3. Add `version: zfd.text(z.string().optional())` to both validators.
4. Add `<Hidden name="version" />` to both forms.
5. Pass `version` through `updateEmployeePermissions`, `updateEmployeeType` and `upsertAccessGrants` as `expectedVersion`. `saveEmployeeType` passes it on to `writeAccessGrants`.
6. In the role loader, delete `grants.data ?? []`. If `grants` or `employeeType` failed, redirect with a flash, as the person editor does.

**Verify:**
```bash
pnpm exec oxlint 'apps/erp/app/routes/x+/users+/employees.$employeeId.tsx' 'apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx' apps/erp/app/modules/users/users.models.ts apps/erp/app/modules/users/users.server.ts apps/erp/app/modules/users/users.service.ts
# Expected: 0 errors
grep -n "grants.data ?? \[\]" 'apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx' | wc -l
# Expected: 0
```

**Out of scope:** a version column (spec: no new column).

## Task 32: Show the Admin role read-only and the remove-only person view

**Depends on:** Task 31
**Files:**
- Modify: `apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypeForm.ee.tsx` — read-only when `systemType = 'Admin'`
- Modify: `apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx` — return `systemType`
- Modify: `apps/erp/app/modules/users/ui/Employees/EmployeePermissionsForm.ee.tsx` — `removeOnly` prop, default `false`
- Modify: `apps/erp/app/routes/x+/users+/employees.$employeeId.tsx` — show the remove-only view instead of the upgrade modal (`:34-37`)
- Copy from (precedent): the "Admin has full access" grid state (`AccessGrid.ee.tsx:114-144`); `EmployeeTypesUpgradeOverlay.ee.tsx` (the plan state today)

**Steps:**
1. If the role is the Admin role (the loader's `isAdmin`, from `systemType`): disable the name input, show the grid's "Admin has full access" state, hide Save.
2. Show the note "Create a new role for different access." Wrap it with `t`.
3. Add `removeOnly?: boolean` to `EmployeePermissionsForm.ee.tsx`, default `false`.
4. With `removeOnly`, list the person's own settings with a remove action each, plus "Reset all to role". Hide every raise or add control.
5. In the person editor route, on a plan without the entitlement, render the form with `removeOnly` instead of the upgrade modal. Delete the upgrade modal. The employee type select is read-only in this view (spec, Autonomous Decisions, Task 32).

**Verify:**
```bash
pnpm exec oxlint apps/erp/app/modules/users/ui/EmployeeTypes/EmployeeTypeForm.ee.tsx apps/erp/app/modules/users/ui/Employees/EmployeePermissionsForm.ee.tsx 'apps/erp/app/routes/x+/users+/employees.$employeeId.tsx' 'apps/erp/app/routes/x+/users+/employee-types.$employeeTypeId.tsx'
# Expected: 0 errors
```

**Out of scope:** the server refusals (Task 28 is the real check).

---

## Task 33: Return the operator's client and refuse unpinned requests

**Depends on:** Task 14 (same function)
**Files:**
- Modify: `packages/auth/src/services/auth.server.ts` — client choice (`:422-426`); `GateOptions.consoleUnpinned` (`:283`)
- Modify: `packages/auth/src/services/session-access.ts` and `session-access.test.ts` — pure `unpinnedRefusal`
- Modify: `apps/mes/app/routes/x+/console.pin-in.tsx`, `console.pin-out.tsx`, `console.toggle.tsx` — opt in
- Modify: `apps/mes/app/middleware/user.ts`, `apps/mes/app/routes/x+/_layout.tsx` — opt in
- Modify: `apps/mes/app/routes/api+/session.heartbeat.ts`, `apps/mes/app/routes/x+/location.tsx` — opt in
- Create: `apps/erp/test/database/console-operator-client.test.ts`
- Copy from (precedent): `oncePerRequest` (`packages/logger/src/context.server.ts:175-188`); `getUserScopedClient` (`packages/auth/src/lib/supabase/client.server.ts:98-121`)

**Steps:**
1. In `requirePermissions`, when `consoleMode && effectiveUserId !== userId`, return `oncePerRequest(\`carbon:operator:${effectiveUserId}\`, () => getUserScopedClient(effectiveUserId))` as `client`.
2. Leave `bypassRls` as it is.
3. Add `consoleUnpinned?: true` to `GateOptions`.
4. In `session-access.ts`, export `unpinnedRefusal(input: { consoleMode: boolean; pinnedIn: boolean; optedIn: boolean }): boolean`. It returns true when console mode is on, nobody is pinned in, and the route did not opt in.
5. In `requirePermissions`, if `unpinnedRefusal` is true, throw a 403 with the plain `forbidden` reason. Never sign out.
6. Opt in with `{ consoleUnpinned: true }`: pin in, pin out, console toggle, the MES `userMiddleware`, `api+/session.heartbeat.ts` and `x+/location.tsx`. The MES shell loader calls no `authorize`, so `userMiddleware` opts in for it (spec Autonomous Decisions).
   - Without `SUPABASE_JWT_SECRET`, `requirePermissions` reads nobody as pinned in (spec Autonomous Decisions).
7. `apps/mes/app/routes/_public+/logout.tsx` calls no `authorize`, so it needs no opt-in.
8. Read the 50 MES route files that use the returned `client` (`grep -rln "client" apps/mes/app/routes | xargs grep -l "await authorize"`). Note any that want the terminal's client on purpose. Record each in the run log.
9. If a file needs the terminal's client, give it `getCarbonServiceRole()` scoped by `companyId`, or stop and re-decide. Record it.
   - Done: `x+/company.switch.$companyId.tsx` refuses in console mode with a 403 (spec Autonomous Decisions).
10. Write `session-access.test.ts` cases for `unpinnedRefusal`: unpinned + not opted in → true; unpinned + opted in → false; pinned → false; not console → false.
11. Write the database test: sign a token with `getUserScopedClient` for a console operator with no `auth.users` row. Through PostgREST, read a row the operator's role may read, and write a `materialRequest` row. Read the anon key and the JWT secret from `.env.local`, and skip when the local stack or the secret is missing (spec Autonomous Decisions).

**Verify:**
```bash
pnpm --filter @carbon/auth exec vitest run src/services/session-access.test.ts
# Expected: all tests pass
pnpm --filter @carbon/auth typecheck
# Expected: no "error TS" lines
pnpm --filter erp exec vitest run test/database/console-operator-client.test.ts
# Expected: passes (or skipped with no local stack or no SUPABASE_JWT_SECRET)
```

**Out of scope:** hiding MES buttons the operator cannot use (spec non-goal).

## Task 34: Require `SUPABASE_JWT_SECRET` for console mode

**Depends on:** Task 33
**Files:**
- Modify: `packages/ee/src/console.server.ts` — `updateConsoleSetting` refuses without the secret (`:147-227`)
- Modify: `apps/erp/app/routes/x+/settings+/people.tsx` — reason beside the Console Mode switch (`:170-174`)
- Modify: `apps/mes/app/routes/x+/console.toggle.tsx` — refuse to switch on without it (`:13-51`)
- Modify: `apps/mes/app/components/UserNav.tsx`, `apps/mes/app/components/MoreSheet.tsx` — show the reason
- Create: `apps/mes/app/components/ConsoleModeUnavailable.tsx`
- Modify: `apps/mes/app/routes/x+/_layout.tsx` — render the blocking screen
- Modify: `packages/env/src/vercel-production.json` — list `SUPABASE_JWT_SECRET` for `mes`
- Copy from (precedent): `apps/erp/app/components/MfaEnrollmentRequired.tsx` (a screen, never a redirect)

**Steps:**
1. In `updateConsoleSetting`, if `consoleEnabled` is true and `SUPABASE_JWT_SECRET` is unset, refuse: "Console mode needs SUPABASE_JWT_SECRET on this server."
2. In the Settings › People loader, return `consoleModeAvailable: Boolean(SUPABASE_JWT_SECRET)`. Beside the switch, show the reason when it is false. Disable the switch.
3. In `console.toggle.tsx`, refuse to switch on without the secret. Return the same message.
4. In the MES avatar menus, show the reason and disable the toggle when the loader says it is unavailable.
5. Build `ConsoleModeUnavailable.tsx` from the precedent. Text: "Console mode is unavailable: the server is missing a setting."
6. In the MES shell, if the terminal is in console mode and the secret is unset, render the blocking screen. Do not redirect. Do not leave console mode.
7. Add `mes` to the `SUPABASE_JWT_SECRET` entry in `vercel-production.json`.
8. Leave `isConsoleModeEnabledForCompany` unchanged.

**Verify:**
```bash
pnpm --filter @carbon/ee typecheck
# Expected: no "error TS" lines
pnpm --filter mes typecheck
# Expected: no "error TS" lines
node -e 'console.log(require("./packages/env/src/vercel-production.json").mes.includes("SUPABASE_JWT_SECRET"))'
# Expected: true (the file holds one list per app; spec Autonomous Decisions)
```

**Out of scope:** setting the secret on the Cloud MES project (a deploy step).

## Task 35: Refuse a pin-in for a non-member and make operator create atomic (ENG-354)

**Depends on:** Task 33
**Files:**
- Modify: `packages/auth/src/services/console-pin.server.ts` — `loadConsolePinIn` requires a `userToCompany` row with role `employee` (`:185-216`)
- Modify: `packages/auth/src/services/console-pin.server.test.ts`
- Modify: `apps/mes/app/routes/x+/console.pin-in.tsx` — message (`:91-106`)
- Modify: `apps/erp/app/modules/users/users.service.ts` — `createConsoleOperator` in one Kysely transaction (`:2050-2136`)
- Modify: `apps/mes/app/routes/x+/console.toggle.tsx` — clear the pin cookie when console mode turns on (`:41-44`)
- Copy from (precedent): the cookie clear on turn-off in `console.toggle.tsx:41-44`

**Steps:**
1. In `loadConsolePinIn`, also require a `userToCompany` row with role `employee`. Without it, return "not pinned".
2. In `console.pin-in.tsx`, make the same check. Show "This person is not set up in this company. Ask an admin." Keep the terminal signed in.
3. Run the four inserts of `createConsoleOperator` in one Kysely transaction. A failed membership insert fails the create and leaves no rows. Every write carries `companyId` where the table has one.
   - The writes leave RLS, so `addConsoleOperator` (`users.server.ts`) refuses unless the caller holds Accounts Edit and Employees Create (spec Autonomous Decisions).
4. In `console.toggle.tsx`, clear the pin cookie when console mode turns on, as it does when it turns off.
5. Add a `console-pin.server.test.ts` case: an operator with no membership row reads as not pinned. Test the pure `pinInStands` (spec Autonomous Decisions).

**Verify:**
```bash
pnpm --filter @carbon/auth exec vitest run src/services/console-pin.server.test.ts
# Expected: all tests pass
pnpm exec oxlint apps/erp/app/modules/users/users.service.ts apps/mes/app/routes/x+/console.pin-in.tsx apps/mes/app/routes/x+/console.toggle.tsx
# Expected: 0 errors
```

**Out of scope:** repairing existing operators without membership (ENG-354 triage).

## Task 36: Post from the MES as the operator (caller mode)

**Depends on:** Task 33
**Files:**
- Modify: `apps/mes/app/routes/x+/adjustment.tsx` — stop passing the service role (`:18,30`)
- Modify: `apps/mes/app/services/inventory.service.ts`, `issue.server.ts`, `quality.server.ts`, `projects.service.ts` — accept and pass the `authorize` client
- Modify: `apps/mes/app/routes/x+/batch.$batchId.complete.tsx`, `service.$jobId.tsx`, `service.$jobId.add-and-issue.tsx`, `dispatch.$dispatchId.item.tsx`, `dispatch.$dispatchId.add-and-issue.tsx`, `trigger-rework.tsx`, `trigger-correction.tsx`, `inspection-lot.$id.disposition.tsx`, `scrap-parts.$operationId.tsx`, `issue-tracked-entity.tsx`, `entity+/$id.convert.tsx`, `entity+/$materialId.$trackedEntityId.scrap.tsx` — pass the `authorize` client to `erpPosting`
- Modify (found by step 1): `apps/mes/app/services/erp.ts` and `erp.test.ts` (`erpPostingAs`, API key client), `complete.server.ts`, `kanban-scan.server.ts`, `traveler.server.ts`, `picking.service.ts`, `maintenance.service.ts`, `service.service.ts` (comments), and the routes `complete.tsx`, `scrap.tsx`, `start.$operationId.tsx`, `end.$operationId.tsx`, `issue.tsx`, `issue-scan.tsx`, `unconsume.tsx`, `traveler.scan.tsx`, `picking.$pickingListId.line.quantity.tsx`, `picking.$pickingListId.tracked.$lineId.tsx`, `service-time.tsx`, `timesheet.tsx`, `inspection-lot.$id.complete-passed.tsx`, and `inspection-disposition.routes.test.ts`
- Copy from (precedent): `apps/mes/app/routes/x+/inspection-lot.$id.verdict.tsx:32-34,90-92` (passes the `authorize` client and `userId`)

**Steps:**
1. List every `erpPosting(` call: `grep -rn "erpPosting(" apps/mes/app`.
2. For each call that passes no client or the service role, pass the `client` from `authorize` and the `userId` from `authorize`.
3. Thread the client through service functions that call `erpPosting` without one.
4. Do not change `postingCredential` (`apps/erp/app/modules/shared/shared.service.ts:19851-19869`).
5. Do not change `erpPosting` itself. Caller mode follows from the client.
6. If a call site has no request (a background task), keep it in system mode. Record it.
   - Done: a posting that follows a write the request already made stays in system mode (spec Autonomous Decisions).
7. A service that posts through an injected `post` gets `erpPostingAs(client)` from the route (spec Autonomous Decisions).
8. An API key's client posts in system mode: `callerAuthorization` treats its `carbon-key` header like the service role (spec Autonomous Decisions).
9. In `inspection-lot.$id.disposition.tsx`, refuse before the lot closes when the operator may not make the postings (spec Autonomous Decisions).

**Verify:**
```bash
pnpm --filter mes typecheck
# Expected: no "error TS" lines
grep -rn "erpPosting(" apps/mes/app | grep -c "getCarbonServiceRole"
# Expected: 0
```

**Out of scope:** the ERP posting gates. They stay as they are (`apps/erp/app/modules/postings.server.ts:66-80`).

## Task 37: Gate the MES-only production actions

**Depends on:** Task 36
**Files:**
- Modify: `packages/api/src/postings.ts` — gate constants beside `triggerReworkPermission` (`:524-526`)
- Modify: `apps/mes/app/routes/x+/adjustment.tsx`, `scrap.tsx`, `complete.tsx`, `finish.tsx`, `rework.tsx`, `record.tsx`, `record.$id.delete.tsx`, `steps.inspection.tsx`, `batch.$batchId.record.tsx` — route gates
- Modify: `apps/mes/app/services/production-event.server.ts` — extend the check at `:87,233` to labor and setup
- Copy from (precedent): `apps/mes/app/routes/x+/trigger-rework.tsx:33-35` (route reads the shared constant)

**Steps:**
1. In `postings.ts`, export one constant per action:

| Constant | Value |
|---|---|
| `inventoryAdjustmentPermission` | `{ "inventory.quantities": "Edit" }` |
| `jobScrapPermission` | `{ "production.jobs": "Edit" }` |
| `jobCompletePermission` | `{ "production.jobs": "Create" }` |
| `jobFinishPermission` | `{ "production.jobs": "Edit" }` |
| `jobStepRecordPermission` | `{ "production.jobs": "Edit" }` |
| `batchRecordPermission` | `{ "production.batches": "Edit" }` |

2. If the ERP inventory adjustment posting builds the same gate inline, make it read `inventoryAdjustmentPermission`.
3. Gate each route action with `authorize(request, <constant>)`:
   - `adjustment.tsx` → `inventoryAdjustmentPermission`
   - `scrap.tsx` → `jobScrapPermission`
   - `complete.tsx` → `jobCompletePermission`
   - `finish.tsx`, `rework.tsx` → `jobFinishPermission`
   - `record.tsx`, `record.$id.delete.tsx`, `steps.inspection.tsx` → `jobStepRecordPermission`
   - `batch.$batchId.record.tsx` → `batchRecordPermission`
4. In `production-event.server.ts`, apply the existing `production.jobs` Create-to-start, Edit-to-end check to labor and setup events too.
   - Done: `x+/start.$operationId.tsx` (the kanban Start card) gates on `production.jobs` Create too. `x+/end-shift.tsx` does not change (spec Autonomous Decisions).
5. A refused MES action shows the reason through the redirect flash from Task 14.

**Verify:**
```bash
pnpm --filter @carbon/api typecheck
# Expected: no "error TS" lines
pnpm --filter mes typecheck
# Expected: no "error TS" lines
```

**Out of scope:** issue and unconsume. They keep `production.jobs` Edit through the ERP posting gate.

## Task 38: Gate the MES picking, maintenance and service actions

**Depends on:** Task 36
**Files:**
- Modify: `packages/api/src/postings.ts` — `pickingPermission`, `maintenancePermission`, `serviceJobCreatePermission`, `serviceJobEditPermission`
- Modify: `apps/mes/app/routes/x+/picking.$pickingListId.line.quantity.tsx`, `picking.$pickingListId.status.tsx`, `picking.$pickingListId.tracked.$lineId.tsx` — route gate
- Modify: `apps/mes/app/routes/x+/maintenance-event.tsx`, `dispatch.new.tsx`, and the `dispatch.$dispatchId.*` actions with no posting gate — route gate
- Modify: `apps/mes/app/routes/x+/service.new.tsx`, `service-time.tsx`, `service.$jobId*.tsx` — route gate
- Copy from (precedent): `apps/mes/app/routes/x+/trigger-rework.tsx:33-35`

**Steps:**
1. In `postings.ts`, export:
   - `pickingPermission = { "inventory.pickingLists": "Edit" }`
   - `maintenancePermission = { "resources.dispatches": "Edit" }`
   - `serviceJobCreatePermission = { "service.jobs": "Create" }`
   - `serviceJobEditPermission = { "service.jobs": "Edit" }`
2. List the real picking route files: `ls apps/mes/app/routes/x+ | grep '^picking\.'`. Gate each action with `pickingPermission`.
3. Gate `maintenance-event.tsx`, `dispatch.new.tsx` and each `dispatch.$dispatchId.*` action with `maintenancePermission`.
4. Gate `service.new.tsx` with `serviceJobCreatePermission`. Gate `service-time.tsx` and each `service.$jobId*.tsx` action with `serviceJobEditPermission`.
5. Leave these ungated: timecard clock in and out, suggestions, location, people override, print, ITAR acknowledge, material request.

**Verify:**
```bash
pnpm --filter mes typecheck
# Expected: no "error TS" lines
grep -rln "pickingPermission" apps/mes/app/routes/x+ | wc -l
# Expected: the number of picking action files listed in step 2
```

**Out of scope:** the material request routes. RLS decides them as the operator.

## Task 39: Add the three default Console Operator grants

**Depends on:** none
**Files:**
- Modify: `packages/ee/src/console-grants.ts` — `CONSOLE_OPERATOR_GRANTS` (`:14-20`)
- Modify: `packages/ee/src/console-grants.test.ts`

**Steps:**
1. Add three page grants at `Edit`: `resources.dispatches`, `service.jobs`, `projects.projects`.
2. Read the existing entries' shape (`module`, `page`, `level`) and copy it.
3. Leave `consoleOperatorWork` unchanged. It writes grants only for a new role or a role with no grants.
4. Add tests: a new role gets the five module grants plus the three page grants; a role with grants gets no write.

**Verify:**
```bash
pnpm --filter @carbon/ee exec vitest run src/console-grants.test.ts
# Expected: all tests pass
```

**Out of scope:** changing existing Console Operator roles.

## Task 40: Confirm console mode in the MES and show a terminal page in the ERP

**Depends on:** Task 34
**Files:**
- Modify: `apps/mes/app/components/UserNav.tsx` (`:133-137`), `apps/mes/app/components/MoreSheet.tsx` (`:396-405`) — confirm before console mode turns on; `ConsoleModeConfirm` lives in `UserNav.tsx`
- Create: `apps/erp/app/components/ConsoleTerminal.tsx`
- Modify: `apps/erp/app/routes/x+/_layout.tsx` — render the terminal page instead of the redirect (`:156-159`)
- Copy from (precedent): an existing MES confirm modal (find it with `grep -rln "ConfirmModal\|<Modal" apps/mes/app/components | head -1`); `apps/erp/app/components/MfaEnrollmentRequired.tsx`

**Steps:**
1. In both MES menus, open a confirm before console mode turns on. Text: "This browser becomes a shared terminal. To leave it, you need your console PIN."
2. Build `ConsoleTerminal.tsx` from `MfaEnrollmentRequired.tsx`. Text: "This browser is a console terminal". Add a Sign out button that posts to the ERP logout route, and an "Open the MES" link.
3. In the ERP shell, when `authSession.console` is set, render `ConsoleTerminal` instead of redirecting to the MES.
4. The shell `ErrorBoundary` also renders `ConsoleTerminal` when the shell data says console terminal: the pages under the shell refuse the terminal (spec Autonomous Decisions).
5. Wrap every string with `t` or `<Trans>`.

**Verify:**
```bash
pnpm exec oxlint apps/mes/app/components/UserNav.tsx apps/mes/app/components/MoreSheet.tsx apps/erp/app/components/ConsoleTerminal.tsx apps/erp/app/routes/x+/_layout.tsx
# Expected: 0 errors
pnpm --filter mes typecheck
# Expected: no "error TS" lines
```

**Out of scope:** any new access through sign out. Sign out only ends the session.

---

## Task 41: Update the rules, AGENTS.md files, docs and the prior spec

**Depends on:** Tasks 1 to 40
**Files:**
- Modify: `.claude/rules/authz-manifest.md` — the cross-page rule; `exactReads`; never widen `alsoWrittenBy` for a side effect
- Modify: `.claude/rules/conventions-services.md` — the cross-page rule; `postMemo` and `updateQualitySettings` precedents; shared gate constants; `needsAccess`; `ctx.refuse`
- Modify: `.claude/rules/authentication-system.md` — operator client; unpinned refusal; in-place 403; `registerLoaderRefusal`
- Modify: `.claude/rules/environment-configuration.md` — `SUPABASE_JWT_SECRET` gates console mode
- Modify: `.claude/rules/concurrency.md` — `lockActiveAdmins` as a row-lock example
- Modify: `.claude/rules/flash-system.md` — the `needsAccess` reason in the flash
- Modify: `.claude/rules/printing-system.md` — printer routes read as the system
- Modify: `packages/auth/AGENTS.md`, `packages/database/AGENTS.md` (`exactReads`, `lockActiveAdmins`, `accessVersion`), `packages/api/AGENTS.md` (`needsAccessOf`, `ctx.refuse`, the MES gate constants), `packages/utils/AGENTS.md` (`needsAccessReason`, `requireAffected` target), `packages/ee/AGENTS.md` (the guards, `merge`), `packages/react/AGENTS.md` (`useLevelWord`)
- Modify: `docs/content/docs/reference/permissions.mdx`
- Modify: `.ai/specs/2026-10-18-page-level-permissions.md` — scope note at the top
- Modify: `.ai/lessons.md` — new lessons found while executing
- Modify (autonomous, Step 6 stale lines): `.claude/rules/module-files.md`, `.claude/rules/conventions-forms.md` (`staysOnForm` moved to `@carbon/auth/auth.server`), `docs/content/docs/building/architecture.mdx`, `.ai/playbooks/page-level-permissions.md`

**Steps:**
1. Write the cross-page rule from the spec ("An action belongs to the page it is done on", rules 1 to 4) into both rule files.
2. Document only committed behavior. Mark anything you cannot verify `<!-- UNVERIFIED: ... -->`.
3. Add each new file to its rule's `paths:` frontmatter.
4. Use the `carbon-docs` skill for `permissions.mdx`. Ground every claim in source.
5. Add to the prior spec's top: "> Scope note (2026-11-30): parts of this spec are amended by `.ai/specs/2026-11-30-permission-foundations.md` (see its "What this amends")."
6. Grep `.ai/`, `.claude/rules/`, `**/AGENTS.md` and `docs/content` for `printerRoutes`, `myClaims` and "Access Denied". Fix each stale line.
7. Do the STE-80 review pass on each `.md` you changed.

**Verify:**
```bash
grep -c "An action belongs to the page it is done on" .claude/rules/authz-manifest.md .claude/rules/conventions-services.md
# Expected: 1 in each file
grep -rn "printerRoutes" .claude/rules docs/content packages/*/AGENTS.md | grep -c "get_app_shell"
# Expected: 0
```

**Out of scope:** the changelog entry (separate skill, after merge).

## Task 42: Run the final verification

**Depends on:** Task 41. The main agent runs it, once.
**Files:**
- Modify: generated files only (`apps/erp/app/routes/api+/mcp+/lib/tool-manifest.digest.json`, `tool-metadata.json`, `.po` catalogs)

**Steps:**
1. Run `pnpm run lint`.
2. Run `pnpm exec oxfmt --check` on every changed file (`git diff --name-only; git ls-files --others --exclude-standard`).
3. Run `git add -N` on every new file. Run `pnpm --filter @carbon/checks license-headers`.
4. Run the conformance suite.
5. Run the package tests: `@carbon/utils`, `@carbon/api`, `@carbon/auth`, `@carbon/database`, `@carbon/ee`, `@carbon/react`, `@carbon/jobs`, `erp`, `mes`.
6. Run the database tests of this plan with `SUPABASE_DB_URL` set. Run `permission-foundations.test.sql`.
7. Run the erp typecheck once.
8. Run `pnpm run generate:mcp`, then `pnpm check:manifest`. Check that the digest lines of the four exact pages now name the page.
9. Run `pnpm lingui:extract`. Keep only the new msgids this branch added (see the memory note on stale `.po` churn). Fill them with the `/translate` skill.
10. Run `pnpm db:check:datasets` and `pnpm db:check:backups`.
11. If the user allowed browser testing in this session, run `/test` over the acceptance criteria that need a browser. Otherwise, list each such criterion as untested in the report.
12. Tick each acceptance criterion in the spec only when a test or a browser check proved it.
13. 🛑 Do not commit.

**Verify:**
```bash
pnpm run lint
# Expected: 0 errors
pnpm exec oxfmt --check $(git diff --name-only; git ls-files --others --exclude-standard)
# Expected: no files listed as unformatted
pnpm --filter @carbon/checks license-headers
# Expected: no missing headers
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: all pass, no violation beyond the baseline
pnpm --filter @carbon/utils test && pnpm --filter @carbon/api test && pnpm --filter @carbon/auth test && pnpm --filter @carbon/database test && pnpm --filter @carbon/ee test && pnpm --filter @carbon/react test && pnpm --filter @carbon/jobs test && pnpm --filter mes test && pnpm --filter erp test
# Expected: all pass
pnpm exec turbo run typecheck --filter=erp --concurrency=1
# Expected: no "error TS" lines outside docs/content
pnpm exec turbo run typecheck --filter=mes --concurrency=1
# Expected: no "error TS" lines
pnpm run generate:mcp && pnpm check:manifest
# Expected: exit code 0; the digest names the exact page for the four exact pages
pnpm db:check:datasets && pnpm db:check:backups
# Expected: both pass
```

**Out of scope:** the deploy steps (`SUPABASE_JWT_SECRET` on the Cloud MES, the pre-deploy queries). They are in the spec's "Rollout and deploy notes".

## Acceptance criteria coverage

| Criterion (spec) | Task |
|---|---|
| A1 production quantity with Jobs Edit only | 12, 13 |
| A2 Scrap/Rework hidden; API names Quality › Issues: Create | 9, 12, 13 |
| A3 intercompany with Intercompany Create; one journal number | 11 |
| A4 direct `journal` insert refused | 7 |
| A5 foreign source company refused; sequence unchanged | 11 |
| A6 supplier process edit with Suppliers Edit | 5, 7 |
| A7 customer part number read back with Customers Edit | 5, 7 |
| A8 New Part hidden; API names Items › Parts: Create; Material created | 12, 13 |
| A9 supplier part for a material with Materials Create | 12, 13 |
| A10 Remind hidden; API names both pages | 9, 12, 13 |
| A11 `getJournalEntry` refusal body carries `needsAccess` | 9, 15, 16 |
| A12 refused link stays; page names Journal Entries | 8, 14 |
| A13 refused form save keeps the form | 14 |
| A14 auth log holds the gate, not claims | 14 |
| A15 live PostgREST message names the table | 10 |
| B1 `getJournalEntries` refused; search hides journals | 15, 16, 18 |
| B2 Payment Terms screen still loads | 16 |
| B3 depreciation run Documents panel | 16 |
| B4 Timecard tab entries; clock hidden; `clockInPerson` refused | 16, 17 |
| B5 `getAccountLedger` needs both pages | 16 |
| B6 search hides customers without Customers | 18 |
| B7 search returns only materials | 18 |
| B8 sales invoice pickers show options | 5, 19 |
| B9 print without Settings | 4, 20 |
| C1 operator records production after deploy | 3, 24 |
| C2 bulk Add keeps Quotes Full; page rows only | 21, 22, 26 |
| C3 bulk run notification with counts and refused name | 23 |
| C4 single save during bulk is kept | 22, 28 |
| C5 "2 people have their own settings"; reset | 25, 26 |
| D1 Admin role read-only; API refused | 28, 32 |
| D2 last admin move and deactivation refused | 28, 29 |
| D3 two concurrent moves | 30 |
| D4 self-lockout refused; bulk skipped | 23, 28 |
| D5 stale save refused | 28, 31 |
| D6 failed role load shows no Save | 31 |
| D7 unentitled remove allowed, raise refused | 28, 32 |
| D8 renamed admin company gets Admin role | 1 |
| D9 foreign role refused by the database | 2, 7 |
| E1 adjustment refused without Quantities, passes with it | 36, 37 |
| E2 material request saves | 33 |
| E3 reject lot as operator | 33 |
| E4 unpinned `api+/timecard` POST gets 403; pin in works | 33 |
| E5 non-member PIN message | 35 |
| E6 no JWT secret: both switches refuse; blocking screen | 34 |
| E7 confirm in MES; terminal page in ERP | 40 |
| E8 new Console Operator role gets the three page grants | 39 |
| E9 turning console mode on clears the pin cookie | 35 |

## Review history

9 strict review rounds ran on the full diff. Each round's Blockers were fixed before the next round. The count went 8 → 4 → 3 → 3 → 3 → 4, and each round's Blockers were fixed.

| Round | What its fixes closed |
|---|---|
| 3 | The Admin-role migration on real data shapes (elimination entities, a renamed protected role). Side-scoped readers for invoice contacts. |
| 4 | The 4 ledger drill-downs gate on Journal Entries. Honest copy on the access screen. Tests that fail when their fix is reverted. |
| 5 | Bank Accounts, Payroll Totals and Timecards moved to `privateReads`: RLS checks the exact page. The `journal-reads-reviewed` guard. |
| 6 | No Sign Out on the PIN pad. One `consoleToggleRefusal` rule for the route and the shell. |
| 7 | Console mode is bound to the browser (`carbon-console-device`). Company-off signs terminals out. Entering needs a station PIN. |
| 8 | The MES renews the device cookie. A failed plan read keeps a terminal signed in. The switch hides from a station with no PIN. |
| 9 | The renewal runs on page reads only, so leaving sticks. Leaving needs a console session, and entering refuses another company's terminal. One plan read decides console mode. The 5 migrations come after main's newest. 3 test files get the stack keys from the vitest config. A refused page keeps the ERP sidebar. The IC Transaction source is the current company. |

### Why the rounds kept finding Blockers

1. **A page-level promise with module-level enforcement.** The service-function gate was exact for the 4 sensitive pages, but RLS read them module-wide. Each review found one more route. The fix moved Bank Accounts, Payroll Totals and Timecards to `privateReads`. Journal Entries keeps a guard check until its rework (see the user decisions below).
2. **Instance fixes instead of class fixes.** Console mode leaked through one exit per round, because the station session is an Admin session. Round 7 fixed the class: the browser, not the session, holds console mode.
3. **How the work was done.** A shared RLS rule changed for one screen, a migration assumed data shapes, copy promised more than code, and tests never failed first. Each one is now a lesson in `.ai/lessons.md`, and 2 lines in `.claude/rules/write-time-checklist.md`.
4. **Size.** The branch covers 8 foundations in about 250 files, so each round samples a different part of it.

## Open follow-ups

These items stayed open through review rounds 4 to 9. None of them blocks the branch. Each one is a small change of its own.

### Decisions for the user

| Item | Options |
|---|---|
| In console mode, the MES sends the station account's access token to the browser (`apps/mes/app/routes/x+/_layout.tsx:328`, `display+/_layout.tsx:53`). | Send only the pinned operator's short-lived token, or record a known gap. |
| Labor Distribution, R&D 6765-G and the ICE export show wages, and the audit log shows bank numbers, under other pages (`projects.server.ts:1308`, `:1346`, `ice.server.ts:516`, `audit.config.ts:167`). | Gate the reports on Payroll Totals View too, or keep them as they are. |
| Journal Entries keeps module-wide RLS (guard now, rework later). | The rework: reports and period close read balances through functions gated on their own page, then the journal tables move to `privateReads`. |

### Security and correctness

1. A move off Admin beside a deactivation can deadlock (`permissions.server.ts:591-597`, `:658-668`). Look up the Admin role inside `lockActiveAdmins` and take that lock first. `concurrency.md` says it cannot deadlock; fix the code or the doc.
2. A deactivated person's old access can come back: the re-add deletes no `permission` rows (`reinviteDeactivatedEmployee`).
3. "Only an Admin removes an Admin" is checked outside the lock, and the queued `user-admin` job does not check it again (ERP `users.server.ts:534-540`).
4. The self-lockout check does not lock what it reads (`permissions.server.ts:275-297`).
5. The last-Admin refusal on deactivation returns a 500 (`users.server.ts:375`).
6. The consolidated drawers (`companies=all`) and the chart ledger read every group company's journal lines and check Journal Entries View in the session company only.
7. Two links still open a refused drill-down: the analytics pivot cell and the sync tie-out period (`analytics.$reportKey.tsx:544`, `SyncTieOutTable.tsx:94`). Use `ledgerPathFor`.
8. The journal-reads check misses `getSyncOperationReadableIds` (`settings.service.ts:3798`, `:3929`). It sees literal table names only, and `knownGap` is read by nothing. Widen the check to every private table.
9. When Redis is down, the PIN lockout stops limiting attempts (`packages/kv/src/lockout/lockout.ts:159`).
10. An MES API key posts as the system (`apps/mes/app/services/erp.ts:189`).
11. Complete is gated on Create but every completion posting needs Edit (`packages/api/src/postings.ts:563`).
12. The MES end scan finishes an operation with no page check (`kanban-scan.server.ts:744`).
13. The pinned operator's token lasts 5 minutes (`client.server.ts:117`). A long disposition can fail part-way.
14. A pinned operator cannot clock out from the sidebar: it shows the station's clock state (`_layout.tsx:332-347`).
15. An item type that no page owns (Fixture) gets a refusal that names 5 item pages (`permissions.ts:306-308`).
16. MCP, the in-app agent and workflows get no page names in a refusal (`call.server.ts:100-103`).

17. The ERP never frees a terminal whose company turned console mode off. Only the MES checks it (`apps/erp/app/routes/x+/_layout.tsx:163`). Put the off check in one `@carbon/auth` helper that both shells call.
18. A person without a PIN and People Edit cannot take a personal browser out of console mode. `ConsoleTerminal` names no way out.
19. A copied device cookie works in any browser and never expires on the server. Sign an issue time into the value.
20. The Reports hub shows the General Ledger card to people who hold only Reporting (`accounting+/reports.tsx:188-196`).
21. The own-settings list links to the employee page, which needs Accounts View (`employee-types.$employeeTypeId.overrides.tsx:113`).
22. On the person Timecard tab, `canClock` is always true (`$personId.timecard.tsx:300`).
23. On mobile, the More sheet shows Company in console mode (`MoreSheet.tsx:303-327`).
24. "Reset all to role" means a form clear on one screen and a company-wide job on the other.
25. Tests: the "cleared" unit test misses the zero lifetime; the 403 tests check only the status; nothing checks a token refresh on a terminal.

### Performance

- A one-line rule change (the location's own `companyId` instead of `get_company_id_from_foreign_key`) takes the Customers list from 1.4 s to 4 ms. The same change takes an invoice-only user's address reads from about 40 ms to 2 ms (`manifest.ts:57-78`, `:495`).
- The generated authz migration sets no lock timeout on 14 tables (`packages/database/src/authz/migration.ts:113-121`).
- A bulk access edit reads claims once per person (`permissions.server.ts:899`). Read them once per run.

### Simplification

- `writeAccessGrants` is one 175-line closure. Named guard functions show the order and can be tested one at a time.
- The ERP console-terminal screen is built from 3 pieces. One route middleware would replace them.
- Search copies the record links (`ENTITY_LINKS`) and parses URLs back into pages.
- `registerLoaderRefusal` is a second global hook.
- The MES posts as the operator in two ways (`erpPostingAs` and passing `client`).
- The MES gate constants copy the ERP posting gates.
- `exactReads` and `privateReads`: two concepts for one idea. `readPages` has a dead branch.
- Refusals carry `level` and `levels`.
- `locationAddress` should be a typed builder in `rules.ts`.
- `requireAffected`'s `target` has no caller.
- `deactivateEmployee` is a pass-through.
- `grantLabel` copies `accessLabel`, and `useLevelWord` copies the level words.
- The console route builds a `pinnedInUser` to undo it (`consoleToggleActor`).
- Console mode lives in the session flag and the device cookie. Derive it from the cookie in `authorize`.
- `supplierPartCreateGate` equals `changeNoticeNewPartGate`; `bulkPermissionsGate` equals `subjectGates("Edit").person`.
- The MES words its refusals in 3 ways (`production-event.server.ts:85`, `complete.server.ts:396`).
- `pageReadNote` could use `readAccessOf`, and `OWNER_READ_PAGES` needs a test against the manifest.
- `get_sales_invoice_customer_names` now repeats a plain read.

### Docs

- The journal check's message and `authz-manifest.md:212` say a Journal Entries gate clears a read; only a list entry does.
- `permissions.mdx:156` explains only "or".
- `financial-reports.mdx:8`, `:132` say `accounting` view.
- `concurrency.md:46` says "never deadlock".
- `UserNav.tsx:147` has a stale comment.
- `projects/AGENTS.md:287` misses the system read of clock-ins.
- `packages/ee/AGENTS.md:85` describes `changed` wrongly.
- The spec has stale lines at `:387`, `:738`, `:779`, `:810`, `:846` and `:850`.

### Not checked

- No browser check covered the in-place 403, the form that stays after a refusal, the PIN pad, the terminal page or the console confirm.

## Run log

### Task 7: database drift tests — red proofs

File: `packages/database/supabase/tests/permission-foundations.test.sql`.

Green: `pnpm exec tsx scripts/run-local-accounting-check.ts psql -X -v ON_ERROR_STOP=1 -f packages/database/supabase/tests/permission-foundations.test.sql` exits 0 and ends with `ROLLBACK`.

Red: each run opens a transaction as `supabase_admin`, changes one rule, runs the file with `\i`, and rolls back.

| Case | Change in the transaction | Result |
|---|---|---|
| 360 | `supplierProcess` UPDATE policy without `purchasing.suppliers_update` | `Suppliers: Edit must update a supplier process, updated 0` |
| 334 | `customerPartToItem` SELECT policy without `sales.customers_view` | `Customers: Edit must read a customer part number, read 0` |
| 359 | `journal` INSERT policy also admits `accounting.intercompany_create` | `Intercompany Create must not insert a journal through the API` |
| FK insert | drop `employee_employeeTypeId_companyId_fkey` | `an employee must not get another company's role on insert` |
| FK update | the same, before the insert case used a real user | `an employee must not get another company's role on update` |

After the runs, the constraint and the `purchasing.suppliers_update` policy are still in place (checked with `pg_constraint` and `pg_policy`).

### Task 22: the bulk merge inside the transaction — lock test red until Task 28

File: `apps/erp/test/database/ee/access-grants.ee.test.ts`, case "keeps a save that commits while the bulk edit waits on the person".

| Run | Result |
|---|---|
| As written (no lock in `ownedSubject`) | Red. The bulk edit commits first. Then the single-person save replaces the grants, and the Purchasing rows are lost. The other 12 cases pass. |
| Scratch: `.forUpdate()` on the person's `employee` read in `ownedSubject`, then reverted | Green, 13 of 13. The bulk edit waits, then reads and keeps the save. |

Task 28 adds that lock. Expect this case red until then.

### Task 23: bulk permissions through the bulk job

- `pnpm exec oxlint` on `table-jobs.server.ts` and `bulk-edit-permissions.tsx`: exit 0, no errors.
- `pnpm --filter @carbon/jobs exec vitest run src/inngest/functions/tasks`: 86 passed, 2 skipped.
- Not run here: the erp typecheck (Task 42 runs it).

### Task 33: the MES routes that use the `authorize` client

Count: the grep lists 93 files. 50 of them take `client` from `authorize`. The other 43 match only because they import `getCarbonServiceRole`. They write as the service role and take only `companyId` and `userId` from `authorize`.

No file passes `sessionUserId` together with `client` into a write. `sessionUserId` appears only in `x+/console.pin-in.tsx`, which takes no `client`.

| File | Wants the terminal's client? | Decision |
|---|---|---|
| `x+/company.switch.$companyId.tsx` | Yes. It reads the company list with `client` and rewrites the terminal's session company. With an operator pinned in, the list is the operator's. | The action refuses in console mode with a 403. The shell offers no switch in console mode (`canSwitch`). |
| `x+/console.toggle.tsx` | No. Entering console mode runs outside console mode, so `client` is the session user's. Leaving it reads no data. | No change. |
| `middleware/user.ts` | No. It reads `companySettings` and the operator's `employeeJob` and `location`. RLS lets every employee read them. | Opt in only. |
| `x+/_layout.tsx` (shell loader) | It calls no `authorize`. It builds its own client from the terminal's access token. | No change. |

The other 46 files read or write the acting person's business data. That is the intended change.

Database test: `SUPABASE_DB_URL=<local> pnpm --filter erp exec vitest run test/database/console-operator-client.test.ts` passed 2 of 2 on the local stack. The operator has no `auth.users` row. The second case proves RLS acts as the operator: an insert that names another user as `createdBy` fails with `42501`.

### Task 35: not proven at runtime

`createConsoleOperator` now runs its four inserts in one Kysely transaction. No test fails the membership insert part-way. The typecheck of the ERP runs in Task 42.

### Task 14: what the MES does with a refused loader today

Five MES loaders with a page gate: `x+/batch.$batchId.tsx` (`production.batches` View), `x+/material-requests.tsx` and `x+/line-feed.tsx` (`inventory.pickingLists` View), `x+/quality-issue.new.tsx` (an action, `quality.issues` Create) and the machine check in `x+/start.$operationId.tsx` (`production.jobs` Create).

| Today | After Task 14 |
|---|---|
| `requirePermissions` redirects to `/x` with an "Access Denied" flash. `x+/_index.tsx` redirects on to `/x/operations`. The MES has no `x+` boundary, only the full-screen root one. | The MES does not call `registerLoaderRefusal`, so a loader still redirects to `/x`. The flash now carries the `needsAccess` reason. A save posted from its own page goes back to that page with the flash. |

Verify:

- `pnpm --filter @carbon/auth exec vitest run src/services/session-access.test.ts`: 18 passed.
- `pnpm --filter @carbon/auth typecheck`: one error, `users.server.ts(375,35)`. That file is Task 29's work in progress, not a Task 14 file.
- `pnpm --filter @carbon/api typecheck`: exit 0.
- `grep -n "myClaims" packages/auth/src/services/auth.server.ts | grep -c "error("`: 0.
- Not run here: the erp typecheck of `x+/_layout.tsx` and `carbon.server.ts` (Task 42).

### Task 40: verify

- `pnpm exec oxlint` on `UserNav.tsx`, `MoreSheet.tsx`, `ConsoleTerminal.tsx` and `x+/_layout.tsx`: exit 0.
- `pnpm --filter mes typecheck`: 0 errors. (A first run showed 9 errors in Task 36 route files while that task was mid-edit; the second run was clean.)
- Not run here: the erp typecheck of `ConsoleTerminal.tsx` and `x+/_layout.tsx` (Task 42), and the `.po` fill for the new strings.

### Task 30: the last-admin lock, proved with two connections

Lock order: both writers lock every Admin row first, then the person's row. Task 29 had the deactivation lock the person's row first. `deactivateEmployeeAs` now takes the Admin lock first.

Red proofs, each restored after the run:

| Local change | Result |
|---|---|
| `deactivateEmployeeAs` back to the Task 29 order (person's row, then the Admins) | The move-beside-deactivation case failed in 3 of 3 runs. Postgres aborted the move on a deadlock ("Failed to update permissions"), and the deactivation committed. |
| `lockActiveAdmins` without `.forUpdate()` | Both cases failed. Both writes committed, so the company had no active Admin. |

Verify:

- `pnpm --filter erp exec vitest run test/database/ee/last-admin-concurrency.ee.test.ts` with the local `SUPABASE_DB_URL`: 2 passed, in 3 runs.
- `test/database/ee/access-grants.ee.test.ts`, with Task 22's lock test: 18 passed.
- `pnpm --filter @carbon/auth exec vitest run src/services/deactivate-employee.test.ts`: 5 passed.
- `pnpm --filter @carbon/auth typecheck`: 0 errors.
- `pnpm --filter @carbon/checks guarded-code`: exit 0.
- `pnpm --filter @carbon/checks exec vitest run src/run.test.ts`: 5 passed.
- `pnpm exec oxlint` on the test and `users.server.ts`: exit 0.
