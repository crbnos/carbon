---
description: How user, employee, employeeJob, company membership, and permissions/claims relate in Carbon's auth identity graph
paths:
  - "packages/database/supabase/migrations/**"
  - "packages/auth/src/services/**"
  - "apps/erp/app/modules/users/**"
  - "apps/erp/app/modules/resources/**"
---

# User / Employee / EmployeeJob / Permission identity graph

Carbon's identity is multi-tenant: one `user` can belong to many companies, with a
per-company `role` and per-company `employee` record. "Job" in `employeeJob` means an
employee's job **title/role within a company** — NOT a production/manufacturing job (that
is the separate `job` table from `20240909194622_jobs.sql`).

## Core tables (PK + key columns; newest migrations applied)

- **`user`** — global identity, `id` matches Supabase `auth.users.id`. PK `id`.
  - `email`, `firstName`, `lastName`, `fullName` (GENERATED `firstName || ' ' || lastName`, STORED),
    `about` (default `''`), `avatarUrl`, `active` (default TRUE), `phone`, `admin`, `developer`,
    `isConsoleOperator`, `flags` JSONB, `acknowledgedITAR`, `externalId` JSONB, `createdAt`, `updatedAt`.
  - No FKs to other app tables. `fullName` is generated and never null when names are set;
    prefer it directly.
- **`userToCompany`** — the membership join table. PK `(userId, companyId)`.
  `role "role"` where `CREATE TYPE "role" AS ENUM ('customer','employee','supplier')`.
  This is how a user belongs to multiple companies (one row per company, role can differ per company).
- **`employee`** — per-company employee record. PK `(id, companyId)`; `id` is the user's id (no FK to `user`).
  `("employeeTypeId", "companyId") → employeeType ("id", "companyId")` (RESTRICT, no update
  cascade; `employee_employeeTypeId_fkey`, `20261202123347`), `companyId → company.id`,
  `active BOOLEAN DEFAULT FALSE`, `pin` (console mode). Added in `20241208004151_invites.sql`.
  The composite key is the only link to `employeeType`: `20261202123347` replaced the old
  single-column key and kept its name, so an embed hinted `employeeType!employee_employeeTypeId_fkey`
  still resolves, and an unhinted one (`employeeType(...)` from `employee`, `employee(...)` from
  `employeeType`) is not ambiguous. The key refuses every new
  or changed row whose role is another company's. It is `NOT VALID` where rows from before it
  remain (the migration's manual-fix list, counted in its notice) and validated where none do;
  the triage pass validates it after that list is fixed. Until then, deleting the other
  company's role of a listed row leaves the row naming no role.
  An API-role change to `employeeTypeId` is refused (BEFORE interceptor
  `check_employee_type_change`): a person moves to another type through `writeAccessGrants`
  (`convertConsoleOperatorToUser` too, with `{ keep: true }`). The same interceptor refuses an
  API-role INSERT or DELETE of a row on the company's Admin type unless the caller is an Admin,
  so a delete and re-insert cannot make an Admin. It also refuses an API-role change to a row's
  `id` or `companyId`; `writeAccessGrants` and `inviteEmployee`
  apply the same rule in the app (`adminTypeChangeRefusal`, `@carbon/ee/permissions.server`).
- **`employeeJob`** — job title / org placement. PK `(id, companyId)`; `id → user.id`.
  `title`, `startDate DATE`, `locationId → location.id`, `departmentId → department.id`,
  `shiftId → shift.id`, `managerId → user.id`, `tags TEXT[]`, `customFields` JSONB,
  `updatedAt`, `updatedBy → user.id`. Created `20230224035103_shifts.sql`; `departmentId`/`tags`
  added later. (`workCellId` existed briefly, then dropped in `20240819115702_work-centers.sql`.)
- **`employeeType`** — per-company role definition. PK `id`. `name`, `companyId → company.id`,
  `protected BOOLEAN`, `systemType` (`'Admin'` / `'Console Operator'`, one each per company).
  An API-role INSERT with a `systemType` or change to it is refused (BEFORE interceptor
  `check_employee_type_system_type`): only the server (company seed, console provisioning,
  datasets) sets it. The same interceptor refuses an API-role rename of the Admin role
  (`writeAccessGrants` refuses it in the app too) and an API-role change of a type's `id` or
  `companyId`.
- **`employeeTypePermission`** — LEGACY: an employee type's old permissions (PK
  `(employeeTypeId, module)`, `view/create/update/delete TEXT[]` of company IDs). Converted to
  `permission` grants by `20261110050003`; no permission check reads it, and it is dropped by transition item 3
  (`packages/database/AGENTS.md`). A role's live permissions are its `permission` rows.
- **`userPermission`** — the effective, flattened per-user permission set. PK `id` (`id → user.id`).
  `permissions JSONB DEFAULT '{}'` keyed like `<module>_<action>` → array of company IDs.

## How permissions / claims are derived

1. Membership: `userToCompany` gives the user's `role` in a company.
2. Grants: one `permission` row per grant — a role's (`employeeTypeId`), a person's override
   (`userId`) or an API key's (`apiKeyId`) — with a `module`, an optional `page` (NULL covers the
   module) and a `level` (`None`/`View`/`Create`/`Edit`/`Full`). The Admin employee type
   (`systemType = 'Admin'`) resolves to Full with no rows. Precedence: person page, person module,
   role page, role module (a key has only its own). `util.access_level` (SQL) and `levelOf`
   (`@carbon/database/access`) are the two copies, pinned to `access/cases.json`.
3. `employeeTypePermission` and `userPermission` were converted to grants
   (`20261110050003_convert-permissions-to-grants.sql`); `userPermission` is still read for
   customer and supplier portal keys.
4. Claims: SQL `get_claims(uid, company)` (`authz/helpers/get_claims.sql`) returns
   `{ role, admin, grants, portal }` for that company; `portal` holds the `userPermission` keys
   naming the company, for a portal account only. Called through the API it answers only for
   the caller's own `uid`, or for someone in a company where the caller holds View or Edit on
   Accounts (`users.accounts_view` / `users.accounts_update`); service role and direct connections are unrestricted. RLS helpers like
   `get_companies_with_employee_role()`, and `get_companies_with_employee_permission('<page>_<action>')`
   enforce this in policies (helpers re-defined in later migrations — read the newest).
5. App layer (`packages/auth/src/services/`): `getUserClaims()` caches claims in a Redis hash at
   `getPermissionCacheKey(userId)`, one field per company (falls back to the RPC);
   `claimsFor(json, companyId)` (`@carbon/database/access`) expands them into `{ permissions, role, … }`, and
   `readClaimsFresh(client, userId, companyId)` (`users.ts`) reads them past the cache; `authorize(request, gate?)`
   in `auth.server.ts` is the route gate. Active company comes from a `companyId` cookie via
   `getCompanyId`/`setCompanyId` (`company.server.ts`).

## Views (read-only joins)

- **`employees`** — newest in `20260529160000_employees-view-status.sql`. Joins `user` + `employee`
  (+ `employeeJob`/`location` for `locationId`, `locationName`). Aliases `fullName AS "name"`. Adds a
  computed `status` (`'Active' | 'Invited' | 'Inactive'`) from `employee.active` and the `invite` table.
  Filter is `WHERE u.active = TRUE` (on **user**, not employee), so inactive employees of an active user
  still appear — filter on `active`/`status` when you only want active employees.
- **`employeeSummary`** — `20240103010721_employee-summary.sql`. `user` + `employee` + LEFT JOIN
  `employeeJob`/`location`/`department`/manager `user`. Returns `id, name, avatarUrl, companyId, title,
  startDate, departmentName, locationName, managerName`.
- **`employeesAcrossCompanies`** — `20260526091437_employee-location.sql`. Aggregates `companyId` per user
  (`array_agg`) for users across companies.

## Gotchas

- **`user` RLS is company-scoped** (`20260924153817_user-rls-company-scope.sql`). A caller
  sees themselves, users who share a `userToCompany` company, and, as an employee,
  users with an `employee` / `customerAccount` / `supplierAccount` row in their company
  (pending invites, deactivated people). Another user's row is writable only with
  `users_update` in a company where that user has an active `userToCompany` row. INSERT
  and DELETE are revoked from `anon`/`authenticated`, so they go through the service role.
  A BEFORE UPDATE trigger (`guard_user_identity_columns`) rejects any API-role change to
  `id`, `email`, `active`, `admin`, `developer` or `isConsoleOperator`. Sending those
  columns unchanged is fine. Deleting a user also deletes its identity `group`
  (`sync_delete_user_identity_group`).
- `employee` and `employeeJob` share composite PK `(id, companyId)` and `id → user.id` — always scope
  queries by **both** id and companyId. A user has one employee/employeeJob row **per company**.
- `userToCompany.role` (membership type) is distinct from `employeeType` (which permission set);
  don't conflate "role" the enum with "role" the job title (`employeeJob.title`).
- Permission company-ID array `"0"` means "all companies" — don't string-match a literal company id only.
- Deactivating an employee (`deactivateEmployee` in `packages/auth/src/services/users.server.ts`)
  removes the company from `userPermission.permissions`, deletes the person's own `permission` rows
  in the company (their overrides, so a re-invite starts from the employee type), deletes the
  `userToCompany` row and every `membership` in groups owned by that company, and sets
  `employee.active = false`. All of it is one Kysely transaction on the `db` the caller passes
  (`ctx.asSystem.pg`, or the job's client). It first takes `lockActiveAdmins`
  (`@carbon/database/access-write`), then the person's row, and refuses to deactivate the
  company's last active Admin: the result carries `refused: true` and `LAST_ADMIN_MESSAGE`, the
  ERP's `deactivateUsers` answers `forbidden`, and the `user-admin` job counts it skipped.
  It does **not** clear `user.active`, delete the `employee` or `employeeJob` rows, or scrub stored
  userId references (assignee columns, `workCenterEmployee`, notification-group settings arrays).
- **The claims cache is invalidated by the deactivate\* functions themselves**, not by their
  callers. `deactivateEmployee`/`Customer`/`Supplier` each clear the user's cached claims (`clearClaims`)
  on success, and `deactivateUser` deletes it again after delegating. That matters because
  `requirePermissions` reads the cache (1h TTL) before the database, and the `create*Account`
  rollback paths in the ERP call the role-specific functions directly rather than going through
  `deactivateUser` — a caller that skipped the invalidation would leave revoked grants live.
  `employeeJob` is kept on purpose — it is org placement, not access — so title, start date,
  department, shift, manager, location, tags and custom fields survive a deactivate/re-invite
  round trip. Group memberships do not: acceptance restores only the employee-type group, so
  a re-invited person must be added back to any custom group by hand. Because the row
  survives, a reader of `employeeJob` that means "current staff" must also check
  `employee.active` (`getScheduledEmployeesToday` does; `employeeJob` has no FK to `employee`
  to embed).
- Planning stores more user ids the deactivation does not scrub: `itemPlanning.responsibleEmployee`,
  `location.responsibleEmployee`, `companySettings.defaultResponsibleEmployee`,
  `itemPostingGroupResponsibility.responsibleEmployee` and `planningAction.assignee` (all
  `TEXT REFERENCES "user"("id")`, so the database accepts any user's id, including another
  company's). A route saves one only after `isActiveCompanyEmployee(client, companyId, userId)`
  (`apps/erp/app/modules/shared/shared.service.ts`), which fails closed on a read error.
- **Revoke Invite deactivates, so it takes only invites never accepted.** `revokeInvites`
  (`users.server.ts`, gate `users.accounts` at Full, as the Employees, Customers and Suppliers
  lists show Revoke Invite only at Full) stamps `revokedAt` on the invites still pending
  (`acceptedAt` and `revokedAt` NULL), then deactivates the users whose invite it stamped and
  those whose invite was revoked earlier (not re-stamped), directly for one and by job for
  several. A deactivation that returns a failed account write clears the stamp; one that throws
  after its writes is handed to the `carbon/user-admin` job, and a rejected queue send keeps the
  invites revoked, since the batch may have been accepted: sending the revoke again finishes it.
  `refuseUnlessPendingInvites` (`users.service.ts`) refuses unless every user has an unaccepted
  invite in the company and no `userToCompany` row there; a user with neither is `notFound`.
  The queued deactivate event carries the `revokedAt` it acts on, and the job deactivates only
  while `revocationStands` (`packages/jobs/src/invite-refresh.ts`: that stamp, unaccepted, no
  membership). `acceptInvite` and the SSO migration require `revokedAt IS NULL` under the
  invite's row lock, so no acceptance lands after the stamp unless a resend clears it, which
  that check covers. An active account goes through Deactivate instead.
- **A resend clears only the revocation it read.** `resendInvites` and `queueInviteResends` capture
  each invite's `revokedAt` when the resend is asked for, and the `carbon/user-admin` resend event
  carries it; `refreshResentInvite` (`packages/jobs/src/invite-refresh.ts`) updates only while
  `revokedAt` still holds that value, so a revoke saved while the resend waits stays in effect
  (`revoked` failure, a `conflict` for the caller). The job refreshes in its own `refresh-invite`
  step and delivers in `send-invite` only while the invite still holds the refreshed code
  (`resendInvite`), so a retried delivery sends that code and never refreshes again.
- An API key inviting an employee (`inviteEmployee`) also needs `users.accounts` at Edit and
  `people.employees` at Create (`refuseKeyWithout`), the two the first-time insert needs under RLS
  and the re-add checks (`canReAddDeactivatedEmployee`). The re-add reads the key creator's
  claims, not the key's grants,
  so without the refusal a narrow key could re-add through its creator.
- Re-adding a deactivated person through Add Account (`createEmployeeAccount`) reuses the surviving
  rows rather than failing: it refuses only when the existing `employee` row is `active`. A person
  whose invite is still pending is re-added the same way, which issues a new code and invalidates
  the link already emailed. The reuse path (`reinviteDeactivatedEmployee`) is one Kysely
  transaction: it locks the `employee` row and re-checks `active` under the lock, updates
  `employeeTypeId`, upserts `employeeJob` (only `locationId`, `updatedBy` and `updatedAt` on
  conflict) and upserts the `invite` on `(email, companyId)` — so the invite's permissions and the
  row's employee type cannot diverge, and a failed write leaves no redeemable invite. It never
  inserts a first-time `employee` row; that stays under the caller's RLS client.
- **The re-add writes outside RLS, so it checks what RLS would have.** The route requires only
  Create on Accounts, but a first-time add inserts `employee` and `employeeJob` under the caller's
  client, whose INSERT policies require Edit on Accounts and Create on Employees. Before the reuse
  transaction, `createEmployeeAccount` reads the inviter's claims (`getUserClaims`) and refuses
  unless both are held — otherwise an admin with Create on Accounts alone could re-add someone they could
  never have added. The writes stamp the inviter in `updatedBy` (`employeeJob`, `invite`) because
  the Kysely connection has no `auth.uid()` for the audit log; `employee` has no audit columns.
- **A re-used invite row restarts `createdAt`** (`insertInvite` and the reuse path both set it). The
  controlled-environment expiry (`isControlledInviteExpired`) counts from it, and the reused row is
  the person's original invite, so keeping it expired the new invite on arrival.
- Re-activation happens on invite acceptance — `acceptInvite` (`apps/erp/app/modules/users/users.service.ts`) restores the
  employee-type `membership` the deactivation removed (the `sync_add_employee_to_type_group` trigger
  fires on INSERT only, so an UPDATE cannot rely on it), flips `active` back to true, and stamps
  `acceptedAt` in one Kysely transaction, so a failed restore leaves the invite unaccepted and
  retryable rather than an active employee outside their type's group. The `acceptedAt` update also
  requires `revokedAt IS NULL`, so a revoke that commits after the invite was looked up still wins.
  Before merging `userPermission`, the transaction locks the `user` row `FOR NO KEY UPDATE`
  (`migrateUserToSso` does the same), so two first acceptances for one user in different companies
  cannot drop each other's grants. The membership insert uses
  `ON CONFLICT ("groupId", "memberUserId") DO NOTHING` against `membership_groupId_memberUserId_key`
  (`20261015074817`), which is what makes it safe against the trigger racing the same insert.
- **Every writer of a user membership must tolerate that index.** Before it, `uq_membership`
  (`groupId, memberGroupId, memberUserId`) never deduped user memberships (`memberGroupId` is NULL
  on all of them), so duplicates were silent. The insert interceptors
  (`sync_add_employee_to_type_group`, `sync_add_customer_account_to_group`,
  `sync_add_supplier_account_to_group`) use `ON CONFLICT … DO NOTHING`, and
  `sync_update_employee_type_membership` drops the old membership instead of moving it when the
  user is already in the new type's group (`20261015075112`). A new writer needs the same, or a
  leftover membership fails the insert or update that fired it.
- Notification fan-out (`notify.ts` `resolve-recipients` in `packages/jobs`) filters resolved
  recipients against `userToCompany` for the notification's company — a missing membership row
  (i.e. a deactivated user) is dropped before any in-app/email/Slack delivery, regardless of how
  the recipient list was built.
- Permission/claims helper SQL functions are redefined across many migrations — always read the newest.
