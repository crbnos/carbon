# Onshape panel (`onshape-v2`, `onshape-v2-government`)

## Rules no test proves yet

- A failed read of the release's open change notice refuses the plan or the push; it never opens a second notice (`findOpenReleaseNotice`).
- The panel is framed only by onshape.com, or by exactly the `baseUrl` of an active Government connection on this instance (`getConfiguredOnshapePanelOrigin`).
- A panel session never changes company in place: a switch mints a new token and deletes the old one (`switchPanelSessionCompany`).

## Domain terms

- Four connections — two sync connections and two panel connections, each its own `companyIntegration` row, one active per pair. The rule is app-level (`getConflictingOnshapeConnection`); no constraint backs it. Each pair is its own Onshape OAuth app with its own env variables.
- Government — Onshape Government has no App Store. The customer creates a private OAuth app and enters its `baseUrl` and client in the settings (`isOnshapeCustomerAppIntegrationId`).
- Panel namespace — `ONSHAPE_V2_INTEGRATION_ID`. Pass it to every panel read and write; it resolves the company's active panel row, either id. A bare `"onshape"` literal in panel code is a bug.
- Panel link — an `externalIntegrationMapping` row under the panel namespace means "the panel pushes to this item". A sync connection's item row is BoM Explorer bookkeeping; the panel never reads or deletes it.
- Panel session — the `carbon` cookie is SameSite=Lax and never reaches an iframe, so a popup mints a `cps_` token held in sessionStorage. It holds identity only, never a Supabase token: each request signs a short-lived user token. It names one company.
- Plan and apply — PLAN reads Onshape and Carbon and stores the plan; APPLY writes it and makes no Onshape call. A cancelled review has spent its reads; a private app's calls bill the owner's yearly API quota.
- Active methods are never edited. A push writes into a Draft, reused only when the panel made it from the current Active method.
- Source state — a hash of element microversions per workspace. A document's own microversion changes on any edit, a drawing's included, so it cannot say whether a part changed.

### Onshape API facts

- `/parts` gives every part the document's microversion, which any edit moves, a drawing edit included. An element's own microversion moves only with that element, and an assembly's also with its parts (`packages/ee/src/onshape/lib/source-state.ts`).
- A BOM template or a language can relabel a column but never change its `propertyName` or id, and Onshape's own properties have the same id in every company. Match columns by id or `propertyName`, the label last (`ONSHAPE_PROPERTIES`, `packages/ee/src/onshape/panel/standard-sources.ts`).

## Never

- Write the whole `companyIntegration.metadata` from an earlier read. Several writers share it; use `patchIntegrationState` or a key-scoped update.
- Refresh a `modelUpload` row in place. Changed bytes get a new row; the preview, the compacted file and the assembly graph are keyed by its id.
- Add a polled endpoint, or one the export compares states with, to `DEV_CACHEABLE_PATHS` (`ONSHAPE_DEV_CACHE`). The cache key is the path alone.
- Let the panel document scroll. `apps/erp/app/routes/onshape+/_layout.tsx` owns the scroll; under the app shell the root becomes a scroll container and a Radix Select snaps it and closes. Never add `min-h-screen` or `min-h-dvh`.

## How it connects

- jobs — exports run in Inngest; only `onshape-fetch` takes the assembler's concurrency slots. The Onshape webhook wakes a waiting translation.
