---
paths:
  - "packages/auth/**"
  - "apps/erp/app/routes/_public+/**"
  - "apps/erp/app/routes/_oauth+/**"
  - "apps/erp/app/routes/api+/mcp+/**"
  - "apps/erp/app/components/ConsoleTerminal.tsx"
  - "apps/mes/app/components/ConsoleModeUnavailable.tsx"
  - "apps/mes/app/services/console-toggle.ts"
---

# Authentication System

Carbon auth is built on Supabase Auth with cookie sessions, Redis-cached claims, and
per-company role/permission gating enforced through Postgres RLS. The `@carbon/auth`
package is the single source of truth; ERP and MES consume it.

## Package: `@carbon/auth` (`packages/auth/src`)

Export subpaths (`package.json`): `.` (`index.ts`), `./auth.server`, `./session.server`,
`./company.server`, `./users.server`, `./passkey.server`, `./verification.server`,
`./middleware/flash.{server,client}`. The employee deactivation runs in one Kysely
transaction on the handle its caller passes (below). User query helpers split across
`services/users.ts` (client-safe: `getClaims`, `getCompaniesForUser`,
`readClaimsFresh`) and `services/users.server.ts`
(server-only: `getUserClaims`, `clearClaims`, deactivate flows, and the claims cache key
`getPermissionCacheKey` with its TTL — exported only for its tests; callers use `clearClaims`).
Claims become an `AccessActor` through `userActor(claims)` (`@carbon/database/access`), never a
hand-built `{ type: "user", … }`.

## Supabase client factories (`lib/supabase/client.ts`, `client.server.ts`)

- `getCarbon(accessToken?)` — anon-key client, optionally Bearer-authed as a user.
- `getCarbonServiceRole()` — service-role client, bypasses RLS (admin ops only).
- `getCarbonAPIKeyClient(apiKey)` — anon client that sends the `carbon-key` header so
  RLS resolves the company via the key.
- `getUserScopedClient(userId)` — mints a short-lived (5m) HS256 JWT with
  `SUPABASE_JWT_SECRET` and returns a user-scoped client (RLS enforced).
- All clients set `db: { timeout: 25_000 }` and rely on supabase-js's built-in read retries, plus `storageReadFetch` for storage reads (see `database-patterns.md`).

## Login (`apps/erp/app/routes/_public+/login.tsx`)

Magic link is the primary flow. The action rate-limits by IP (Upstash via `@carbon/kv`,
`RATE_LIMIT` env default **10 per 5 minutes**, shared by login, MFA and unlock), runs the bot check (`verifyBotProtection`), then:

**Bot protection.** `botProtection` (`bot-protection.server.ts`, re-exported from
`auth.server.ts`) picks ONE provider per process from `BOT_PROTECTION`: `"botid"` (only
ON Vercel — `IS_VERCEL`, from Vercel's own `VERCEL=1`, which SST/Docker/the BYOC chart
never set) or `"turnstile"` (needs both `CLOUDFLARE_TURNSTILE_SITE_KEY` and
`_SECRET_KEY`), or `"none"` (no check, even with keys set). Unset: BotID for Cloud on Vercel, else Turnstile when both keys are set,
else `null` (no check). It is explicit because the Turnstile keys can be present for
something else (GoTrue, another form) while login uses BotID. An explicit value that
cannot work (botid off Vercel, turnstile without keys, anything else) throws at boot.
Every login loader (erp, mes, academy, starter) returns it, and the page calls
`useBotProtection("/login", botProtection)` (`@carbon/react`), which returns
`{ token, ready, challenge }`: render `challenge` in the form, post `token` as the hidden
`botToken`, and disable submit until `ready`. For BotID the hook runs `initBotId`, which
patches `window.fetch` so a POST to `/login` or `/login.data` carries the invisible
challenge, and `challenge` is null. For Turnstile it renders the widget and `ready` waits
on its token. The action calls `verifyBotProtection({ token: botToken, ip, actor })`.
Both sides read the one value on purpose: off Vercel the BotID script (served through the
`apps/*/vercel.json` rewrites) 404s and the patched fetch rejects, so the client must
never init BotID where the server cannot verify it. Failure modes differ deliberately: a
`checkBotId` THROW fails OPEN and logs (a platform misconfiguration would otherwise lock
out every Cloud user), while an unreachable Turnstile siteverify fails CLOSED (an operator
chose Turnstile by setting its keys). The rate limit and lockout apply either way.
Turnstile is verified in-app only; Supabase Auth captcha (Attack Protection) must stay OFF,
because the magic-link call forwards no token to GoTrue.
- Unknown user (non-Enterprise) → `sendVerificationCode`, redirect to `/verify` (email
  verification-code signup). Enterprise edition rejects unknown users.

**Self-signup blocklist (Cloud edition only)** — `isSelfSignupBlockedForEmail` /
`SELF_SIGNUP_BLOCKED_MESSAGE` in `@carbon/auth/self-signup.server` (the domain list is
the bundled `self-signup-blocked-domains.txt`, loaded via `?raw`). A brand-new
self-signup on a free/disposable email domain is refused. The email path checks
before the account exists — `login.tsx` (unknown-user branch) and `verify.tsx`
(before `createEmailAuthAccount`). OAuth (Google/Azure) has **no** pre-create seam:
GoTrue and the `create_public_user` trigger provision the user during the handshake,
so both apps' `callback.tsx` refuse a blocked-domain **self-signup** (no company
membership AND no pending `invite`) in the non-SSO branch and decline to mint a
session — the inert, membership-less account is left as-is (a later legitimate invite
reuses the row via `createEmployeeAccount`), so there is no teardown. Existing members
and invited contractors are never affected. No-op outside Cloud edition.

Other methods on the login page: Google + Azure OAuth (`signInWithOAuth`, redirect to
`/callback`), Passkey/WebAuthn (`@simplewebauthn`, `/api/passkey/authenticate/*`,
backed by `passkey.server.ts`), and — Enterprise edition with `sso` in
`AUTH_PROVIDERS` — SAML SSO ("Continue with SSO" → `api+/sso.check.ts` →
`signInWithSSO` → IdP → `/callback`; see the SSO section below). Availability
gated by `isAuthProviderEnabled(...)`.
<!-- UNVERIFIED: there is no /signup route; the old cache doc's "/signup" + "Sign up for free" claims were stale (and contained a git merge-conflict artifact). Signup happens via the verification-code flow above. -->

Routes live under `_public+/` (`login`, `callback`, `logout`, `magic-link`, `verify`,
`invite.$code`, `refresh-session`). MES mirrors a subset under its own `_public+/`.

## Enterprise SAML SSO (`@carbon/ee/sso.server` + `ssoConnection`)

Self-hosted-only (direct `auth.identities` writes). The whole feature lives in
`packages/ee/src/sso/` behind **`isSsoEnabled()`** (`gate.ts`): Enterprise
edition AND `sso` in `AUTH_PROVIDERS`. The connection lookups and admin
mutations SELF-GATE on it (they answer "no connection" / refuse without
querying), and every route entry point checks it too — login buttons, the
`sso.check` endpoints, the settings action, and the callbacks' SSO branch
(which then also skips the `admin.getUserById` call). `@carbon/auth` keeps only
`AuthSession.ssoProviderId` + its preservation across refresh. Design record:
`.ai/specs/2026-08-21-enterprise-saml-sso.md`.

- **Provider management**: `packages/ee/src/sso/provider.server.ts` wraps the GoTrue
  admin SSO API (`create/update/delete/getGoTrueSsoProvider`, service-role key).
  `getSamlSpUrls()` returns the UN-prefixed `/sso/saml/{acs,metadata}` URLs — GoTrue
  self-declares its SP entityID/ACS from `API_EXTERNAL_URL` without `/auth/v1` and
  validates each assertion's `Destination` against that exact URL; Kong routes `/sso/`
  (`kong.yml` `auth-v1-sso`). Admin UX: Settings → Security (`x+/settings+/security.tsx`,
  action `x+/settings+/sso.tsx`) via `upsertSsoConnection` / `updateSsoRequireSso` /
  `deactivateSsoConnection` in `connections.server.ts`.
- **`ssoConnection` table** (migration `20260820215433`; partial unique index also
  in `20260825185617` for pre-squash DBs) binds a provider to a company:
  `providerId` UNIQUE, `metadataUrl` XOR `metadataXml` (CHECK),
  `active`, `requireSso`, and at most ONE active row per company
  (`ssoConnection_companyId_active_key` — readers use `.maybeSingle()`). GoTrue
  providers are project-global, so the CALLBACK — not GoTrue — enforces
  provider → company + email-domain binding.
- **Domain ownership verification** (`ssoDomain` table, same migration; spec
  `.ai/specs/2026-08-27-sso-domain-verification.md`): one row per claimed email
  domain — `verificationToken` (32-hex, per row), `status pending|verified`.
  Exclusivity attaches to VERIFICATION, not the claim: `UNIQUE("companyId","domain")`
  plus a partial unique index on `("domain") WHERE status='verified'` — any number
  of companies may hold pending claims on one domain (a free pending row must not
  block the rightful owner — that would be a squatting vector); first to verify
  wins, race-free. A cross-company verify conflict fails fast with a deliberately
  GENERIC message ("Failed to verify domain") — a distinct one would be an oracle
  for probing which domains are verified where. `addSsoDomain` pre-checks the
  company's own duplicate (no error-code branching). A domain
  routes SSO / enforces `requireSso` only while VERIFIED; the connection lookups
  in `connections.server.ts` attach a computed `domains: string[]` of verified
  domains, so consumers (callbacks, invite guards) keep the old shape. The DNS
  challenge (`verification.server.ts`): TXT at `_carbon-challenge.<domain>` with
  `carbon-domain-verification=<token>`, checked manually via the Verify button
  (pinned resolvers 1.1.1.1/8.8.8.8; no polling, no re-verification — one-shot
  by design). Only verified domains are pushed to the GoTrue provider
  (`syncGoTrueDomains`); a new connection registers with `domains: []`.
  Domain admin flows: `addSsoDomain` / `verifySsoDomain` / `removeSsoDomain`
  intents on `x+/settings+/sso.tsx`; UI is the Email Domains card on
  Settings → Security. Deactivating a connection DELETES its `ssoDomain` rows
  (releases the claims; re-activation re-verifies) and, once the GoTrue provider
  is gone, every `sso:<providerId>` identity (`removeSsoIdentitiesForProvider`).
  The rows are deleted in a Kysely transaction that commits only after GoTrue
  deleted the provider, so a GoTrue failure changes nothing. If the commit
  fails after GoTrue succeeded, the connection stays inactive, deactivate
  retries the release and succeeds; any claim still held by an inactive
  connection is removed by `releaseDeadDomainClaims` on the next connect (that
  company), add or verify (that domain, any company). A GoTrue provider left alive
  under an inactive connection (provider delete AND row restore both failed)
  still owns the IdP's entity id and the domain, so GoTrue refuses a reconnect
  (`saml_idp_already_exists`) and a re-verify; `releaseOrphanedProviders`
  (`findOrphanedSsoProviders`, provisioning) deletes it on connect (that
  company's inactive connections) and on verify after the DNS check passes
  (that domain), never a provider an active connection uses.
  A dead provider's identity beside a later connection's one let the first-match
  `getSsoProviderIdFromUser` resolve the dead provider and refuse every SAML
  sign-in as "connection is not active". Public email providers are
  denied at validation (`PUBLIC_EMAIL_DOMAINS`, `settings.models.ts`).
- **Session classification**: `getSsoProviderIdFromSession(accessToken, user)` requires
  an `amr` entry with `method: "sso/saml"` before resolving the provider id; fails
  CLOSED to the non-SSO path. `getSsoProviderIdFromUser` only answers "HAS an SSO
  identity" — a linked account's Google/magic-link login also satisfies it; never use
  it to classify a session. `AuthSession.ssoProviderId` is stamped at the callback and
  preserved across refresh and company switch.
- **Callback SSO branch** (ERP `_public+/callback.tsx`): verifies connection + domain;
  an ACTIVE same-email account gets the SAML identity LINKED onto it
  (`linkSsoIdentityToUser` — also deletes stale `sso:%` identities on the target, then
  the duplicate auth user is deleted and a session minted via server-side magic-link
  redemption); otherwise the invite-first migration `migrateUserToSso` runs (one Kysely
  transaction: user row, role-keyed account activation — `employee` /
  `customerAccount` / `supplierAccount` — membership, permission merge, invite accept
  under FOR UPDATE). No invite (and the domain-mismatch rejection) → rejected;
  `deleteJitSsoUser` removes the WHOLE throwaway JIT user — auth user plus the
  trigger-created `user`/`userPermission` rows (no FK cascade between the schemas),
  guarded on zero memberships AND `isThrowawaySsoAccount` (every identity is
  `sso:` and the refused sign-in created it: the account is at most 5 minutes
  older than the session's `sso/saml` `amr` time, read by `getSsoSignIn` from
  the session's own access token, which every caller passes, and that time is
  itself recent. Account age alone is no evidence — with sign-ups disabled the
  account a refusal reaches is usually a real one, which has an `email`
  identity or existed before the sign-in, and is kept; so is any account when
  the token carries no SAML sign-in time) — or the leftover profile trips
  `authIdentityExists` and makes the email un-invitable. MES defers first login to ERP; its callback
  runs the same `deleteJitSsoUser` on a domain mismatch, and on a not-yet-member
  with no pending invite for the connection's company (an invitee keeps the
  account the ERP sign-in accepts the invite into).
- **Pre-seeded account linking** (`provisioning.server.ts`; spec
  `.ai/specs/2026-08-29-saml-sso-account-linking.md`): Carbon runs GoTrue with
  `GOTRUE_DISABLE_SIGNUP=true`, so a SAML sign-in that GoTrue classifies as
  "create a new user" is rejected (422) — the callback link above only fires once
  a user *already* has an identity to match. The fix is to pre-seed a row in
  `auth.identities` for the existing user so GoTrue takes its LinkAccount /
  AccountExists branch instead. **Provider-agnostic**: the match is carried by the
  GENERATED `email` column (`identity_data.email = lower(email)`), NOT
  `provider_id` — GoTrue marks every SAML assertion email Verified and falls back
  to email-column matching for EVERY successful SAML login, so it works for any
  IdP regardless of NameID shape (Okta email vs Entra opaque pairwise id). GoTrue
  self-heals a second row keyed on the real NameID on first login; both are torn
  down together. Three raw-`sql` writers (pinned by `sso.server.test.ts` via a
  capturing Kysely driver): `seedSsoIdentityForUser` (one user, idempotent
  `ON CONFLICT (provider_id, provider) DO NOTHING`) — called best-effort/logged by
  `seedSsoIdentityForNewUser` in all three ERP account-creation flows
  (`users.service.ts` create{Customer,Employee,Supplier}Account); and, run from the
  domain-claim flows, `backfillSsoIdentitiesForDomain` (verify → seed EVERY
  existing user on the domain — an `is_sso_user` one only when it is the sole
  holder of its email — first deleting their `sso:` identities whose
  provider no longer exists in `auth.sso_providers`) and `removeSsoIdentitiesForDomain` (unregister
  → delete, keyed on the email column so it also removes GoTrue's self-healed
  NameID rows). Backfill/remove are deliberately **not** `companyId`-scoped: the
  adopted policy is that the verified domain owner controls identity for that
  domain instance-wide (GoTrue keys SSO on domain, not company), which the
  cross-company verified-domain exclusivity index makes safe. Pure helpers
  `emailDomain` / `ssoProviderColumn`. A DB guard — `enforce_sso_domain_claim`
  trigger on `auth.sso_domains` + the `ssoReservedDomain` table (migration
  `20260829142619_sso-domain-guard.sql`) — refuses any `auth.sso_domains` insert
  for a reserved domain or one with no Carbon-side `ssoDomain` claim, so a domain
  cannot be registered (and thus control identity) without going through
  verification.
- **Require SSO** (`ssoConnection.requireSso`): `isSsoRequiredForEmail`
  (`connections.server.ts`, like all connection lookups —
  `getSsoConnectionByDomain` / `getSsoConnectionByProviderId` are the ONE copy
  shared by ERP, MES, and jobs) refuses non-SSO logins server-side at the login
  actions, the callbacks' non-SSO branch, and the passkey verify routes in both
  apps. `DEV_BYPASS_EMAIL` is exempt: it signs in only where `allowsBypassSignIn`
  (`packages/auth/src/utils/dev-bypass.ts`) says so, which is a dev server, or a production
  build the browser tests run (`CARBON_TEST_SIGN_IN=1` with the ERP, the MES and the database
  API all on this machine, never on Vercel). Break-glass:
  `UPDATE "ssoConnection" SET "requireSso" = false WHERE "companyId" = '<id>';`.
- **MFA**: SSO sessions mint `mfaVerified: true` unconditionally (including
  `CONTROLLED_ENVIRONMENT`) and the `requireMfa` enrollment gate exempts them — the
  IdP owns MFA (user decision).
- **Trigger**: `create_public_user()` SKIPS (inserts nothing) when the new auth user's
  email already belongs to a DIFFERENT `public."user"` row — the callback migration
  owns that case; inserting would FK/unique-crash GoTrue's signup transaction.
- **Invites**: `getSsoAwareInviteLink` (`connections.server.ts`; used by the ERP
  invite routes and jobs `user-admin.ts`) routes covered-domain invite emails to
  `/login?email=...` instead of `/invite/<code>`, so the IdP is never bypassed.
  Employee invites outside the covered domains are refused up front
  (`refuseEmailOutsideSso` in ERP `users.service.ts` → `uncoveredSsoDomainError`: a
  `rule` refusal, or `unavailable` when the domains cannot be read). A connection
  with no VERIFIED domain covers nothing and refuses no invite.
- **Config**: GoTrue SAML via `SAML_ENABLED` / `SAML_PRIVATE_KEY` in root `.env`
  (compose substitution → `GOTRUE_SAML_*`; `crbn reload` does not read root `.env` —
  see `.ai/lessons.md`).

## CSRF and CSP (`middleware/security.server.ts`, `lib/security.ts`)

The `carbon` cookie is `SameSite=Lax` on the PARENT domain (`carbon.ms`), so every
`*.carbon.ms` host is same-site and Lax alone is not a CSRF defence. `securityMiddleware`
(root `middleware` of erp, mes, academy, starter) refuses a POST/PUT/PATCH/DELETE when
`Sec-Fetch-Site` is anything but `same-origin`/`none`, or — without that header — when
`Origin` differs from the addressed host (`getRequestHost`, `@carbon/utils`; never
`request.url`, the internal origin behind the proxy). No `Origin` at all is a server (webhooks,
Inngest, assembler callback, API-key clients, the MES→ERP proxy) and passes, so webhooks
need no exemption; `CROSS_ORIGIN_ENDPOINTS` is only `/token`, `/register`, `/api/mcp`.
Browser submissions arrive as `…/path.data`, stripped before matching.
React Router 7.18 has its own check (`throwIfPotentialCSRFAttack`: `Origin` host vs
`request.url` host, 400) — but only on DOCUMENT and `.data` actions, and it runs before
middleware. Resource routes (every `api+` action) get no check from it; the middleware is
what refuses those (checked 2026-09-28: `handleResourceRequest` calls no origin check; a
cross-site POST to an `api+` route now gets the middleware's 403).

GET loaders that write (kanban QR `api+/kanban.$id.tsx`, MES `x+/start|end.$operationId`,
invoice `new` routes, `settings.sequence.next`, stock-transfer pick/unpick, stripe-connect
dashboard) call `rejectCrossSiteNavigation`: 403 on `Sec-Fetch-Site: cross-site`,
while a QR scan (`none`) and the ERP→MES redirect (`same-site`) pass. Deliberately unguarded:
`api+/link.ts` (company switch from email links — webmail clicks are cross-site) and
stripe-connect `connect` (Stripe's expired-link `refresh_url` lands on `callback`, which
redirects there: a chain started on stripe.com, so cross-site).

CSP: the middleware puts a per-request nonce in `nonceContext`; `entry.server` passes it
to `vercelHandleRequest(…, { nonce })`, which React Router's `<Links>`, `<Scripts>` and
`<ScrollRestoration>` read from framework context; the inline `window.env` script reads
`UNSAFE_FrameworkContext`. The enforced policy is still the old baseline (`object-src`,
`base-uri`, `frame-ancestors`); the strict nonce + `strict-dynamic` policy
(`buildContentSecurityPolicy`) ships as `Content-Security-Policy-Report-Only`, reporting
to `/api/csp-report` in each app. Why each exception exists (`wasm-unsafe-eval`, ERP
`unsafe-eval` for the configurator, `style-src 'unsafe-inline'`, `img-src https:`) and
why there is no `form-action`: `.ai/plans/2026-09-28-csp-csrf.md`.

## Sessions (`session.server.ts`)

- `createCookieSessionStorage`, cookie name **`carbon`**, `httpOnly`, `sameSite: "lax"`
  (`"none"` in Test edition, always with `Secure` — browsers drop `None` without it),
  `secure`/`domain` from `DOMAIN` in non-test. Payload stored
  under key `SESSION_KEY = "auth"`; `SESSION_MAX_AGE = 7 days`. Every write of this
  cookie passes `SESSION_MAX_AGE`, flash writes included: the toast shares the
  cookie, and a write without it turned the session into one that ends when the
  browser closes.
- **Cookie names are per deployment.** `authCookieName` (`utils/cookie.ts`) appends
  `AUTH_COOKIE_SUFFIX` to `carbon`, `companyId`, `carbon-push`,
  `carbon-console-device` and `carbon-oauth-state`. US and EU production both set `DOMAIN` to `carbon.ms`, so
  with one name each region overwrote the other's cookie and failed its signature
  (EU has its own `SESSION_SECRET`), signing users out. EU sets the suffix (`eu`) on
  its ERP and MES; unset keeps the plain names. Changing `DOMAIN` instead is not a
  fix: the browser still sends the parent-domain cookie, and it changes the passkey
  `RP_ID`.
- `requireAuthSession` reads/validates; `getOrRefreshAuthSession` refreshes within
  `REFRESH_ACCESS_TOKEN_THRESHOLD` (10 min) of expiry via `refreshAccessToken`.
- `refreshAccessToken` refreshes one refresh token once: concurrent callers in a
  process share the GoTrue call, and later callers read its session from Redis
  (`auth:refresh:<sha256 of the token>`, 10 s, the local GoTrue reuse interval). Every
  loader and picker request on a page refreshes on its own, so without this a
  burst of realtime reloads near expiry hit GoTrue's per-IP refresh limit (429)
  and answered 503. A refused token is never shared.
- `destroyAuthSession` clears auth + company-id cookies, redirects to login.
- `clearAuthCookies` (which `destroyAuthSession` and the login loader's
  expired-session branch call) also ends this browser's push notifications: it
  reads the signed `carbon-push` cookie (`pushEndpointCookie`, set by
  `api+/push-subscription` when browser notifications are enabled), deletes every
  `pushSubscription` row of that endpoint with the service role, and clears the
  cookie. Every sign-out path therefore stops pushes in that browser. A cross-site
  navigation (`Sec-Fetch-Site: cross-site`, the login GET from another site's
  link) skips the cleanup, per the GET-write rule; such rows lapse anyway, because
  `notify` skips rows no page load has refreshed within a session's lifetime. The
  service-role client is imported inside that cleanup, not at module load, so
  importing `session.server` builds no Supabase client (the session tests mock
  `config/env` without the Supabase keys).
  `updateCompanySession` / `updateSessionConsole` switch active company / console mode.
- **Console mode belongs to the browser** (`carbon-console-device`, `session.server.ts`).
  The cookie is signed with `SESSION_SECRET`, on `DOMAIN` like `carbon` (the ERP and MES
  share it only when `DOMAIN` is set), `httpOnly`, for 1 year; its value is the company the browser is a terminal for.
  `setAuthSession`, which every path that mints a session calls (the `login`, `callback`
  (magic link, Google, Azure, SSO), `verify`, `unlock` and `refresh-session` routes, the
  passkey verify routes and `completeMfaChallenge`), sets `authSession.console` when the
  cookie names the new session's company, and `updateCompanySession` does the same on a
  switch into it. Neither reads the database: the MES middleware checks console mode is
  still on. So no sign-out escapes console mode: a Sign Out button, an expired session or
  a refresh failure ends the session, and the next sign-in starts in console mode with
  nobody pinned in. `clearAuthCookies` and `destroyAuthSession` leave the cookie alone.
  Only two places clear it (`clearConsoleDevice`): `x+/console.toggle.tsx` when the station
  leaves console mode, and `apps/mes/app/middleware/user.ts` when the company has console
  mode off (`isConsoleModeEnabledForCompany` is `false`: the flag is off, or the plan lacks
  the feature). There the middleware signs the terminal out (`destroyAuthSession`) and clears
  the device and pin cookies, so the browser lands on the sign-in page and nobody inherits
  the station session. `null` (the settings or the plan read failed) keeps the console
  session. `console.toggle` sets the cookie (`setConsoleDevice`) when console mode turns on,
  and the MES middleware sets it again on a console page read (never a write) while console
  mode is on, but only when `consoleDeviceNeedsRenewal` says so: the cookie is missing,
  names another company, or was issued more than 30 days ago (its value holds the company
  and `issuedAt`; a cookie from before holds the company alone and is renewed once). That
  binds terminals that entered before the cookie existed and keeps a working terminal
  inside its year. Renewing on every read let a read in flight while the station left
  console mode write the cookie back after the leave cleared it. One browser is one company's terminal: entering
  refuses while the cookie names another company, and leaving needs a console session, so
  no other company's session can clear the cookie.
  The cookie binds a browser, not an account: another browser or a private window signs
  the station account in outside console mode.
- **Console pin-in** (`@carbon/auth/console-pin.server`): which operator is pinned in
  at a console terminal lives in the `console-pin-<companyId>` cookie, SIGNED with
  `SESSION_SECRET` and bound to the company and the terminal's session user
  (`setConsolePinIn` / `clearConsolePinIn`). `resolveConsolePinIn` re-validates it on
  every request — the operator must still be an active employee of the company, with a
  `userToCompany` row of role `employee`, and `companySettings.consoleEnabled` still on
  (`pinInStands`) — and is memoized per read request. A pin-in that fails reads as
  nobody pinned in, so the PIN screen comes back. `console.toggle` clears the pin cookie
  both when console mode turns on and when it turns off. PINs
  are bcrypt hashes in `employeePin` (no API-role access; `set_employee_pin` /
  `verify_employee_pin` over the server's Kysely connection, via
  `@carbon/ee/console.server`). A pinned person passes gates with their own claims,
  so a PIN reset (`resetConsoleOperatorPin`, refusal in `pinResetRefusal`) needs
  Operators Edit for a console operator (`isConsoleOperator` and the company's
  Console Operator type), else also Accounts Edit + People Edit; only an Admin resets
  an Admin's PIN, and no caller resets the PIN of someone above them on any page
  (`readEffectiveAccess` levels vs the caller's claims). MES pin-in (`x+/console.pin-in.tsx`) consumes the
  per-operator `AccountLockout` attempt and the per-terminal `Ratelimit` token BEFORE
  verifying (refunding both on a non-guess), so a parallel burst cannot outrun the
  limits. `companySettings.consoleEnabled` is server-only: a trigger refuses API-role
  writes, and it only moves through `updateConsoleSetting` (`requireEntitlement`).
- **Console mode needs `SUPABASE_JWT_SECRET`.** The operator's client is signed with it.
  `updateConsoleSetting` refuses `consoleEnabled: true` without it
  (`CONSOLE_MODE_NEEDS_SECRET`, `@carbon/ee/console.server`), and so does the MES
  `x+/console.toggle.tsx`. A terminal already in console mode shows the blocking
  `ConsoleModeUnavailable` screen in the MES shell (`isConsoleModeAvailable`).
- **The ERP on a console terminal.** The ERP shell loader (`apps/erp/app/routes/x+/_layout.tsx`)
  does not redirect a console session to the MES. When `authSession.console` is the active
  company (the test `requirePermissions` makes), it returns `{ consoleTerminal: true }`
  and renders `ConsoleTerminal` (`apps/erp/app/components/ConsoleTerminal.tsx`): "This
  browser is a console terminal", with Open the MES and Sign out. Signing out there opens
  nothing: the device cookie brings the next sign-in back to console mode.

## MFA / TOTP (`mfa.server.ts`)

Supabase TOTP MFA, gated explicitly in app code (server-side sign-in runs through the
service role, so GoTrue's automatic AAL enforcement never fires). Factors live in
Supabase's `auth.mfa_factors` — no app table.

- **Gate at login**: ERP/MES `callback.tsx` and `passkey.authenticate.verify.ts` check
  `userHasVerifiedTotpFactor(userId)` after the first factor succeeds; enrolled users get
  their tokens parked via `setPendingMfaSession` (session key `"mfa"`, 10-min TTL) and a
  redirect to `/mfa` — the full `carbon` cookie is only minted after the challenge.
- **Active re-check**: `requireAuthSession` bounces any session without
  `AuthSession.mfaVerified` whose user has a verified factor to `/mfa` (covers sessions
  minted before enrollment). The factor lookup is Redis-cached (`mfa:factors:${userId}`,
  1h TTL, invalidated on enroll/unenroll/admin reset) and `oncePerRead`-memoized; it
  fails OPEN on lookup errors. Dev-bypass sessions are minted with `mfaVerified: true`.
- **`/mfa` routes** exist in all four apps (ERP/MES/starter `_public+/mfa.tsx`, academy
  `_auth+/mfa.tsx`); the shared action logic is `completeMfaChallenge(request, code)` in
  `session.server.ts`. Academy/starter have no callback gate — the re-check bounces them.
- **Token rotation**: every `challengeAndVerify` rotates the refresh token — any caller
  MUST re-issue the cookie from the returned session (`/mfa` routes, `api+/mfa.verify`,
  `api+/mfa.unenroll` all do). `refreshAuthSession` preserves `mfaVerified` like `console`.
- **auth-js gotcha**: `supabase.auth.mfa.*` reads the client's INTERNAL session, not the
  `Authorization` header override — `mfa.server.ts` seeds a fresh anon client via
  `auth.setSession` with the cookie's tokens.
- **Enrollment**: Account settings → Security (the modal pane
  `packages/account/src/ui/SecuritySettings.tsx`, data and passkey writes in
  `api+/account.security.ts`) → `api+/mfa.enroll` / `mfa.verify` / `mfa.unenroll` (unenroll requires a
  current code as step-up). The enroll→scan→verify state machine, the 6-slot code
  input, and the invalid-code copy are shared with the enforcement gate via
  `~/components/TotpEnrollment` (`useTotpEnrollment`, `OtpInput`,
  `INVALID_CODE_MESSAGE`) — change them there, not per surface. The QR carries
  `issuer` = `Carbon (<company name>)` so a phone can tell two Carbon tenants
  apart (the account line is the user's email, set by GoTrue). `sanitizeIssuer`
  strips colons: `otpauth://totp/{issuer}:{account}` uses one as its delimiter
  and the Key-URI spec forbids it in either field. The issuer is baked into the
  QR at enrollment — changing it does not update existing entries. Admin recovery:
  `x+/users+/employees.reset-mfa.$employeeId.tsx` (`{ "users.accounts": "Edit" }`) calls
  `adminDeleteTotpFactors` — factors are global to the auth user, so it affects
  every company the user belongs to.
- **Org enforcement**: `companySettings.requireMfa` (migration
  `20260816103045`) toggled from Settings → System → Security
  (`x+/settings+/security.tsx`); `CONTROLLED_ENVIRONMENT=true`
  forces it on and cannot be overridden (NIST 800-171 3.5.3). Enforced as a
  BLOCKING SCREEN in the ERP/MES shell loaders (`MfaEnrollmentRequired`), never a
  redirect — a redirect would have to allowlist the `api+/mfa.*` routes used to
  escape it, and any gap there is a lockout or a hole. Mirrors the ITAR gate.
  Scoped to the ACTIVE company only: a user in a company that does not require
  MFA is not gated, and the shell re-runs on company switch. Console sessions are
  exempt (a shared kiosk cannot complete a personal enrollment); SSO sessions
  (`authSession.ssoProviderId` set) are exempt too, including under
  `CONTROLLED_ENVIRONMENT` — the IdP owns MFA (see the SSO section); MES has no
  enrollment UI so its gate links to ERP.
- **Email**: `~/services/mfa-email.server.ts` owns both MFA emails
  (`MfaRequiredEmail` / `MfaEnabledEmail` in `@carbon/documents/email`).
  `sendMfaRequiredEmails` fires from the settings action on the **off → on
  transition only** (it re-reads `companySettings.requireMfa` first — the Switch
  re-submits on every flip), and batches active employees through
  `batchTrigger("send-email", …)` 25 at a time. It is additionally skipped when
  `CONTROLLED_ENVIRONMENT` — effective enforcement there is
  `CONTROLLED_ENVIRONMENT || requireMfa` and NOTHING ever writes the column, so
  it sits `false` while MFA is already mandatory; the column alone would read as
  a fresh transition and announce a requirement that predates the deployment.
  The Switch is `disabled` in that mode, but the action has no such guard, so
  this cannot live in the UI. `sendMfaEnabledEmail` fires from
  `api+/mfa.verify` — that route only ever verifies an ENROLLMENT (a login
  challenge goes through `completeMfaChallenge` on `/mfa`), so reaching it means
  a factor was just added. Both take a service-role client, and NEITHER goes
  through `trigger("notify", …)`: security mail must not be silenced by a
  `notificationPreference` opt-out or gated on the `EMAIL_NOTIFICATIONS` plan
  feature. Both swallow their own errors — enrollment and the setting flip must
  not fail because email did.
- **Admin visibility**: the `users_with_verified_mfa(company_id)` RPC
  (SECURITY DEFINER — `auth.mfa_factors` is unreachable from the SECURITY_INVOKER
  `employees` view) backs the Two-Factor column on employee accounts. It returns
  ids only, is scoped to the caller's companies, and returns nothing unless the
  company enforces MFA. **A migration that adds an RPC needs a PostgREST schema
  reload** or the function is invisible to the app.
- **Config**: local GoTrue MFA env in `packages/dev/docker/docker-compose.dev.yml`
  (`GOTRUE_MFA_TOTP_*`); `[auth.mfa]` in `config.toml` for hosted parity. API-key and
  OAuth/MCP token auth are machine paths and are not challenged.

## Permissions & RLS gating (`auth.server.ts` → `requirePermissions`)

`requirePermissions(request, gate, { bypassRls?, allowPortalAccounts? })` is
the gate behind every loader/action. It is internal to `@carbon/auth`: apps call `authorize`
(same module), which runs it and returns its result plus `api`, the service functions bound to
that caller (bound on first read; the ERP registers the binding with `registerCarbon`, which
calls `registerApi`). Two paths:

1. **`carbon-key` header present** → API-key auth (see below).
2. **Otherwise** → `requireAuthSession`, then `getUserClaims(userId, companyId)`.
   - Who passes is `admits(actor, companyId, gate, { allowPortalAccounts })`
     (`@carbon/database/access`), the caller check every gate shares: an employee of the
     company, then `holdsGate`; `{}` asks for nothing more. A session whose role in the
     active company is `customer` or `supplier` (portal accounts) is refused with a 403,
     and one with no role there is destroyed, unless the route passes the
     `allowPortalAccounts: true` option (any signed-in user). Portal accounts hold `documents_*`,
     `parts_view`, `sales_view`/`purchasing_view`, and `{}` admitted any session, so before
     this ~50 routes that read with the service role (file previews, job travelers, order
     and quote pages) served them. No route is theirs: portal pages are share links on
     the service role. Opted in: onboarding, company switch (erp/mes/starter),
     `api+/link.ts`, academy challenge — each acts on the user's own identity. A 403, not a
     redirect: there is no page in the apps to send them to.
   - Claims are `{ role, permissions }` for ONE company. `get_claims(uid, company)`
     returns `{ role, admin, grants, portal }` (the `permission` rows of the user and
     their employee type); `claimsFor(claims, companyId)` (`@carbon/database/access`) expands them
     per page, and `getUserClaims` narrows `role` to `CompanyRole`.
     TRANSITIONAL, both ways round for a rolling deploy: `get_claims` also returns the old
     `"<module>_<action>": [company]` keys, built from the effective MODULE grants (person
     beats role; Admin holds every action), so app pods from before page permissions keep
     working on a migrated database; current code ignores them. And `claimsFromJson(json,
     companyId)` reads the old shape (no `grants`: a database the permission migrations
     have not reached) as module grants in `companyId`, never cached (`isLegacyClaims`), so
     every caller must pass the company id or that window fails closed. Remove both once no
     deployed app version predates page permissions (PR #1958; the TRANSITIONAL comment in
     `packages/database/src/authz/helpers/get_claims.sql`). Cached in a **Redis**
     hash (`@carbon/kv`) at `getPermissionCacheKey(userId)` =
     `permissions:<REGISTRY_HASH>:<CLAIMS_CACHE_EPOCH>:<userId>`, one field per company, so
     `clearClaims([userId])` (`@carbon/auth/users.server`) clears every company. On a miss it
     reads `get_claims` (`getCarbonServiceRole`) and writes the field.
     `CLAIMS_CACHE_EPOCH` (`users.server.ts`) is a date string. Bump it when a migration
     changes grants: a migration cannot reach Redis, so a new epoch makes every user
     rebuild their claims once on the next request.
   - `getUserClaims` is additionally memoized **per read request** via
     `oncePerRead` (`@carbon/logger/context.server`), so the several loaders a
     page matches share one Redis GET. Read-gated on purpose: an action and its
     loader revalidation run in the same request, and memoizing there could let a
     gate pass on claims the action just revoked. The Supabase clients
     `requirePermissions` returns are memoized per request too (`oncePerRequest`),
     which needs no gate — a client is not database state.
   - The gate is `Partial<Record<PageId, GateLevel>>` (`Gate`, `@carbon/database/access`):
     `{ "inventory.receipts": "Edit" }`. Each entry is checked with `holdsGate`, which reads
     the highest action of its level, `<page>_<action>` (`inventory.receipts_update` for
     Edit). Two entries need both; a list of gates (`anyOf(pages, level)`) passes on any one,
     for a route several pages share (an item, a memo, a run).
   - On failure: if `role === null` destroy session → `/`. Otherwise the refusal carries a
     `needsAccess` reason (`routeRefusalReason`, `services/session-access.ts`, through `gateReason` in `@carbon/utils`) that names
     the pages the gate needs and the caller lacks. `refusalOutcome` picks the answer:
     1. A GET or HEAD, in an app that called `registerLoaderRefusal("in-place")` at
        start (the ERP, in `apps/erp/app/modules/carbon.server.ts`): throw a plain-text
        `Response` with status 403 whose body is `reasonText(reason)`. The URL stays. The
        ERP shell's `ErrorBoundary` (`apps/erp/app/routes/x+/_layout.tsx`) renders it in
        place with `RouteErrorBoundary`, and a resource route (a `file+` PDF link opened
        in a new tab) shows the same sentence instead of JSON.
     2. A POST where `staysOnForm(request)` is true (the Referer path equals the
        action's path): redirect back to the Referer with an "Access Denied" flash that
        carries the reason, so the form stays on screen. It cannot return `{ formError }`
        as `respond` does for a service-function refusal: `authorize` throws, and an
        action that throws anything but a redirect is replaced by the error boundary.
     3. Otherwise (MES loaders, a button that posts to an action-only route): redirect to
        the authenticated root with the same flash.
     The flash passes `{ reason }` to `error()`, never the user's claims. The terminal's
     own account refused on `{}` keeps the plain `forbidden` reason: no page would help.
     `staysOnForm` lives in `services/session-access.ts` and `./auth.server` re-exports
     it; `respond` (`@carbon/api/carbon.server`) imports it from there.
   - Returns `{ client, companyId, companyGroupId, email, userId, sessionUserId,
     consoleMode, caller, permissions, role }`. The `bypassRls: true` option + employee role returns a service-role client.
     In console mode with an operator pinned in, `client` is the operator's own RLS client,
     `getUserScopedClient(operatorId)`, memoized per request under
     `carbon:operator:<operatorId>`. So the operator's reads, writes and caller-mode
     postings are theirs. Otherwise it is a Bearer-authed `getCarbon(accessToken)` client
     (RLS enforced).
   - `consoleMode` is `authSession.console === companyId`. In console mode `userId`
     is the pinned operator from `resolveConsolePinIn`; `sessionUserId` is always the
     account the terminal is signed in with, kept for audit. Without
     `SUPABASE_JWT_SECRET` nobody reads as pinned in, because no operator token can be
     signed.
   - **Nobody pinned in.** In console mode with nobody pinned in, `requirePermissions`
     refuses with a 403 (`forbidden`, never a sign-out) unless the route passes the
     `consoleUnpinned: true` option (`unpinnedRefusal`). The MES routes that opt in keep
     the terminal itself running and write no business data: `middleware/user.ts`,
     `api+/session.heartbeat.ts`, `x+/console.pin-in.tsx`, `x+/console.pin-out.tsx`
     and `x+/location.tsx`, plus the three `display+` board loaders and
     `api+/system-status.ts` (a read, so an idle terminal shows an announcement).
   - **Leaving console mode** (`x+/console.toggle.tsx`) needs the pinned operator to be the
     terminal's own account (`userId === sessionUserId`) and to hold Settings › People at
     Edit; entering needs that page on the session user. Leaving hands the browser to that
     account, so another operator who holds the page is refused with a 403, and nobody
     pinned in gets the PIN pad. The rule is `consoleToggleRefusal`
     (`apps/mes/app/services/console-toggle.ts`), which also holds the gate
     (`consoleToggleGate`). The route passes it `consoleToggleActor(caller)`, and the
     shell's `canToggleConsoleMode` passes the middleware's `userContext` as is, so
     neither picks the acting user. Entering also needs a console PIN on the session user
     (`verifyEmployeePin` without a `pin`, `@carbon/ee/console.server`), else a 403: the
     terminal could never be left. `consoleToggleRefusal` takes that answer
     (`{ leaving: false, stationHasPin }`), so the shell hides the switch too. Sign Out buttons do not escape: the device cookie
     (Sessions, above) puts the next sign-in back in console mode. A station account that
     cannot pin in is freed from the ERP by setting its PIN; turning console mode off for
     the company signs every terminal out. Proven by
     `e2e/database/mes/console-toggle.test.ts` (the real action and middleware).
     The 403 body carries `refusal: "consoleUnpinned"` (`consoleUnpinnedBody`,
     `utils/console-unpinned.ts`). The MES shell's `ErrorBoundary` detects it with
     `isConsoleUnpinnedRefusal` and renders the shell with the PIN pad over an empty
     page; any other error there keeps `RootErrorBoundary`. Page loaders stay refused.
   - The pinned operator decides access: `sessionAccess` (`services/session-access.ts`)
     checks the gate against the operator's claims, and `permissions` / `role` are the
     operator's, so every gate built from `authorize` (service functions, MES checks
     such as the assembly "complete all steps" override) asks the person acting. The
     terminal's session user must still be an employee of the company (`{}`). Do not
     re-read claims after `authorize` (`getUserClaims(userId, …)`): use its
     `permissions`. Entering console mode (`x+/console.toggle`) runs outside console
     mode, so the session user's grants decide it.
   - **No API keys in the MES.** `userMiddleware` (`apps/mes/app/middleware/user.ts`)
     refuses an API key (`caller === "apiKey"`) with a 403 on every `x+` and `display+`
     route, and `erpPosting` refuses an API key's client: the signed call to the ERP
     cannot carry the key, so its postings would run as the system. MES `api+` routes
     outside the middleware still admit a key and write through its RLS client.
   - **Known gap: browser-side writes.** A few MES components write from the browser
     with the terminal's own Supabase client, not the operator's: the operation notes
     insert (`Chat.tsx`, `jobOperationNote`) and the storage uploads of a File or
     Inspection step (`Step.tsx`, `BatchRecordModal.tsx`) and of a suggestion image
     (`Suggestion.tsx`). The database checks them against the terminal account. Their
     rules admit any employee of the company (`jobOperationNote` is `create:
     "employee"` in the authz manifest; the uploads go to the company's own bucket), so
     the result is the same as for the operator; a note still names the operator in
     `createdBy`, which the browser sets. Moving them to server actions on the operator's
     client closes the gap.

Claims cache must be invalidated when permissions change. Grant writes go through
`writeAccessGrants` (`@carbon/ee/permissions.server`), which clears it; the deactivation
flows (`users.server.ts`: `deactivateAs(role, …)` behind `deactivateCustomer` /
`deactivateSupplier`, `deactivateEmployeeAs(db, …)` behind `deactivateEmployee`, and
`deactivateUser`, which picks one by role) clear it themselves. The employee branch
(`deactivateEmployeeAs`) runs its writes in one Kysely transaction on the `db` its caller
passes (`ctx.asSystem.pg` in a service function, `getJobDatabaseClient()` in the
`user-admin` job; joined through `withTransaction` when it is already one). It calls
`lockActiveAdmins` (`@carbon/database/access-write`) first and refuses to deactivate the
last active Admin with `lastAdminRefusal` (`@carbon/database/access-write`), returned as
`refused: true` on its `DeactivationResult`: the ERP maps it to `forbidden`, the
`user-admin` job reports it skipped, and nothing logs it as an error; a
membership change elsewhere (invite accept, SSO provisioning) calls `clearClaims([userId])`.
A company switch or a new company clears nothing: one field per company, so neither leaves
a field stale.

## API key auth

`carbon-key: <key>` header. `requirePermissions` hands it to `authorizeApiKey(rawKey, gate, request)`, which the v1 API and the MCP endpoint call with the key they read. It authenticates it with
`authenticateApiKey(rawKey)` (`auth.server.ts`), the one path every key takes (the
postings' `authorizePostingCaller` calls it too). It is memoized per request, so the rate
limit counts a request once however many gates it meets. It reads via `getApiKeyRecord`
(`packages/auth/src/services/api-key.server.ts`): a **30s Redis cache** at
`apikey:auth:<keyHash>`. Unknown keys are cached too (the literal `"null"`), so a bad key
hammering the endpoint doesn't hammer Postgres. Redis being down falls through to
the DB. Busting: every grant write of a key goes through `writeAccessGrants`
(`@carbon/ee/permissions.server`), which calls `bustApiKeyCache` after it commits
(`createApiKey` / `updateApiKey` write the key's grants through it, after the
key row, so an expiry or limit edit is busted too); `revokeApiKey`
(`settings.server.ts`, API Keys at Edit) calls `deleteApiKey`
(`@carbon/ee/api-keys.server`), which deletes the row over `db` with
`RETURNING "keyHash"`, refuses `notFound` when no row went, and calls
`bustApiKeyCache` after the delete commits. So a scope change or revocation takes effect immediately; the worst-case lag for any other
writer is the 30s TTL. Then:

- Reject if `expiresAt` passed (401).
- Rate-limit via `checkApiKeyRateLimit` (`@carbon/database/ratelimit`, Postgres function
  `check_api_key_rate_limit`) using per-key `rateLimit` + `rateLimitWindow`
  (`"1m"|"1h"|"1d"`). 429 with `X-RateLimit-*` + `Retry-After` headers on exceed.
  The same function also holds a company to a per-minute total across all its keys:
  `companyPlan.apiRateLimit`, or **60** when that is NULL or the company has no
  `companyPlan` row (`v_default_company_limit`, migration `20261015143857`). It sums the
  keys' counters for the current minute, each capped at its own limit so requests refused
  on one key do not lock out the others. No separate table — so deleting a key drops its
  share, and a key on an hourly/daily window is not counted (none exist). A company
  refusal returns the company's limit as `limit`. Pinned by
  `e2e/database/sql/api-key-rate-limit.test.sql`.
- **Raising a limit is a support operation, not a setting.** One key: `apiKey.rateLimit`
  (set through `saveApiKey`; the Data API cannot write `apiKey`, and the company total
  is the real ceiling). A company: `companyPlan.apiRateLimit`, which only the
  service role writes (the table has a SELECT policy and no other) and which company
  backups never carry. A key's limit above its company's total is capped by the total.
  Both are read per request through the 30s key cache. Only a company with a
  `companyPlan` row (every paying Cloud company) can be given an override: do not insert
  one just for this, since `company-cleanup` treats a plan row as a paying company. The
  Stripe `customer.subscription.deleted` webhook deletes the row, override included;
  the subscription sync upserts named columns only, so a plan change keeps it.
- `lastUsedAt` is written by `check_api_key_rate_limit` itself, at most once a minute per
  key, so the Node path and the edge functions both record it. (The app used to build
  this update with `void client.from(…).update(…)`, which never sends: a supabase-js
  builder only runs when awaited.)
- Scope check: the key's `permission` rows (`apiKeyId`), embedded in the
  `getApiKeyRecord` select and expanded into `record.permissions` (`claimsFor`); the
  gate is checked by `admits`, after the plan gate. A key with no grants fails every
  check, `{}` included — no grants is NOT full access. 403 on failure.
- Cloud edition: Starter-plan companies are blocked from API access (Business+ only),
  except `STRIPE_BYPASS_COMPANY_IDS`. The plan comes from the cached `getCompanyPlanId`
  (see `billing-system.md`), so a plan change made outside the Stripe sync can take up to 5 minutes to bite.
- Returns a `getCarbonAPIKeyClient(apiKey)` client (RLS resolves company via header).

Key hashing: `hashApiKey` = `createHash("sha256")` hex (same in Node ERP and Deno edge
functions). Raw key is shown once; only `keyHash` is stored.

## OAuth 2.0 server (MCP remote connector)

ERP exposes an OAuth 2.0 AS for use as a remote Claude/MCP connector. Routes under
`_oauth+/` (`authorize.tsx`, `token.tsx`, `register.ts`) plus discovery at
`[.]well-known.oauth-authorization-server.ts` and `[.]well-known.oauth-protected-resource.ts`.

- PKCE: `code_challenge` on authorize (required for public clients), verified S256-only
  with `code_verifier` on token.
- Dynamic client registration (`POST /oauth/register`) writes to the **`oauthClient`**
  table. It is open by design (MCP clients self-register) but rate-limited per IP
  (100/hour), and the rules live in `~/services/oauth.server.ts`:
  `isAllowedRedirectUri` admits https, http only on a loopback host, or a
  private-use scheme, never a fragment; `supportedScope` keeps only `mcp:tools`.
  Only `client_secret_post` and `none` are accepted as `token_endpoint_auth_method`
  (what discovery advertises; `/token` never reads a Basic header).
- **Authorize** (`authorize.tsx`) requires Edit on Settings → API Keys and employee role in
  the SELECTED company (`companiesToAuthorize`), not just the session's active one, and
  refuses an API-key caller (`caller === "apiKey"`, 403) in the loader and the action: a
  key acts as its creator, so consenting with one would mint a token carrying the
  creator's full access. `token.tsx` and `register.ts` authenticate no caller. It
  re-checks the redirect URI with `isRegisteredRedirectUri` (registered AND still
  allowed — clients registered before the rules existed are held to them too). The
  consent page shows the redirect host only once it passes that check.
- **Refresh tokens rotate** on every use (the update matches the OLD hash, so one of
  two concurrent refreshes loses) and die after 30 days idle (`isRefreshTokenIdle`:
  `expiresAt` + 30 days — no extra column). There is no revocation endpoint.
- A token carries no permissions of its own: the MCP endpoint re-checks on every
  request that the user is still an `employee` of the token's company and gates each
  operation on that user's live permissions (see `mcp-tools-reference.md`).
- Tables: `oauthClient`, `oauthCode`, `oauthToken` (all PK `xid()`, scoped by
  `companyId`/`userId`). Columns are plain TEXT, but **access tokens, refresh tokens, and
  client secrets are SHA-256 hashed at the app layer before storage** via
  `hashOAuthSecret` (`auth.server.ts`). Lookups hash the incoming value and compare.
- MCP endpoint (`apps/erp/app/routes/api+/mcp+/_index.ts`): a `Bearer` token not
  prefixed `crbn_` is an OAuth token — `findOAuthToken` (hash lookup + expiry), the
  per-user rate limit, then `oauthContext` (company group, claims, user
  client, in parallel; the employee check is `admits` on the claims), both in `api+/v1+/lib/authenticate.server.ts` beside
  `apiKeyContext` (`authorizeApiKey`). A `crbn_` bearer is rewritten to `carbon-key` API-key auth.
  `companyId`/`userId` always come from the token row.

## Schema (newest migrations; `packages/database/supabase/migrations`)

- `user` / `userPermission` (`id`, `permissions` JSONB) — seeded by the
  `create_public_user()` trigger (`on_auth_user_created` on `auth.users`) — which
  SKIPS inserting when the email already belongs to a different `user` row (the
  SSO duplicate case; the callback migration owns it). `userPermission` now holds
  only customer and supplier portal keys (`get_claims` → `portal`).
- `permission` — every employee and API-key grant: one row per subject
  (`employeeTypeId` = role, `userId` = person override, `apiKeyId` = key, exactly
  one set) on a page or, with `page` NULL, a whole module, at a `level`
  (None/View/Create/Edit/Full). Unique per (company, subject, module, page).
  Written only through `writeAccessGrants` (`@carbon/ee/permissions.server`:
  entitlement, ownership, the modules a subject may hold, a key never above its
  writer — `keyGrantsAboveActor` against the caller's claims as authorised, Admin
  and the system exempt, lowering always allowed — one transaction over
  `replaceGrants` / `removeGrant` from `@carbon/database/access-write`, cache
  clearing and the audit event). Deactivation (`@carbon/auth` `users.server.ts`)
  still deletes a person's rows by itself, over the caller's Kysely handle. RLS has a
  SELECT policy only, so an API role cannot write a grant; the `check_employee_type_change`
  interceptor likewise refuses an API-role change to `employee.employeeTypeId`.
- `userToCompany` — junction, PK `(userId, companyId)`, `role` enum
  `'employee' | 'supplier' | 'customer'`.
- `ssoConnection` — SAML SSO tenant binding (see the SSO section): PK
  `(id, companyId)`, `providerId` UNIQUE,
  `metadataUrl`/`metadataXml` (exactly one, CHECK), `active`, `requireSso`.
  SELECT: employee role; writes: `settings_update`.
- `ssoDomain` — DNS-verified email domain claims: PK `(id, companyId)`,
  composite FK → `ssoConnection`, `UNIQUE("companyId","domain")` + partial unique
  `("domain") WHERE status='verified'` (first-to-verify-wins), `verificationToken`,
  `status` (`ssoDomainStatus` enum: `pending|verified`), `verifiedAt`. Same RLS split as
  `ssoConnection`.
- `apiKey` — `keyHash` (unique), `keyPreview`, `name`, `companyId`, `createdBy`, `scopes`
  JSONB, `rateLimit` (default **20**; keys created before `20261002153217` keep 60), `rateLimitWindow` (default `'1m'`), `expiresAt`,
  `lastUsedAt`. The old plaintext `key` column was dropped. RLS has SELECT and DELETE
  policies only: a key is created and updated by `saveApiKey` (`@carbon/ee/api-keys.server`,
  Kysely, inside `writeAccessGrants`), so an API role cannot rewrite a key's `keyHash` and
  take over its grants.
- `apiKeyRateLimit` — UNLOGGED, PK `(apiKeyId, windowStart)`, `requestCount`.
- RLS/RPC functions: `get_claims`, `get_company_id_from_api_key`, `get_api_key_scopes`,
  `check_api_key_rate_limit`, `create_public_user`.

## Config (`packages/env/src/index.ts`, re-exported by `@carbon/auth`)

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`,
`SESSION_SECRET`, `SESSION_KEY` (`"auth"`), `SESSION_MAX_AGE`,
`REFRESH_ACCESS_TOKEN_THRESHOLD`, `DOMAIN`, `RATE_LIMIT`, `CarbonEdition`,
`STRIPE_BYPASS_COMPANY_IDS`, `IS_VERCEL`, Turnstile + OAuth-provider keys.

## Gotchas

- `getUserClaims` swallows Redis errors and falls back to the DB; a stale cache is the
  usual cause of a refusal after a permission change — call `clearClaims`, or bump
  `CLAIMS_CACHE_EPOCH` when a migration changed grants.
- `verifyAuthSession` (the `requireAuthSession(request, { verify: true })` path) caches
  only its **positive** verdict in Redis for 60s, keyed by a SHA-256 of the access
  token. Negatives are never cached — `getAuthAccountByAccessToken` also returns null
  on a transient network error. Bounds how long a deleted/deactivated account keeps
  being accepted; signing out never revoked a live access token anyway.
- ERP code imports `getUserClaims` from `@carbon/auth/users.server`; the ERP used to
  carry a drifted copy that missed the cache TTL. Don't reintroduce one.
- Service-role clients bypass RLS — only use behind `bypassRls` + employee role.
- An API key with no grants denies, not grants. Don't assume empty = full access.
- Edition matters: Enterprise rejects unknown-user login; Cloud gates API keys by plan
  and enforces the bot check (BotID on Vercel, Turnstile elsewhere).
