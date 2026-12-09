# @carbon/auth

## Rules no test proves yet

- `authorize` answers a customer or supplier portal session with a 403, and destroys a session that has no role in the company.
- `authorize` hands out the service role client only for `bypassRls` and a caller whose role is employee; anyone else gets the RLS client.
- Every membership or role write outside `writeAccessGrants` clears the user's claims itself (`clearClaims`). Nothing fails when one forgets.

## Domain terms

- Member — a user whose role in the company is employee, or an API key holding some grant there. A key with no grants is admitted nowhere.
- Portal account — a customer or supplier user. A member of the company with a few permissions, but no route of the apps is theirs.
- `allowPortalAccounts` — admits any signed-in user whatever their role. Only for a route that acts on the user's own identity (onboarding, company switch), never one that returns company data.
- Caller — `"session"` or `"apiKey"`, with `permissions` and `role` as `authorize` read them. Use those; do not read the claims again.
- Console operator — on an MES console the pinned operator's claims pass the gate and `userId` is the operator. `sessionUserId` stays the terminal account, which must still be an employee (`sessionAccess`).
- Claims cache — Redis, one field per company per user. A stale entry is the usual cause of a wrong "Access Denied". A company switch clears nothing.

## Never

- Build a Supabase client in a route, or use the service role client where `authorize` did not pass with `bypassRls`. Company scoping is then yours: the service role skips RLS.
- Pass `allowPortalAccounts` on a route that returns company data, or treat a key with no grants as full access.
- Write a client factory that does not pass `requestFetch()`, or change a user's membership or role without `clearClaims`.
- Return or log a raw API key. Only its hash is stored (`hashApiKey`).
- Remove `securityMiddleware` from a root `middleware`, write on GET without `rejectCrossSiteNavigation`, or add a path to `CROSS_ORIGIN_ENDPOINTS` for a webhook: servers send no `Origin`.

Ask before changing an auth provider, the session cookie, the OAuth server routes or MCP token resolution.
