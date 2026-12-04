# integrations-gateway — Agent Guide

The integrations gateway, served at integrations.carbon.ms: one Onshape App Store listing in front of several Carbon instances (app.carbon.ms, app.eu.carbon.ms). Onshape frames the gateway's panel page; the gateway asks each instance over a signed lookup whether the Onshape company is connected there, frames that instance's own `/onshape/panel`, sends Onshape the panel's `applicationInit` and relays messages both ways. It has no sign-in and stores nothing beyond an in-memory cache. A Go program, standard library only, no module dependencies.

Design: `.ai/specs/2026-11-22-integrations-gateway.md`. Instance side (lookup route, company ids saved at connect, panel `frame-ancestors`): `packages/ee/src/onshape/AGENTS.md` → Integrations gateway. Protocol: `apps/integrations-gateway/docs/protocol.md`. Deployment: `apps/integrations-gateway/docs/deploy.md`. Test record: `apps/integrations-gateway/docs/local-test.md`.

## Layout

```
apps/integrations-gateway/
├── cmd/gateway/           # the binary: env → config → web.Server
├── cmd/fakeinstance/      # stand-in instance: answers lookups per company id, serves a stub panel
├── cmd/fakeonshape/       # stand-in for Onshape's client: frames the gateway, speaks applicationInit/SELECTION
├── cmd/instances/         # prints the instance list (-markdown for the README table)
├── internal/instances/    # THE instance list (US, EU): code, never configuration
├── internal/config/       # environment parsing; production refuses to start without every lookup secret
├── internal/onshape/      # Onshape's query parameters, trusted `server` origins, the query forwarded to the panel
├── internal/lookup/       # sign.go (HMAC canonical string), client.go, resolver.go (parallel fan-out + cache)
├── internal/cache/        # TTL cache (positive and negative TTLs)
├── internal/web/          # HTTP server, CSP, JSON request log, templates/, static/ (relay.js, gateway.css)
├── internal/fakeinstance/ # the fake instance's handlers
├── web/src/relay.ts       # browser relay; esbuild → internal/web/static/relay.js (committed; make relay)
├── scripts/local-sim.sh   # fakes + gateway + stand-in in one command; local-sim-stop.sh
├── Dockerfile             # static binary + Lambda Web Adapter; repo-root context (Dockerfile.dockerignore)
└── sst.config.ts          # one Lambda + API Gateway stack per region
```

## Rules

- No sign-in, no database, no session. Identity, tokens and data stay on the instances.
- Never log the query string: it carries Onshape's document, element, user and company ids. `internal/web/logging.go` logs method, path, status, timing, mode, instance and reason.
- The instance list is code. Adding an instance: `internal/instances`, its `GATEWAY_LOOKUP_SECRET_<ID>` and, on the instance, `INTEGRATIONS_GATEWAY_SECRET` plus `INTEGRATIONS_GATEWAY_ORIGINS`.
- The lookup protocol is shared with `packages/ee/src/onshape/lib/gateway-signature.ts`. Change both sides in one PR and keep the test vector (`internal/lookup/lookup_test.go`, `gateway-signature.test.ts`) passing on both.
- Every frame ancestor is checked by the browser: an instance nested under the gateway inside Onshape must allow the gateway's origin and `https://*.onshape.com`.
- Standard library only. A module dependency is a decision for the Head of Engineering, not a convenience.
- `GATEWAY_INSTANCES` and `GATEWAY_EXTRA_FRAME_ANCESTORS` exist for local runs and the stand-in; never set `GATEWAY_INSTANCES` in production.
- `relay.js` is generated: edit `web/src/relay.ts`, run `make relay`, commit both.

## Verification

```bash
make test             # gofmt, go vet, go test ./... (the Gateway job in .github/workflows/check.yml)
scripts/local-sim.sh  # then http://localhost:4200/?companyId=c1 (c2, both, fail, none, nobody)
US_URL=http://localhost:3000 scripts/local-sim.sh   # the local Carbon as US; see docs/local-test.md
make image            # docker build from the repo root, as build-images.yml does
```

## Deploy

`build-images.yml` publishes `carbon/integrations-gateway:<sha>` on release branches. Deploys are by hand from this directory (`pnpm exec sst deploy --stage …`, env in `apps/integrations-gateway/docs/deploy.md`); the gateway is not in `deploy.yml` or the release image manifest yet.
