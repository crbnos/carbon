---
description: How user, employee, employeeJob, company membership, and permissions/claims relate in Carbon's auth identity graph
paths:
  - "packages/database/supabase/migrations/**"
  - "packages/auth/src/services/**"
  - "apps/erp/app/modules/users/**"
  - "apps/erp/app/modules/resources/**"
---

# User, employee, employee job and permissions

How one person is a `user`, a member of companies, an `employee` in each, and
holds grants there.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Invites, revokes, deactivation, grants, SSO: run on every pull request
cd e2e && pnpm exec vitest list database/users
# Guards and refusals beside the code
cd apps/erp && pnpm exec vitest list app/modules/users
# Claims cache, deactivation, sessions
cd packages/auth && pnpm exec vitest list
# A resend or revoke waiting in the job queue
cd packages/jobs && pnpm exec vitest list src/invite-refresh
```

- What Postgres alone decides (who moves a person's type, who sets
  `systemType`, how grants resolve): `e2e/database/sql/authz-fixes.test.sql`
  and `e2e/database/sql/access-resolver.test.sql`.

Write a title as the rule ("a person of two companies is deactivated in the one
that asks"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- An API-role change to a user's `id`, `email`, `active`, `admin`, `developer`
  or `isConsoleOperator` is refused; sending them unchanged is fine
  (`guard_user_identity_columns`).
- Accepting an invite restores the employee-type `membership`, sets the
  employee active and stamps `acceptedAt` in one transaction, under a lock of
  the `user` row (`acceptInvite`).
- A re-add of a deactivated person writes the employee type, `employeeJob` and
  the invite in one transaction, and restarts the invite's `createdAt`
  (`reinviteDeactivatedEmployee`).
- A user id saved as a responsible employee or a planning assignee must be an
  active employee of the company; a failed read refuses
  (`isActiveCompanyEmployee`).
- A notification goes only to users with a `userToCompany` row in its company
  (the `resolve-recipients` step of `notify.ts` in `packages/jobs`).

## Where to start reading

- Claims for a user in a company: `get_claims`
  (`packages/database/src/authz/helpers/get_claims.sql`), cached by
  `getUserClaims`, expanded by `claimsFor`.
- Which level a grant set gives: `levelOf` and its SQL twin
  `util.access_level`.
- Every change of a person's type or grants: `writeAccessGrants`.
- Removing a person from a company: `deactivateEmployee` and its siblings in
  `packages/auth/src/services/users.server.ts`.
- Invites: `acceptInvite`, `createEmployeeAccount`, `revokeInvites`,
  `resendInvites`, `refreshResentInvite`.
- The active company: `getCompanyId`, `setCompanyId`.

## Domain terms

- **User** — the global identity; `id` is the Supabase auth user's id. One
  user can belong to many companies.
- **Membership** — a `userToCompany` row. Its `role` is `employee`,
  `customer` or `supplier`. That role is not the job title.
- **Employee** — the user in one company. Key `(id, companyId)`, and `id` is
  the user's id. `employeeTypeId` names the permission set.
- **Employee job** — the person's placement: title, location, department,
  shift, manager. "Job" is a role in the company, not a production `job`.
- **Employee type** — a company's role. `systemType` marks the one Admin and
  the one Console Operator type; only the server sets it.
- **Grant** — a `permission` row for a type, a person or an API key: module,
  optional page, level. The Admin type is Full with no rows.
- **`userPermission`** — the flat legacy key set. It still holds a customer or
  supplier portal account's keys. `employeeTypePermission` is legacy; no check
  reads it.
- **`employees` view** — filters on `user.active`, not `employee.active`, so a person
  deactivated in one company still appears. Filter on `active` or `status` yourself.
- **Deactivated** — no membership, no own grants, no group memberships,
  `employee.active` false. The `user`, `employee` and `employeeJob` rows stay,
  so a re-invite keeps the placement but not custom group memberships.

## Never

- Read or write `employee` or `employeeJob` by `id` alone. Scope by
  `companyId` too.
- Change a person's employee type or grants outside `writeAccessGrants`, or a
  membership or role without `clearClaims`.
- Treat an `employeeJob` row as current staff. Check `employee.active` too.
- Save a user id into a column that references `user` without
  `isActiveCompanyEmployee`: the database takes any company's user.
- Add a writer of a user `membership` without `ON CONFLICT DO NOTHING`: a user
  is in a group once (`membership_groupId_memberUserId_key`).

## How it connects

- **@carbon/auth** — the route gate, the claims cache and deactivation. See
  `packages/auth/AGENTS.md`.
- **@carbon/database** — `get_claims`, the RLS helpers and `levelOf`. Helpers
  are managed SQL; read the file, not a migration.
- **@carbon/ee** — `writeAccessGrants` and the Admin-type checks
  (`adminTypeChangeRefusal`).
- **@carbon/jobs** — the `carbon/user-admin` job deactivates and resends
  invites queued in bulk.
- **people** — shifts, timecards and attributes read `employee` and
  `employeeJob`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/auth
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Sessions, claims, gates: `.claude/rules/authentication-system.md`
- Policies and RLS helpers: `.claude/rules/authz-manifest.md`
- The modules: `apps/erp/app/modules/people/AGENTS.md`, `packages/auth/AGENTS.md`
- Page permissions: `.ai/specs/2026-10-18-page-level-permissions.md`
