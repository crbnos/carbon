# @carbon/auth

Who the caller is and what they may do: sessions, the route gate, API keys, MFA and passkeys, the Supabase client factories, and the security middleware. The one auth source for every app.

## The rules are the test titles

```bash
cd packages/auth && pnpm exec vitest list
```

- Who a gate admits (`admits`, `holdsGate`) is tested where it is written: `packages/database/src/access/`.
- Integration tests of grants, keys and deactivation: `tests/integration/users/`. The caller check of a posting and OAuth consent: `tests/integration/platform/`.
- The conformance checks on route gates: `ci/checks/src/conformance/authz/`.

## Rules no test proves yet

- `authorize` answers a customer or supplier portal session with a 403, and destroys a session that has no role in the company.
- `authorize` hands out the service role client only for `bypassRls` and a caller whose role is employee; anyone else gets the RLS client.
- A request's clients share one limit of 8 calls in flight (`requestFetch`).
- `rejectCrossSiteNavigation` throws a 403 for a cross-site navigation. Its decision, `isCrossSiteNavigation`, is tested; the throw is not.
- `mustConfirmScan` lets a GET writer write at once only for `same-origin` or `same-site` (`isNavigationFromThisSite`); `none`, `cross-site` and a missing header ask. `markedToConfirm` marks a forwarded link without `_routes`; the values it adds for the confirm to show come from the link, so the page that shows one checks it first.
- Every membership or role write outside `writeAccessGrants` clears the user's claims itself (`clearClaims`). Nothing fails when one forgets.
- An operator is pinned in only while they are an active employee with an active user and an employee membership, and the company's console mode is on, all read in one statement (`loadPinEligibility`).

## Where to start reading

- The gate of every loader and action: `authorize` in `src/services/auth.server.ts`.
- What a refused gate answers (a 403 in place, back to the page a write came from, or home with a flash) and the pages it names: `refusalOutcome`, `routeRefusalReason` (`src/services/session-access.ts`); the page a write came from: `pageReferer` (`src/utils/http.ts`). Whether a refused save stays on its form: `staysOnForm` (`src/utils/http.ts`), read by `respond` (`@carbon/api`).
- A key without a `carbon-key` header (the v1 API, MCP): `authorizeApiKey`; the shared authentication of any key: `authenticateApiKey` (`packages/auth/src/services/auth.server.ts`).
- Clients bound to the request: `requestFetch` in `src/lib/supabase/client.server.ts`.
- The claims cache: `getUserClaims`, `clearClaims` in `src/services/users.server.ts`.
- Session and MFA re-check: `requireAuthSession`, `completeMfaChallenge` (`packages/auth/src/services/session.server.ts`).
- CSRF, CSP and headers: `securityMiddleware`; its pure decisions are in `src/lib/security.ts`.
- Auth events for the SIEM (`authEvent` field): `logAuthEvent` in `src/services/auth-events.server.ts`. A refusal logs through `logPermissionDenied`, once per request.

## Domain terms

- Gate — pages and levels, named through `Permissions` (`@carbon/database/access`): `Permissions.Inventory.Receipts.Edit` is `{ "inventory.receipts": "Edit" }`. `Permissions.all(...)` needs every gate, `Permissions.some(...)` any one; `anyOf(pages, level)` only for a page list the code computes (`ITEM_PAGES`, `pagesOf(module)`). `{}` asks only for membership. No gate names a module.
- Member — a user whose role in the company is employee, or an API key holding some grant there. A key with no grants is admitted nowhere.
- Portal account — a customer or supplier user. A member of the company with a few permissions, but no route of the apps is theirs.
- `allowPortalAccounts` — admits any signed-in user whatever their role. Only for a route that acts on the user's own identity (onboarding, company switch), never one that returns company data.
- Caller — `"session"` or `"apiKey"`, with `permissions` and `role` as `authorize` read them. Use those; do not read the claims again.
- Console operator — on an MES console the pinned operator's claims pass the gate, `userId` is the operator and `client` is the operator's own RLS client (`getCarbonAsUserForRequest`). `sessionUserId` stays the terminal account, which must still be an employee (`sessionAccess`).
- `allowUnpinnedConsole` — admits a console terminal with nobody pinned in; without it that terminal gets a 403 the MES shell turns into the PIN pad (`refusesUnpinnedConsole`). Only for a route that keeps the terminal running and writes no business data. The 403's `reason.code` is `consoleUnpinned`; read it with `isConsoleUnpinned`.
- Claims cache — Redis, one field per company per user. A stale entry is the usual cause of a wrong refusal. A company switch clears nothing. A migration cannot reach Redis: the deploy sends `carbon/permission-cache.flush` after migrations apply, the new ERP sends it again once its boot Inngest self-sync succeeds (on Vercel, `ci/src/post-deploy.ts` does), and the `permission-cache-flush` job drops every entry (`flushAllClaims`).
- Bound client — a server client built during a request is cancelled with it on a read and counts against its limit. Outside a request it is unbound.
- `getCarbon` — the browser-safe client, bound to nothing. On the server use `getCarbonForRequest`.
- `error()` — logs the failure it returns. Its message is the log template, so it is a fixed sentence, never the error's own text. A refusal the person must fix passes `null` and is not logged as an error.

## Never

- Build a Supabase client in a route, or use the service role client where `authorize` did not pass with `bypassRls`. Company scoping is then yours: the service role skips RLS.
- Pass `allowPortalAccounts` on a route that returns company data, or treat a key with no grants as full access.
- Write a client factory that does not pass `requestFetch()`, or change a user's membership or role without `clearClaims`.
- Return or log a raw API key. Only its hash is stored (`hashApiKey`).
- Remove `securityMiddleware` from a root `middleware`, write on GET without `rejectCrossSiteNavigation` (or, behind a printed code, `mustConfirmScan`), or add a path to `CROSS_ORIGIN_ENDPOINTS` for a webhook: servers send no `Origin`.

Ask before changing an auth provider, the session cookie, the OAuth server routes or MCP token resolution.

## How it connects

- Every app — routes call `authorize`; the root `middleware` holds `securityMiddleware`, then `maintenanceMiddleware`.
- erp — registers its service functions with `registerApi`, so `authorize` returns them bound to the caller as `api`.
- @carbon/database — owns the gate types and `admits`. Auth calls it.
- @carbon/ee — imports auth, never the reverse. SAML SSO, the Onshape panel's own gate (`authorizePanel`) and `writeAccessGrants` live there.
- @carbon/logger — the request scope the clients and memos are bound to.
- @carbon/kv — Redis for the claims and API-key caches.
- @carbon/account — the MES and the starter reach the ERP's account routes through `proxyToErp`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/auth
```

## Design records

- Architecture, sign-in flows, claims caching: `.claude/rules/authentication-system.md`
- Console terminal: `packages/auth/docs/console-terminal.md`
