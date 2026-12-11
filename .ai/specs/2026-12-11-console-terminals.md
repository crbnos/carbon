# Enrolled console terminals

> Status: draft
> Author: Sid
> Date: 2026-12-11

## TLDR

A console terminal is a shop-floor PC that is enrolled once and then only logs operators in by PIN. An admin creates an enrollment link for a location in the ERP. Each PC that opens the link becomes a named terminal with its own hidden, non-login user. The terminal shows only the operator picker until an operator pins in. An optional IP allowlist per location refuses terminal requests from outside the plant network. Enrolled terminals sit beside today's personal-login console mode, which stays unchanged in v1. Research: [`.ai/research/console-terminals.md`](../research/console-terminals.md).

## Overview diagram

```mermaid
sequenceDiagram
    participant Admin
    participant ERP
    participant PC as "Shop-floor PC"
    participant MES
    participant DB as "Database"
    Admin->>ERP: "Create enrollment link"
    ERP->>DB: "Save link hash, expiry, max PCs"
    PC->>MES: "Open /terminal/enroll/token"
    MES->>DB: "Use link, create terminal user"
    MES-->>PC: "Set terminal cookie"
    PC->>MES: "Operator picks name, enters PIN"
    MES->>DB: "Check PIN, set pin-in"
    Admin->>ERP: "Revoke terminal"
    ERP->>DB: "Set revokedAt"
```

## Problem Statement

Today a console PC is a normal user login with a console flag in the session cookie (`updateSessionConsole`). This causes 3 problems:

1. Someone must walk the line, log in on each PC and turn console mode on. A customer with many PCs on one line reported this.
2. Each PC runs as a real person's account. If console mode is turned off, the PC acts with that person's permissions.
3. A user with no console PIN can get stuck at the operator picker. The "Exit console mode" button fixes this for personal-login console mode only.

Carbon has no record for a terminal, kiosk or device. Revoking a PC means signing out a person's session.

## Proposed Solution

1. An admin creates an enrollment link for a location. The link has an expiry and a maximum number of PCs.
2. The admin opens the link on each PC, or pushes it to the PCs with device-management or kiosk software.
3. Each PC that opens the link becomes a terminal. The MES creates a hidden terminal user and a terminal row, then sets a terminal cookie.
4. On the MES host, the terminal cookie stands in for a login session. `authorize` returns the terminal user as the session user, with console mode on.
5. The terminal shows the operator picker for its location. Operators pin in with their PIN, as they do today.
6. An admin renames or revokes a terminal in the ERP. A revoked terminal shows a "This terminal was removed" page.

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Scope (Q1) | Terminals sit beside personal-login console mode. The console toggle and "Exit console mode" stay. | Current users need no migration. A later spec retires the old mode. |
| Pre-pin identity (Q2) | Each terminal has a hidden non-login user (`user.isConsoleTerminal`). Requests sign a token for it with `signUserToken`. | Row-level security still decides what a terminal reads. This follows pinned operators (#2484). |
| Enrollment (Q3) | One link per location, with an expiry (default 24 hours) and a maximum number of PCs (default 10). | One link can enroll a whole line. Expiry and the use limit bound a leaked link. |
| URL (Q4) | A path on the MES host: `/terminal/enroll/:token` and `/terminal/removed`. After enrollment the terminal uses the normal `/x/*` routes. | No new DNS, certificate or URL setting for us or for self-hosters. |
| IP allowlist (Q5) | Optional CIDR list per location (`location.terminalIpRanges`). Empty means no check. | Refuses a copied cookie outside the plant. An IP can never identify a terminal. |
| Idle screen (Q6) | The picker only. The terminal user holds only `people` View. | Nothing but names is readable before a PIN. |
| Permission (Q7) | `settings.people` at Edit creates links, renames and revokes terminals. | The same permission enables console mode today. No new page id. |
| Feature gate | Terminals work only while `isConsoleModeEnabledForCompany` is true. | Console mode is a commercial feature. The same gate applies to both modes. |
| Credential | 32 random bytes, base64url, in a host-only `httpOnly` cookie. The database holds a SHA-256 hash (`hashApiKey`). | API keys use the same pattern. The raw secret never reaches the database. |
| Cookie and session precedence (Q8) | On the MES host, a valid terminal cookie wins over a login session cookie. | A supervisor who logs in to the ERP on a terminal PC does not change what the terminal is. |
| Credential lookup cache | Redis, 30 seconds, cleared on revoke. | `getApiKeyRecord` uses the same cache time. Revoke takes effect on the next request. |
| Browser token (Q9) | The server signs a 1-hour token for the effective user: the pinned operator, else the terminal user. Pin-in, pin-out and the session refresh sign a new one. | The MES browser client and realtime need a JWT, and a terminal has no Supabase session. Browser reads then follow the operator's own grants. |
| Terminal names | Auto-named `"{location} terminal {n}"` at enrollment. An admin renames it in the ERP. | A fleet push has no person at the PC to type a name. |
| Multi-tenancy (H1) | Both new tables have `companyId`, the composite PK and `id('prefix')`. | Repo convention. |
| Service shape (H2) | Operations in `users.server.ts`; building blocks in `users.service.ts` take `db` as the first argument. | `module-shape` and `no-db-client-in-service`. |
| RLS (H3) | SELECT for `settings.people` View. All writes go through server operations as the system. | The browser never writes terminal rows. |
| Permission scoping (H4) | ERP operations declare `{ "settings.people": "Edit" }`. Enrollment runs from a public MES route that checks only the link token. | The PC has no login when it enrolls. |
| Forms (H5) | `ValidatedForm` with `consoleEnrollmentLinkValidator` and `consoleTerminalValidator` in `users.models.ts`. | Repo convention. |
| Module layout (H6) | Module `users`, beside console operators. No barrel. | Console operators live there (`createConsoleOperator`). |
| Backward compatibility (H7) | New tables, new columns with defaults, new routes. No change to existing operations, page ids or events. | Nothing existing changes. |

## Data Model Changes

```sql
ALTER TABLE "user" ADD COLUMN "isConsoleTerminal" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "location" ADD COLUMN "terminalIpRanges" CIDR[] NOT NULL DEFAULT '{}';

CREATE TABLE "consoleEnrollmentLink" (
    "id" TEXT NOT NULL DEFAULT id('cel'),
    "companyId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
    "maxUses" INTEGER NOT NULL DEFAULT 10 CHECK ("maxUses" BETWEEN 1 AND 500),
    "useCount" INTEGER NOT NULL DEFAULT 0 CHECK ("useCount" >= 0),
    "revokedAt" TIMESTAMP WITH TIME ZONE,
    "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id"),
    "updatedAt" TIMESTAMP WITH TIME ZONE,
    CONSTRAINT "consoleEnrollmentLink_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "consoleEnrollmentLink_tokenHash_key" UNIQUE ("tokenHash"),
    CONSTRAINT "consoleEnrollmentLink_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "consoleEnrollmentLink_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "location"("id") ON DELETE CASCADE
);

CREATE TABLE "consoleTerminal" (
    "id" TEXT NOT NULL DEFAULT id('ctm'),
    "companyId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    "name" TEXT NOT NULL,
    "credentialHash" TEXT NOT NULL,
    "enrollmentLinkId" TEXT,
    "lastSeenAt" TIMESTAMP WITH TIME ZONE,
    "revokedAt" TIMESTAMP WITH TIME ZONE,
    "revokedBy" TEXT REFERENCES "user"("id"),
    "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id"),
    "updatedAt" TIMESTAMP WITH TIME ZONE,
    CONSTRAINT "consoleTerminal_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "consoleTerminal_credentialHash_key" UNIQUE ("credentialHash"),
    CONSTRAINT "consoleTerminal_userId_key" UNIQUE ("userId"),
    CONSTRAINT "consoleTerminal_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "company"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "consoleTerminal_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "location"("id") ON DELETE CASCADE,
    CONSTRAINT "consoleTerminal_enrollmentLinkId_fkey" FOREIGN KEY ("enrollmentLinkId", "companyId") REFERENCES "consoleEnrollmentLink"("id", "companyId") ON DELETE SET NULL
);

ALTER TABLE "consoleEnrollmentLink" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consoleTerminal" ENABLE ROW LEVEL SECURITY;
-- SELECT for settings.people View; no INSERT, UPDATE or DELETE policy.
-- Exact policy SQL follows `.claude/rules/authz-manifest.md`.
```

The enrollment creates these rows for the hidden terminal user:

| Row | Value |
|-----|-------|
| `user` | `isConsoleTerminal = true`, no email, no `auth.users` row, `firstName` = the terminal name |
| `userToCompany` | `role = 'employee'` in the terminal's company |
| `permission` | One user grant: module `People`, level `View` |

The terminal user has no `employee` row. The `employees` view, the operator picker and the people pages therefore never list it.

## API / Service Changes

Server operations in `apps/erp/app/modules/users/users.server.ts`:

| Operation | Permission | Does |
|-----------|-----------|------|
| `users.createConsoleEnrollmentLink` | `settings.people` Edit | Saves the link and returns the raw token once. |
| `users.revokeConsoleEnrollmentLink` | `settings.people` Edit | Sets `revokedAt` on the link. Terminals it enrolled stay. |
| `users.listConsoleTerminals` | `settings.people` View | Lists terminals with name, location, `lastSeenAt` and status. |
| `users.renameConsoleTerminal` | `settings.people` Edit | Changes `name` and the hidden user's `firstName`. |
| `users.revokeConsoleTerminal` | `settings.people` Edit | Sets `revokedAt` and `revokedBy`, sets the hidden user inactive, and clears the credential cache. |

MES and auth changes:

1. Add `apps/mes/app/routes/_public+/terminal.enroll.$token.tsx`. Its action enrolls the PC in one Kysely transaction (steps below).
2. Add `apps/mes/app/routes/_public+/terminal.removed.tsx`. It shows "This terminal was removed. Ask an admin to enroll it again."
3. Add `resolveConsoleTerminal(request)` to `packages/auth/src/services/console-terminal.server.ts`. It reads the cookie, looks up the hash, and checks revocation and the IP allowlist.
4. Make `authorize` in the MES call `resolveConsoleTerminal` first. A valid terminal gives `sessionUserId` = the terminal user, `consoleMode = true` and the terminal's `locationId`.
5. For a terminal, make the MES shell loader sign the browser token for the effective user. Sign a new one on pin-in, pin-out and session refresh.
6. Update `lastSeenAt` at most once each 5 minutes for a terminal.

The enrollment transaction:

1. Lock the link row with `FOR UPDATE`.
2. If the link is revoked, expired or used up, refuse with a page that says which.
3. Increment `useCount`.
4. Create the `user`, `userToCompany` and `permission` rows for the terminal user.
5. Create the `consoleTerminal` row with the credential hash.
6. Commit, set the terminal cookie, and redirect to `/x`.

If the company has console mode off, the enrollment page refuses with "Console mode is not enabled".

`logAuthEvent` records these events with `terminalId`: an enrollment, a refused enrollment, a request refused by the IP allowlist, and a revoke.

## Closest Sibling

API keys are the closest sibling. Both are a secret credential that an admin creates, sees once, lists and revokes.

| API key file | Terminal file it copies |
|--------------|-------------------------|
| `apps/erp/app/routes/x+/settings+/api-keys.tsx` | `apps/erp/app/routes/x+/settings+/console-terminals.tsx` |
| `apps/erp/app/routes/x+/settings+/api-keys.new.tsx` | `apps/erp/app/routes/x+/settings+/console-terminals.new-link.tsx` |
| `apps/erp/app/routes/x+/settings+/api-keys.delete.$id.tsx` | `apps/erp/app/routes/x+/settings+/console-terminals.revoke.$id.tsx` |
| `apps/erp/app/modules/settings/ui/ApiKeys/ApiKeysTable.tsx` | `apps/erp/app/modules/users/ui/ConsoleTerminals/ConsoleTerminalsTable.tsx` |
| `apps/erp/app/modules/settings/ui/ApiKeys/ApiKeysForm.tsx` | `apps/erp/app/modules/users/ui/ConsoleTerminals/EnrollmentLinkForm.tsx` |
| `hashApiKey`, `getApiKeyRecord` (`packages/auth/src/services/api-key.server.ts`) | `resolveConsoleTerminal` (`packages/auth/src/services/console-terminal.server.ts`) |

The hidden user copies console operators: `createConsoleOperator` in `apps/erp/app/modules/users/users.service.ts`.

Deviations from API keys, each one a Design Decision above:

1. A terminal is created by the PC that opens a link, not by the admin directly.
2. A terminal has a hidden user, because RLS must judge its reads.
3. The credential lives in a cookie on the MES host, not in a header.

## UI Changes

| Where | Change | Archetype |
|-------|--------|-----------|
| ERP Settings → People | A "Console terminals" section under the console setting. It lists terminals and shows a "New enrollment link" button. | Settings list, as API keys |
| ERP new link dialog | Fields: location, expiry in hours, maximum PCs. After save, it shows the link once with a copy button. | Modal form, as `ApiKeysForm` |
| ERP terminal row | Actions: Rename, Revoke. Revoke asks for confirmation. | Row actions, as `ApiKeysTable` |
| Location form | A field "Terminal IP ranges" that takes CIDR entries. | Existing form field |
| MES enrollment page | The result only: "Terminal enrolled" with a redirect, or the reason for a refusal. | Public message page |
| MES operator picker on a terminal | No Station User row and no "Exit console mode" button. "Pin Out" stays. | Existing `PinInOverlay` |
| MES removed page | "This terminal was removed. Ask an admin to enroll it again." | Public message page |

## Acceptance Criteria

- [ ] An admin with `settings.people` Edit creates a link for location A with 2 maximum PCs. The ERP shows the link once.
- [ ] Two PCs open the link and each becomes a terminal at location A. A third PC gets "This link has enrolled its maximum of 2 terminals."
- [ ] A PC that opens an expired or revoked link gets a page that names the reason. No terminal row exists.
- [ ] Two PCs that open a link with 1 use left at the same time produce exactly 1 terminal.
- [ ] An enrolled terminal opens `/x` and shows only the operator picker for location A. It shows no Station User row and no "Exit console mode" button.
- [ ] Before a pin-in, a request from the terminal reads no job, operation or inventory rows. An integration test proves this through RLS.
- [ ] An operator pins in with a correct PIN and works in the MES as today. A wrong PIN counts against the existing lockout.
- [ ] The terminal user never appears in the operator picker, the employees list or the people pages.
- [ ] An admin revokes a terminal. Its next request shows the removed page within 30 seconds.
- [ ] Location A lists `203.0.113.0/24`. A terminal request from `198.51.100.7` gets a refusal page. A request from `203.0.113.9` works.
- [ ] With console mode off for the company, the enrollment page refuses and an enrolled terminal shows "Console mode is not enabled".
- [ ] A PC with an ERP login session and a terminal cookie acts as the terminal on the MES host.
- [ ] Personal-login console mode works as before, with its toggle and "Exit console mode" button.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| A leaked enrollment link enrolls a foreign PC. | Med | Expiry, a use limit, revoke per link and per terminal, and the optional IP allowlist. |
| A terminal cookie is copied to another computer. | Med | The IP allowlist refuses it off-site. Revoke stops it within 30 seconds. |
| `authorize` gains a second way in for MES requests. | High | One resolver, tested for each refusal case. The ERP never reads the terminal cookie. |
| A browser cookie lasts at most about 400 days in Chrome. | Low | Each request re-sets the cookie, so an active terminal never expires. |
| Many PCs share one public IP, so the allowlist cannot tell PCs apart. | Low | The allowlist is a network check only. The credential identifies the terminal. |
| A hidden user row per terminal grows the `user` table. | Low | One row per PC. A revoked terminal's user stays inactive for the audit trail. |

## Open Questions

> The user answered Q1 to Q7 on 2026-12-11, before this spec was written. Q8 and Q9 came up while writing, and the user answered them before the spec was called final.

- [x] Q1. Replace personal-login console mode or sit beside it? — **Answer:** Sit beside it. The toggle and "Exit console mode" stay. A later spec retires the old mode.
- [x] Q2. Which identity makes the reads before a pin-in? — **Answer:** A hidden terminal user for each terminal, with a signed token, so RLS judges its reads.
- [x] Q3. How does a PC enroll? — **Answer:** One link per location, with an expiry and a maximum number of PCs. Each PC that opens it becomes its own terminal.
- [x] Q4. Where does a terminal live? — **Answer:** A path on the MES host. No new subdomain.
- [x] Q5. IP allowlist in v1? — **Answer:** Yes, optional, per location. Empty means no check.
- [x] Q6. What does a terminal show with no one pinned in? — **Answer:** The operator picker only. The terminal user can read people names and nothing more.
- [x] Q7. Who manages terminals? — **Answer:** `settings.people` at Edit, in Settings → People.
- [x] Q8. Found while writing: which wins on the MES host, a terminal cookie or a login session? — **Answer:** The terminal cookie wins.
- [x] Q9. Found while writing: which token does the terminal's browser use? — **Answer:** A 1-hour token signed for the effective user. Pin-in, pin-out and the session refresh sign a new one.

## Changelog

- 2026-12-11: Created after the interview. Q1 to Q7 resolved before writing; Q8 and Q9 resolved while writing.
