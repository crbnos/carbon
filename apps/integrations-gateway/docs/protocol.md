# Lookup protocol

How the gateway asks an instance "is this Onshape company connected here". The gateway routes; the instance classifies.

## Request

- `GET {instance}/api/integrations/onshape-v2/lookup?onshapeCompanyId=<id>`
- Header `X-Carbon-Gateway-Timestamp`: unix time in seconds, decimal.
- Header `X-Carbon-Gateway-Signature`: `v1=` + lowercase hex HMAC-SHA256 of the canonical string, keyed with the instance's `INTEGRATIONS_GATEWAY_SECRET`.
- Canonical string, four lines joined by `\n`: timestamp, method (`GET`), path (`/api/integrations/onshape-v2/lookup`), raw query without `?` exactly as sent (`onshapeCompanyId=<url-encoded id>`).
- The gateway never follows a redirect; a redirect would drop the signed query.

## Response

- `200 {"connected": true}` or `200 {"connected": false}`, `Cache-Control: no-store`. Nothing else is returned: no Carbon company id, no names.
- `400`: `onshapeCompanyId` missing.
- `401`: signature missing, wrong, or timestamp more than 300 s from the instance's clock. The gateway reports it as `instance rejected the gateway signature`, which means the secrets differ.
- `404`: the instance has no `INTEGRATIONS_GATEWAY_SECRET`; the route does not exist there.
- Any other status, a timeout or an unreadable body is a lookup failure.

## How the gateway uses the answers

- All instances are asked in parallel, each within `GATEWAY_LOOKUP_TIMEOUT`.
- A failure counts as "no" for routing and is logged as its own event (`event=lookup_failed`, `instance=<id>`), counted on `/healthz`.
- Exactly one yes: that instance's panel is embedded, no choice shown.
- Two yes: the user chooses; the choice is remembered in the browser per Onshape company and offers a switch link.
- No yes and at least one failure: the user chooses (never an error page).
- No yes and no failure: "not connected yet", linking each instance's Settings → Integrations.
- No Onshape company id in the URL: the user chooses; the browser's last choice is reused.
- Answers are cached per instance and company: yes for `GATEWAY_CACHE_TTL` (10 min), no for `GATEWAY_NEGATIVE_CACHE_TTL` (1 min). Failures are not cached.

## Test vector

- Secret `test-secret`, timestamp `1700000000`, `GET`, path `/api/integrations/onshape-v2/lookup`, query `onshapeCompanyId=abc123`.
- Signature `v1=4a45f8164242c4b84bd124c2163de62148580c92064a2350540144afccb3fe8d`.
- Asserted by `internal/lookup` (Go) and `packages/ee/src/onshape/lib/gateway-signature.test.ts` (instance).

## What the instance saves

- At v2 connect, the instance reads the connecting admin's Onshape companies (`GET /api/v10/companies`) with the new grant and stores every id as `metadata.onshapeCompanyIds` on the `onshape-v2` (or `onshape-v2-government`) `companyIntegration` row.
- The lookup matches that array on active rows.
- A new grant drops the stored ids before the save, so a reconnect under another Onshape account cannot keep stale ones.
- Saving every company the admin belongs to is safe: a match only picks which instance's panel to show, and that panel still requires the instance's own sign-in.
