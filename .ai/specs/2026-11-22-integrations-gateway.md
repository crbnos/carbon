# Integrations gateway: one Onshape App Store listing for several instances

> Status: in-progress
> Author: Raul Soonawala
> Date: 2026-11-22
> Code: `apps/integrations-gateway` (gateway); `packages/ee/src/onshape/lib/gateway*.ts` and `apps/erp/app/routes/api+/integrations.onshape-v2.lookup.ts` (instance side)

## TLDR

Carbon Cloud runs on two instances, app.carbon.ms and app.eu.carbon.ms. An Onshape App Store app has one set of URLs. So today each instance has its own Onshape app, and only one of them is the public listing. The integrations gateway is the one public origin, `integrations.carbon.ms`. When an engineer opens the Carbon panel in Onshape, the gateway asks each instance whether that Onshape company is connected there. The lookup is signed. The gateway then frames that instance's own `/onshape/panel`, sends Onshape the panel's startup message, and relays messages both ways. The instances keep identity, tokens and data. The gateway has no sign-in and stores nothing beyond an in-memory cache. The instance side is three things: a signed lookup route, the admin's Onshape company ids saved at connect, and the gateway's origin in the panel's `frame-ancestors`.

## Overview diagram

```mermaid
sequenceDiagram
    participant O as Onshape (cad.onshape.com)
    participant G as Gateway (integrations.carbon.ms)
    participant US as app.carbon.ms
    participant EU as app.eu.carbon.ms
    O->>G: GET /onshape/panel?companyId=…&documentId=…
    par signed lookup
        G->>US: GET /api/integrations/onshape-v2/lookup?onshapeCompanyId=…
        G->>EU: GET /api/integrations/onshape-v2/lookup?onshapeCompanyId=…
    end
    US-->>G: {connected: true}
    EU-->>G: {connected: false}
    G-->>O: page that frames the US /onshape/panel
    G->>O: postMessage applicationInit (for the panel)
    O->>G: SELECTION, …
    G->>US: relayed to the nested panel
    US->>US: sign-in popup, status, push: panel ↔ instance, no gateway
```

## Problem Statement

- An Onshape App Store app is defined by one OAuth URL, one callback set and one extension action URL per context.
- Carbon Cloud has two instances, so it has two Onshape apps. The US app is the public listing. The EU app is an Integrated app that customers cannot find in the store.
- Onshape approves and rate-limits per app. A listing per instance does not scale, and every new instance would need its own approval.
- The same wall applies to every marketplace Carbon lists on later. Slack is phase 2. So the fix is a general front door, not an Onshape exception.
- From the customer's side: one app. Sign in, pick the company, and everything works as before.

## Proposed Solution

One public gateway in front of every cloud instance. The Onshape company decides the instance. The user chooses only when it cannot.

### Journeys

An admin connects Onshape, once per Carbon company:

1. In the App Store, click Get on the one Carbon listing.
2. Onshape opens the gateway's start page. It offers Carbon US and Carbon EU.
3. The choice opens Settings → Integrations → Onshape V2 on that instance. Sign in there if needed.
4. Click Install. Give consent in Onshape's popup. Onshape returns to that instance's own callback.
5. The instance reads the admin's Onshape companies through the new connection and saves their ids.

The gateway is not involved after step 2. An admin who starts from Carbon skips steps 1 to 3, as today.

An engineer opens the panel:

1. Onshape loads the gateway's panel page with the document, element, part, company and user ids.
2. The gateway asks both instances. One says yes.
3. The gateway embeds that instance's panel and posts `applicationInit` to Onshape.
4. The engineer signs in through the instance's own popup, once.
5. Status and pushes go from the panel to its instance. Later opens use the gateway's cache.

Other cases:

- Connected on both instances: the page offers Carbon US and Carbon EU. The browser remembers the pick per Onshape company. A footer link switches.
- Connected nowhere: "Carbon isn't connected to this Onshape company yet", with the two admin links.
- A lookup fails, or Onshape passes no company id: the choice page, never an error page. The failure is its own log event and health counter.
- One instance says yes and the other lookup fails: that instance's panel, with the switch link, because the failed instance may hold a connection too.

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| What routes the panel | The Onshape company id that Onshape appends to the extension URL | Present on every open; needs no user input. Revised 2026-11-19 from a sign-in-based design |
| When the user chooses | Start page; both instances say yes; a lookup fails with no yes; no company id | Only when routing cannot decide. localStorage remembers the pick, and it works in the partitioned iframe under cad.onshape.com |
| Gateway sign-in | None | The gateway never sees an email, code, passkey response or token. Google, Azure, passkeys and TOTP stay as they are on each instance |
| Who sends `applicationInit` | The gateway page, with Onshape's `server` as the target origin | The nested panel's own copy is addressed to Onshape's origin and never crosses two frames. Onshape sends nothing until it accepts one |
| Lookup authentication | HMAC-SHA256 over `ts\nGET\npath\nrawQuery`; timestamp within 300 s; one secret per instance | No session or user. The route answers only `{connected: bool}`, so a stolen secret learns only whether an id is connected |
| What the lookup matches | `metadata.onshapeCompanyIds` on active panel grants, saved at connect from `getCompanies` | Saving every company the admin belongs to is safe: a wrong match grants nothing, because the panel still needs the instance's sign-in |
| How the lookup reads metadata | SQL function `onshape_panel_connection_exists`, SECURITY INVOKER, over RPC | `companyIntegration.metadata` is `json`. PostgREST's containment filter fails with `json @> unknown` |
| Language | Go, standard library only | Sid, 2026-11-19. Static binary, no module dependencies |
| Where the code lives | `apps/integrations-gateway` in this repo | Decided 2026-11-22 after one day as its own repo. The instance half is here regardless, so protocol and route paths change in one PR. `apps/assembler` already shows a non-TypeScript service with its own image and SST stack |
| Hosting | AWS Lambda through SST, one stack per region (us-east-1, eu-central-1), one container image with the Lambda Web Adapter | Mirrors the assembler. $0 idle. The same binary serves plain HTTP locally |
| Routing between regions | Cloudflare Load Balancing with geo steering and failover on `/healthz` | DNS and the proxy stay on Cloudflare. Rejected: Cloudflare Containers (1–3 s cold starts, a Worker still needed), Go on Workers through TinyGo (community-maintained, partial `reflect`), Route 53 latency records (the hostname would leave Cloudflare) |
| Logging | One JSON line per request: mode, instance, reason, timings; never the query string | The query carries Onshape's document, element, user and company identifiers |
| Instance list | Code (`internal/instances`), printed by `go run ./cmd/instances` | Routing cannot drift from the deployments. `GATEWAY_INSTANCES` overrides it for local runs only |
| Panel `frame-ancestors` | Adds every origin in `INTEGRATIONS_GATEWAY_ORIGINS` (space-separated) | The browser checks every ancestor. A staging and a production gateway coexist during a rollout |
| Extra gateway frame ancestors | `GATEWAY_EXTRA_FRAME_ANCESTORS` for a local stand-in only; `sst.config.ts` refuses it on a `prod-*` stage | Each extra origin may frame the gateway and is trusted as Onshape's `server`, so its messages reach the real panel |

## Data Model Changes

No tables. Two migrations on the panel integration metadata:

- `20261204231924_onshape-v2-company-ids.sql`: adds `onshapeCompanyIds` (array of strings) to the `onshape-v2` and `onshape-v2-government` integration jsonschemas.
- `20261204232024_onshape-panel-connection-lookup.sql`:

```sql
CREATE OR REPLACE FUNCTION onshape_panel_connection_exists(onshape_company_id TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT EXISTS (
    SELECT 1 FROM "companyIntegration"
    WHERE "id" IN ('onshape-v2', 'onshape-v2-government')
      AND "active"
      AND ("metadata"::jsonb -> 'onshapeCompanyIds') ? onshape_company_id
  );
$$;
```

The route calls it with the service role. Through PostgREST it answers under the caller's own RLS. No `REVOKE EXECUTE`: it crashes the backend (`.claude/rules/authz-manifest.md`).

## API / Service Changes

Instance, this repo:

- `GET /api/integrations/onshape-v2/lookup?onshapeCompanyId=<id>` (`apps/erp/app/routes/api+/integrations.onshape-v2.lookup.ts`). No session. Headers `X-Carbon-Gateway-Timestamp` (unix seconds) and `X-Carbon-Gateway-Signature: v1=<hex>`. Answers: 200 `{"connected": true|false}`; 401 bad or stale signature; 400 blank id; 404 when `INTEGRATIONS_GATEWAY_SECRET` is unset; 500 failed read. Every answer is `Cache-Control: no-store`.
- `verifyGatewaySignature` (`packages/ee/src/onshape/lib/gateway-signature.ts`) checks the signature in constant time. Both sides assert the same test vector: secret `test-secret`, timestamp `1700000000`, query `onshapeCompanyId=abc123`.
- `storeOnshapePanelCompanyIds` (`packages/ee/src/onshape/lib/gateway.server.ts`) runs after the integration settings save stores the grant. It reads `getCompanies` with the new grant and patches `metadata.onshapeCompanyIds` (strings only, each once, sorted). A failure is logged and the connection stands. `onshapeGrantPatch` removes the ids with `onshapeCompanyId`, so a reconnect under another Onshape account keeps no stale ids.
- `apps/erp/app/routes/onshape+/panel.tsx`: `frame-ancestors` adds every valid origin from `INTEGRATIONS_GATEWAY_ORIGINS` (`getIntegrationsGatewayOrigins`, `parseGatewayOrigins`). The route logs an entry that is not a plain origin once and skips it.
- Env (`packages/env/src/schema.ts`, group `onshapeV2`): `INTEGRATIONS_GATEWAY_SECRET` (secret), `INTEGRATIONS_GATEWAY_ORIGINS`.

Gateway, `apps/integrations-gateway`:

- Routes: `GET /` (start page); `GET /onshape/panel?…` (modes `embed` and `choose`; reasons `both`, `lookup-failed`, `no-company`, `not-connected`); `GET /healthz`; `GET /static/…`.
- Env: `GATEWAY_LOOKUP_SECRET_US` and `GATEWAY_LOOKUP_SECRET_EU` (required in production); `GATEWAY_LOOKUP_TIMEOUT` (3 s); `GATEWAY_CACHE_TTL` (10 m); `GATEWAY_NEGATIVE_CACHE_TTL` (1 m); `GATEWAY_EXTRA_FRAME_ANCESTORS` (also trusted as Onshape `server` origins, for a local stand-in); `GATEWAY_INSTANCES` (local runs only); `PORT` or `GATEWAY_ADDR`.
- Relay (`web/src/relay.ts`, bundled to `internal/web/static/relay.js`): posts `applicationInit` to the parent addressed to `server`; forwards parent → panel and panel → parent; remembers a chosen instance per Onshape company.
- Protocol: `apps/integrations-gateway/docs/protocol.md`. Deployment: `docs/deploy.md`. Test record: `docs/local-test.md`.

## Closest Sibling

`apps/assembler`: a service in another language with its own `Dockerfile` (repo-root context, `Dockerfile.dockerignore` beside it), its own `sst.config.ts` on Lambda with the Lambda Web Adapter, and its own `build-images.yml` job. The gateway copies that shape. Deviations:

- No `package.json`: the gateway runs the root's `sst`.
- Not in `deploy.yml` and not in the release image manifest until a staging stage exists.
- A `Gateway` job in `check.yml` runs its tests. The assembler has no tests in CI.

## UI Changes

No ERP UI changes; the panel is unchanged. The gateway renders four pages: start, embed (with an optional switch footer), choose, and not connected. They follow Onshape's `theme` parameter and are styled by `internal/web/static/gateway.css`.

## Acceptance Criteria

Shown locally and inside cad.onshape.com on 2026-11-21 (`apps/integrations-gateway/docs/local-test.md`):

- [x] Onshape frames the gateway. The lookup routes by Onshape company. The real panel renders nested, and `server` reaches it intact.
- [x] The sign-in popup opens from the nested frame. The session survives close and reopen.
- [x] Both connected → choice page. Explicit choice, remembered choice and the switch link work.
- [x] Onshape's selection messages reach the nested panel through the relay. So Onshape accepted the gateway's `applicationInit`.
- [x] Not connected → admin links. Lookup failure → choice page, counted on `/healthz`.
- [x] Connect on the instance saves the Onshape company ids. Status and a push succeed through the gateway.
- [x] Lookup route: 401 unsigned, 401 stale, 200 on real data. `frame-ancestors` comes from `INTEGRATIONS_GATEWAY_ORIGINS`.

Still open:

- [ ] Staging stage deployed. The Onshape test app's extension points at it. The same journeys pass against a deployed gateway (cold starts, CSP with real hostnames).
- [ ] `prod-us`, `prod-eu` and the Cloudflare Load Balancer deployed. The public app's extension URL moved to the gateway.
- [ ] One shared Onshape app with both instances' callbacks.
- [ ] One-off backfill of `onshapeCompanyIds` on existing US connections. EU companies reconnect once.
- [ ] Safari checked (storage partitioning and the popup).
- [ ] Data-handling statement for customers before EU go-live: what the gateway sees, where it runs, what it stores and logs.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| Lookup secret mismatch after a rotation | Med | `error=instance rejected the gateway signature` gets its own alarm. Rotate one instance at a time |
| An instance down or slow | Med | 3 s timeout; a failure counts as no; the choice page keeps the engineer moving. `lookup_failed` is alarmed per instance |
| Onshape changes the parameters it appends | Low | Placeholders read as empty. The choice page is the fallback |
| An EU user outside Europe routed through us-east-1 | Low | Named in the data-handling statement. The gateway stores nothing |
| Lambda cold start on a panel open | Low | 512 MB static binary. Measure on staging before deciding on provisioned concurrency |
| A customer connected on both instances picks the wrong one | Low | The footer switch link. The choice is per browser and per Onshape company |

## Open Questions

> These gate deployment and the public listing, not the code review.

- [ ] Onshape's terms for one listed app that serves several tenants. Sid raised it on 2026-11-19. Onshape's partner manager asked for a detailed support ticket on 2026-11-03; nobody has filed it.
- [ ] Whether the gateway image joins `carbon-images` and `deploy.yml` once staging exists, or stays a hand-run SST deploy.
- [ ] The US backfill: a script run once, or a job.

## Changelog

- 2026-11-19: decisions above taken (routing by Onshape company, no gateway sign-in, Go, Lambda per region, Cloudflare geo steering).
- 2026-11-21: built as its own repository. The relay test passed with fakes, with the real local panel, and inside cad.onshape.com, including connect, status and a push through the gateway.
- 2026-11-22: moved into `apps/integrations-gateway`; spec created.
