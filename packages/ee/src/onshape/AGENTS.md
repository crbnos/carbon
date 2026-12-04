# Onshape panel (`onshape-v2`, `onshape-v2-government`)

A Carbon panel inside Onshape. Users push parts, assemblies and releases from Onshape into Carbon items, BOMs, models and drawings; Carbon never pulls on its own. The older sync connections (`onshape`, `onshape-government`) share the client and the export jobs.

## The rules are the test titles

```bash
# Plans, properties, releases, sessions, the client, token refresh
cd packages/ee && pnpm exec vitest list src/onshape
# The export, fetch and attach jobs
cd packages/jobs && pnpm exec vitest list src/inngest/functions/integrations/onshape
# Connections and released files, against a real database
cd tests && pnpm exec vitest list integration/integrations/onshape
```

- The method write refusals the push shares with the BOM editor: `apps/erp/app/modules/items/items.service.test.ts` (`methodWriteRefusal`).

## Rules no test proves yet

- A stored plan lives 15 minutes, bound to its company and user. APPLY takes it with GETDEL just before the first write (`PANEL_PLAN_TTL_SECONDS`, `packages/ee/src/onshape/lib/panel-plan-store.ts`).
- A failed read of the release's open change notice refuses the plan or the push; it never opens a second notice (`findOpenReleaseNotice`).
- A release item the notice cannot take is deleted again and reported (`stageChangeNoticeItem`).
- A manual BOM line is taken over only when its item type matches (`claimManualMethodLine`).
- The panel is framed only by onshape.com, by exactly the `baseUrl` of an active Government connection on this instance (`getConfiguredOnshapePanelOrigin`), or by an origin in `INTEGRATIONS_GATEWAY_ORIGINS` (`getIntegrationsGatewayOrigins`).
- A panel session never changes company in place: a switch mints a new token and deletes the old one (`switchPanelSessionCompany`).
- Panel routes refuse a non-employee with 401 or 403, never a redirect (`authorizePanel`).
- An existing item takes "everyPush" values in the item page's order: replenishment, method, sourcing, tracking, unit, MPN (`interlockItemFields`).

## Where to start reading

- The panel: `packages/ee/src/onshape/panel/Panel.tsx`; its routes are `apps/erp/app/routes/api+/integrations.onshape.panel.*`.
- The writes: `pushOnshapePart`, `pushOnshapeAssembly`, `pushOnshapeRelease`, `saveOnshapePropertyMap` (`apps/erp/app/modules/settings/settings.server.ts`).
- A plan: `buildAssemblyPlan` (`packages/ee/src/onshape/panel/plan.ts`).
- The client: `getOnshapeClient` (`packages/ee/src/onshape/lib/client.ts`).
- The exports: `runOnshapeElementSync` (`packages/jobs/src/inngest/functions/integrations/onshape-element-sync.ts`).

## Domain terms

- Four connections — two sync connections and two panel connections, each its own `companyIntegration` row, one active per pair. The rule is app-level (`getConflictingOnshapeConnection`); no constraint backs it. Each pair is its own Onshape OAuth app with its own env variables.
- Government — Onshape Government has no App Store. The customer creates a private OAuth app and enters its `baseUrl` and client in the settings (`isOnshapeCustomerAppIntegrationId`).
- Panel namespace — `ONSHAPE_V2_INTEGRATION_ID`. Pass it to every panel read and write; it resolves the company's active panel row, either id. A bare `"onshape"` literal in panel code is a bug.
- Panel link — an `externalIntegrationMapping` row under the panel namespace means "the panel pushes to this item". A sync connection's item row is BoM Explorer bookkeeping; the panel never reads or deletes it.
- Panel session — the `carbon` cookie is SameSite=Lax and never reaches an iframe, so a popup mints a `cps_` token held in sessionStorage. It holds identity only, never a Supabase token: each request signs a short-lived user token. It names one company.
- Plan and apply — PLAN reads Onshape and Carbon and stores the plan; APPLY writes it and makes no Onshape call. A cancelled review has spent its reads; a private app's calls bill the owner's yearly API quota.
- Owned line — a BOM line a push wrote, known by its mapping row. Pushes diff owned lines and leave other manual lines alone.
- Active methods are never edited. A push writes into a Draft, reused only when the panel made it from the current Active method.
- Source state — a hash of element microversions per workspace. A document's own microversion changes on any edit, a drawing's included, so it cannot say whether a part changed.
- Release push — items at the released revision, staged under one Draft change notice. Releasing the notice activates them.

### Onshape API facts

- `/parts` gives every part the document's microversion, which any edit moves, a drawing edit included. An element's own microversion moves only with that element, and an assembly's also with its parts (`packages/ee/src/onshape/lib/source-state.ts`).
- A BOM template or a language can relabel a column but never change its `propertyName` or id, and Onshape's own properties have the same id in every company. Match columns by id or `propertyName`, the label last (`ONSHAPE_PROPERTIES`, `packages/ee/src/onshape/panel/standard-sources.ts`).

## Integrations gateway

`apps/integrations-gateway` (Go) serves one Onshape listing for several instances: it asks each instance whether an Onshape company is connected there, then frames that instance's `/onshape/panel`.

- Connect saves the admin's Onshape company ids as `metadata.onshapeCompanyIds` (`storeOnshapePanelCompanyIds`, best effort); a new grant drops them (`onshapeGrantPatch`).
- `apps/erp/app/routes/api+/integrations.onshape-v2.lookup.ts` answers `{ connected }` only, to the gateway's HMAC (`verifyGatewaySignature`); 404 without `INTEGRATIONS_GATEWAY_SECRET`.
- `packages/ee/src/onshape/lib/gateway-signature.test.ts` and `apps/integrations-gateway/internal/lookup/lookup_test.go` share one test vector: change both sides in one PR.

## Never

- Search `companyIntegration.metadata` with a PostgREST containment or path filter. The column is `json`, which has no `@>` operator; read it in a SQL function called over RPC (`onshape_panel_connection_exists`).
- Write the whole `companyIntegration.metadata` from an earlier read. Several writers share it; use `patchIntegrationState` or a key-scoped update.
- Send a PostgREST `.in()` list sized by CAD data without `selectInBatches`. The gateway refuses a request line over about 4 KB. Never build an `.or()` string from CAD values.
- Refresh a `modelUpload` row in place. Changed bytes get a new row; the preview, the compacted file and the assembly graph are keyed by its id.
- Add a polled endpoint, or one the export compares states with, to `DEV_CACHEABLE_PATHS` (`ONSHAPE_DEV_CACHE`). The cache key is the path alone.
- Let the panel document scroll. `apps/erp/app/routes/onshape+/_layout.tsx` owns the scroll; under the app shell the root becomes a scroll container and a Radix Select snaps it and closes. Never add `min-h-screen` or `min-h-dvh`.

## How it connects

- items — items, revisions, make methods and their write refusals; the item card is `ExternalSourceCard` (`apps/erp/app/components/ExternalSource.tsx`).
- settings — the panel's operations, OAuth install and callbacks, connection conflicts.
- jobs — exports run in Inngest; only `onshape-fetch` takes the assembler's concurrency slots. The Onshape webhook wakes a waiting translation.
- billing — `onshape-v2` is internal-only on Cloud until early access (`isIntegrationComingSoon`).
- change notices — a release's items and Drafts carry the notice id.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `.ai/specs/2026-08-28-onshape-app.md`
- `.ai/specs/2026-11-22-integrations-gateway.md`
- User docs: `docs/content/docs/integrations/cad.mdx`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/onshape-panel.md`, which loads for those files and points here.
