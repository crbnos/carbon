---
paths:
  - "packages/auth/**"
  - "apps/erp/app/routes/_public+/**"
  - "apps/erp/app/routes/_oauth+/**"
  - "apps/erp/app/routes/api+/mcp+/**"
  - "apps/erp/app/routes/api+/kanban*"
  - "apps/mes/app/routes/x+/start.$operationId.tsx"
  - "apps/mes/app/routes/x+/end.$operationId.tsx"
  - "apps/mes/app/middleware/user.ts"
  - "packages/react/src/ScanConfirmation.tsx"
---

# Authentication System

Sign-in, sessions, MFA, SAML SSO, API keys and the OAuth server for MCP, across every app. The route gate and the claims cache are in `packages/auth/AGENTS.md`; the console pin-in is in `packages/auth/docs/console-terminal.md`.

## The rules are the test titles

```bash
# Sessions, MFA, bot check, cookies, API-key cache, claims cache
cd packages/auth && pnpm exec vitest list
# SAML SSO: domains, identities, provisioning
cd packages/ee && pnpm exec vitest list src/sso
# OAuth redirect URIs, scopes, refresh tokens, consent companies
cd apps/erp && pnpm exec vitest list app/services/oauth.server
# Database: grants, keys, deactivation, SSO; then consent and posting callers
cd tests && pnpm exec vitest list integration/users
cd tests && pnpm exec vitest list integration/platform/oauth-consent integration/platform/posting-caller
```

- The company and per-key API limits: `tests/integration/sql/api-key-rate-limit.test.sql`.

## Rules no test proves yet

- A required MFA enrollment is a blocking screen in the ERP and MES shells, for the active company only; console and SSO sessions are exempt (`MfaEnrollmentRequired`).
- `verifyAuthSession` caches only an accepted token, for 60 seconds.
- `sendMfaRequiredEmails` sends only on the off-to-on change, and never under `CONTROLLED_ENVIRONMENT`.
- `users_with_verified_mfa` answers nothing unless the company requires MFA.
- An `auth.sso_domains` row without a `ssoDomain` claim is refused (`enforce_sso_domain_claim`).
- The MES `userMiddleware` refuses an API key with a 403 on every `x+` and `display+` route.

## Where to start reading

- Session read, refresh and MFA re-check: `requireAuthSession`, `refreshAccessToken` (`packages/auth/src/services/session.server.ts`).
- TOTP: `packages/auth/src/services/mfa.server.ts`.
- SAML SSO: `packages/ee/src/sso/`, and the SSO branch of `apps/erp/app/routes/_public+/callback.tsx`.
- API keys: `authenticateApiKey`, `getApiKeyRecord`, `check_api_key_rate_limit`.
- OAuth server: `apps/erp/app/services/oauth.server.ts` and `apps/erp/app/routes/_oauth+/`.
- Login bot check: `resolveBotProtection`, `verifyBotProtection`.

## Domain terms

- Claims — `get_claims` for one company: role, admin flag, grants, portal keys. Cached in one Redis hash per user (`getPermissionCacheKey`, keyed by the registry hash; flushed after migrations by `flushAllClaims`), one field per company, and memoized per read request only.
- Bot protection — one provider per process from `BOT_PROTECTION`: BotID on Vercel, Turnstile with both keys, or none. A BotID throw fails open; an unreachable Turnstile fails closed.
- Cookie names per deployment — `authCookieName` adds `AUTH_COOKIE_SUFFIX` to the auth cookies. EU sets `eu`, because US and EU share `DOMAIN`.
- Session — the `carbon` cookie, 7 days, refreshed within 10 minutes of expiry. One refresh per token is shared through Redis.
- MFA / TOTP — Supabase TOTP factors, checked in app code because sign-in runs through the service role. Enrolled users finish at `/mfa` (`completeMfaChallenge`). `CONTROLLED_ENVIRONMENT` forces `requireMfa` on. Enrollment UI: `packages/account/src/ui/TotpEnrollment.tsx`.
- SSO — Enterprise with `sso` in `AUTH_PROVIDERS` (`isSsoEnabled`). A domain routes SSO only once verified by DNS; the first company to verify it wins. The verified owner controls identity for that domain across the instance. The IdP owns MFA.
- API key — stored only as `hashApiKey`. Its record is cached 30 seconds, and a grant write or revoke clears it. Cloud companies also share a per-minute total.
- OAuth token — the MCP remote connector's credential. It carries no permissions; each request re-checks the user's live claims in the token's company.
- CSRF and CSP — the strict Content-Security-Policy is sent as `Content-Security-Policy-Report-Only`, so it blocks nothing yet (`setStrictContentSecurityPolicy`). React Router checks the origin only on document and `.data` actions, never on a resource route: every `api+` action relies on `securityMiddleware` alone.
- Printed codes — a GET writer behind a printed code (a traveler's start and end, a kanban card) writes at once only for a request a Carbon page started (`isNavigationFromThisSite`: `same-origin` or `same-site`). Anything else asks: a phone's camera or lens app (`cross-site`), Safari opening an iPhone Camera link, a bookmark or a typed address (`none`), and a browser that sends no `Sec-Fetch-Site` (plain http). `mustConfirmScan` redirects such a link to itself marked to confirm; the writer writes nothing while the mark is there and shows the scan with `ScanConfirmation` (`@carbon/react`), whose confirm posts to the route's action. The mark rides in the URL because Back, a reload, a revalidation and the return from sign-in, MFA or unlock all arrive from this site, so it must be set before anything can send the person to sign in. In the ERP the route calls `mustConfirmScan` before `authorize`: copy `apps/erp/app/routes/api+/kanban.$id.tsx`. In the MES the layout's `userMiddleware` authorizes before any route runs, so it marks the paths `isScanWriterPath` lists (`apps/mes/app/utils/kanban.ts`); a new MES writer joins that list and calls `mustConfirmScan` in its loader, as `apps/mes/app/routes/x+/start.$operationId.tsx` does. A link that forwards to a writer from this site (the ERP kanban Start and Complete cards) calls `mustConfirmScan` before `authorize` and passes the mark on with `markedToConfirm`, with the card's kanban ID, which the MES shows only when that card is linked to the operation's job. An API key's GET of such a link also gets the confirm: a program calls the operation (`scanKanban`).
- GET writers left unguarded on purpose — `apps/erp/app/routes/api+/link.ts` (the company switch from email links: webmail clicks arrive cross-site) and `apps/erp/app/routes/api+/integrations.stripe-connect.connect.ts` (Stripe's refresh link sends the browser there from stripe.com). Do not add the guard, and do not copy either as a pattern.
- Self-signup blocklist — Cloud only: a new self-signup on a free email domain is refused (`isSelfSignupBlockedForEmail`).

## Never

- Use a service-role client unless `authorize` passed `bypassRls` for an employee: it skips RLS, so company scoping is then yours.
- Treat an API key with no grants as full access, or pass `allowPortalAccounts` on a route that returns company data.
- Change a membership or role without `clearClaims`.
- Write on a GET without `rejectCrossSiteNavigation`, or without `mustConfirmScan` behind a printed code; drop `securityMiddleware`; or add a webhook to `CROSS_ORIGIN_ENDPOINTS`.
- Classify a session as SSO with `getSsoProviderIdFromUser`. Use `getSsoProviderIdFromSession`, which reads the session's `amr`.
- Start BotID in the browser where the server cannot verify it. The page uses the loader's `botProtection` value in `useBotProtection`.
- Write the session cookie without `SESSION_MAX_AGE`, flash writes included.
- Change `DOMAIN` to separate two deployments' cookies. Set `AUTH_COOKIE_SUFFIX`.
- Keep the old tokens after a TOTP verify. Re-issue the cookie from the returned session.
- Enforce MFA with a redirect, or send security mail through `trigger("notify")`.
- Write a `permission` row outside `writeAccessGrants`, or an `apiKey` row outside `saveApiKey`. RLS gives the API roles no write on either.
- Consent OAuth with an API key, store an OAuth token or secret unhashed (`hashOAuthSecret`), or take an MCP caller's company or user from anything but the token row.
- Give a cross-company domain-verify conflict its own message: it would tell who verified which domain.
- Widen `allowsBypassSignIn`: `DEV_BYPASS_EMAIL` signs in on a dev server or a local test build only.
- Memoize claims across an action, re-read claims after `authorize`, or copy `getUserClaims` into an app.
- Cache a rejected `verifyAuthSession` verdict: a network error also reads as null.
- Insert a `companyPlan` row to raise a company's API limit: `company-cleanup` treats a plan row as a paying company.

## How it connects

- @carbon/auth — owns sessions, MFA, the gate and the API-key path.
- @carbon/ee — SSO, `writeAccessGrants`, `saveApiKey`, console PINs.
- @carbon/database — `get_claims`, `admits`, `check_api_key_rate_limit`.
- @carbon/kv — Redis for claims, the key cache, refresh sharing and MFA factors.
- @carbon/account — the Security pane enrolls TOTP and passkeys.
- erp — the public routes, the OAuth server and the MCP endpoint.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/auth
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `packages/auth/AGENTS.md`, `packages/account/AGENTS.md`
- Identity graph: `.claude/rules/user-employee-job-relationships.md`
- MCP tools: `.claude/rules/mcp-tools-reference.md`
