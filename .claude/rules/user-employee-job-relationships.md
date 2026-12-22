---
description: How user, employee, employeeJob, company membership, and permissions/claims relate in Carbon's auth identity graph
paths:
  - "packages/auth/src/services/**"
  - "apps/erp/app/modules/users/*.ts"
  - "apps/erp/app/modules/resources/*.ts"
---

# User, employee, employee job and permissions

How one person is a `user`, a member of companies, an `employee` in each, and holds grants there.

## The rules are the test titles

```bash
# Invites, revokes, deactivation, grants, SSO: run on every pull request
cd tests && pnpm exec vitest list integration/users
# Guards and refusals beside the code
cd apps/erp && pnpm exec vitest list app/modules/users
# Claims cache, deactivation, sessions
cd packages/auth && pnpm exec vitest list
# A resend or revoke waiting in the job queue
cd packages/jobs && pnpm exec vitest list src/invite-refresh
```

- What Postgres alone decides (who moves a person's type, who sets `systemType`, how grants resolve): `tests/integration/sql/authz-fixes.test.sql` and `tests/integration/sql/access-resolver.test.sql`.

## Rules no test proves yet

- An API-role change to a user's `id`, `email`, `active`, `admin`, `developer` or `isConsoleOperator` is refused; sending them unchanged is fine (`guard_user_identity_columns`).
- Accepting an invite restores the employee-type `membership`, sets the employee active and stamps `acceptedAt` in one transaction, under a lock of the `user` row (`acceptInvite`).
- A re-add of a deactivated person writes the employee type, `employeeJob` and the invite in one transaction, and restarts the invite's `createdAt` (`reinviteDeactivatedEmployee`).
- A user id saved as a responsible employee or a planning assignee must be an active employee of the company; a failed read refuses (`isActiveCompanyEmployee`).
- A notification goes only to users with a `userToCompany` row in its company (the `resolve-recipients` step of `notify.ts` in `packages/jobs`).

## Where to start reading

- Claims for a user in a company: `get_claims` (`packages/database/src/authz/helpers/get_claims.sql`), cached by `getUserClaims`, expanded by `claimsFor`.
- Which level a grant set gives: `levelOf` and its SQL twin `util.access_level`.
- Every change of a person's type or grants: `writeAccessGrants`.
- Removing a person from a company: `deactivateEmployee` and its siblings in `packages/auth/src/services/users.server.ts`. An employee goes through `deactivateEmployee`, on the `db` its caller passes.
- Invites: `acceptInvite`, `createEmployeeAccount`, `revokeInvites`, `resendInvites`, `refreshResentInvite`.
- The active company: `getCompanyId`, `setCompanyId`.

## Domain terms

- User — the global identity; `id` is the Supabase auth user's id. One user can belong to many companies.
- Membership — a `userToCompany` row. Its `role` is `employee`, `customer` or `supplier`. That role is not the job title.
- Employee — the user in one company. Key `(id, companyId)`, and `id` is the user's id. `employeeTypeId` names the permission set, a type of the same company: the key is `("employeeTypeId", "companyId")`, named `employee_employeeTypeId_fkey`.
- Employee job — the person's placement: title, location, department, shift, manager. "Job" is a role in the company, not a production `job`.
- Employee type — a company's role. `systemType` marks the one Admin and the one Console Operator type; only the server sets it. Only the server renames a type (`updateEmployeeType`): the API roles hold no UPDATE on `employeeType.name`.
- Grant — a `permission` row for a type, a person or an API key: module, optional page, level. The Admin type is Full with no rows.
- `userPermission` — the flat legacy key set. It still holds a customer or supplier portal account's keys. `employeeTypePermission` is legacy; no check reads it.
- `employees` view — filters on `user.active`, not `employee.active`, so a person deactivated in one company still appears. Filter on `active` or `status` yourself.
- `employees` view `status` — reads `invite`, which no policy lets a caller read: as the caller, a pending invite shows as Inactive. `users_getEmployees` and `users_getEmployee` read it as the system.
- Deactivated — no membership, no own grants, no group memberships, no API keys in the company, `employee.active` false. A key authenticates as its creator with no membership check, so the deactivation deletes them in its own transaction (`removeFromCompany`). The `user`, `employee` and `employeeJob` rows stay, so a re-invite keeps the placement but not custom group memberships.

## Never

- Read or write `employee` or `employeeJob` by `id` alone. Scope by `companyId` too.
- Change a person's employee type or grants outside `writeAccessGrants`, or a membership or role without `clearClaims`.
- Treat an `employeeJob` row as current staff. Check `employee.active` too.
- Save a user id into a column that references `user` without `isActiveCompanyEmployee`: the database takes any company's user.
- Add a writer of a user `membership` without `ON CONFLICT DO NOTHING`: a user is in a group once (`membership_groupId_memberUserId_key`).

## How it connects

- @carbon/auth — the route gate, the claims cache and deactivation. See `packages/auth/AGENTS.md`.
- @carbon/database — `get_claims`, the RLS helpers and `levelOf`. Helpers are managed SQL; read the file, not a migration.
- @carbon/ee — `writeAccessGrants` and the Admin-type checks (`adminTypeChangeRefusal`).
- @carbon/jobs — the `carbon/user-admin` job deactivates and resends invites queued in bulk.
- people — shifts, timecards and attributes read `employee` and `employeeJob`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/auth
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Sessions, claims, gates: `.claude/rules/authentication-system.md`
- Policies and RLS helpers: `.claude/rules/authz-manifest.md`
- The modules: `apps/erp/app/modules/people/AGENTS.md`, `packages/auth/AGENTS.md`
