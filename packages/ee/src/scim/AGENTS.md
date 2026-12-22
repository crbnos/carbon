# SCIM 2.0 Provisioning

An identity provider (Okta, Entra ID, any SCIM 2.0 client) creates, updates, deactivates and regroups a company's employees at `/scim/v2`. Gated by plan: `SCIM` in `FEATURE_PLANS`. It needs no GoTrue SSO API, so it runs on Cloud.

## The rules are the test titles

```bash
# Wire format and access decisions
cd packages/ee && pnpm exec vitest list src/scim
# What a restore loads of SCIM state
cd packages/jobs && pnpm exec vitest list src/backups/restore-scope
# Deactivation deletes the person's API keys first
cd tests && pnpm exec vitest list integration/users/deactivate-user
```

- The "SCIM" actor label reaches the audit event: `tests/integration/sql/event-actor-label.test.sql`.

## Rules no test proves yet

- Every SCIM request and settings write needs the `SCIM` entitlement except `turnOffScimConnection`, so a downgraded company can turn SCIM off.
- Turning off clears `tokenHash` and `tokenPreview` and keeps the connection, the SCIM people, the groups and the mappings (`turnOffScimConnection`). An IdP never forgets the ids Carbon gave it. `createScimConnection` resumes a turned-off row; `regenerateScimToken` never turns one on.
- Every read and write goes through a `scimUser` row: an employee the IdP never provisioned is never listed or changed.
- Unknown attributes are ignored, never refused: a refusal quarantines Entra's job. Okta custom apps send PUT for every update; Entra sends `op` capitalised, booleans as `"True"`, and one no-path `replace` with dotted keys.
- Deactivation (`active` → false, or DELETE) calls `deactivateUser` (`@carbon/auth/users.server`). With no `userToCompany` row left, it signs the person out everywhere (`signUserToken`, which carries no `session_id`). DELETE also deletes the `scimUser` row, so the next GET answers 404.
- `active` is stored after Carbon acts on it: when `deactivateUser` fails, the row stays active and the request answers 500, so the IdP retries. A failed sign-out is only logged.
- Only a change of `active` moves membership, so a manual deactivation in Carbon sticks until the IdP deactivates and reactivates the person.
- The sign-in email never changes from SCIM. The name is written to `user` only while the person belongs to no other company.
- Each provisioned person gets the type of their mapped group that comes first by `compareGroupPrecedence`, else the default (`reconcileEmployeeTypes`). After the last mapped group is removed (`mappingRemoved`), its members move to the default. A type change moves `employeeTypeId` (one statement per type), deletes the person's own `permission` rows in the company, and clears the claims cache.
- Create adopts an active employee with the same email, adds a non-member with the defaults, refuses a customer or supplier contact, and keeps the SSO invite rule (`uncoveredSsoDomainError`). Under `CONTROLLED_ENVIRONMENT` it refuses every join that is not an adopt, and every reactivation.
- An admin cannot change a field SCIM owns (`getScimOwnedFields`): the name while the person has no other company, the employee type once a group is mapped. `scimOwnedChangeRefusal` (ERP `users.service.ts`) refuses it; an unchanged value passes, and a failed read lets the change through.
- Each request logs one "SCIM request" line with `companyId`, method, path without the query string, and status. Nothing is stored.

## Where to start reading

- The request edge: `handleScimRequest` (`engine.server.ts`): token → `scimConnection`, `requireEntitlement`, rate limit, routing.
- The handlers: `users.server.ts`, `groups.server.ts`. Membership and types: `access.server.ts`. What they share: `shared.server.ts`.
- Pure parts: `protocol.ts` (filters, PATCH, resource bodies, discovery), `mapping.ts` (`pickEmployeeType`, `planGroupMappingSave`).
- The settings card: `connections.server.ts`, UI `ScimProvisioning.ee.tsx`, action `apps/erp/app/routes/x+/settings+/scim.tsx`.
- Tables: `20261222143127_scim-provisioning.sql`.

## Domain terms

- Connection — one `scimConnection` per company: the token hash and preview, the default employee type and location. Turned off means `tokenHash IS NULL`.
- SCIM user — a `scimUser` row: the IdP's view of one person; its `id` is the SCIM resource id.
- Mapped group — a `scimGroup` with an `employeeTypeId`. `priority` orders them; Save numbers them in steps of 10 (`planGroupMappingSave`).
- Actor label — every SCIM write is audited as "SCIM": `labelAsScim` in a transaction, `actorLabel: "SCIM"` for `deactivateUser`.

## Never

- Let an API role write a `scim*` table: the authz manifest gives them `create/update/delete: false`, or a settings user could set `tokenHash` to a token they know. The engine writes with the service role.
- Match `userName` or `displayName` with PostgREST `ilike`: it reads `*` as a wildcard. Use `idsMatchingWithoutCase`.
- Read a timestamp for a response through Kysely: it is a JS `Date`. Resource bodies read back through supabase-js.
- Accept a written `displayName`: Carbon builds it from the name, and `/Schemas` marks it read-only.

## How it connects

- @carbon/auth — `deactivateUser` (which also deletes the person's API keys), `signUserToken`.
- audit log — the actor label; see `.claude/rules/audit-log-system.md`.
- backups — a restore brings SCIM back turned off, and a foreign restore or import loads no SCIM rows; see `packages/jobs/src/backups/AGENTS.md`.
- users (erp) — the "SCIM" badge (`getScimManagedUserIds`), the no-permissions warning (`getEmployeeTypesWithoutPermissions`) and the owned-field locks.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- User docs: `docs/content/docs/reference/scim-provisioning.mdx`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/scim-provisioning.md`, which loads for those files and points here.
