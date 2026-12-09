---
paths:
  - "apps/erp/app/routes/api+/mcp+/**"
  - "apps/erp/app/routes/api+/v1+/lib/**"
  - "packages/ee/src/mcp/**"
  - "scripts/generate-mcp.ts"
  - "scripts/lib/service-fn-metadata.ts"
  - "scripts/lib/build-manifest.ts"
  - "scripts/lib/id-lookups.ts"
---

# Carbon ERP MCP Server

## The rules are the test titles

```bash
# Manifest, search, describe, result format, the API's procedures
cd apps/erp && pnpm exec vitest list app/routes/api+/mcp+ app/routes/api+/v1+
# The engine: both protocol eras, the entitlement lock
cd packages/ee && pnpm exec vitest list src/mcp
# Id lookups and the manifest's cache inputs
cd ci/checks && pnpm exec vitest list src/id-lookups src/manifest-cache-inputs
# Download links
cd apps/erp && pnpm exec vitest list app/modules/documents/documents.download-links
# The service-function gate, row rules and transactions, against a real database
cd tests && pnpm exec vitest list integration/platform/service-fn
```

- API key rate limits: `tests/integration/sql/api-key-rate-limit.test.sql`.
- Download tokens: `packages/auth/src/lib/download-token.server.test.ts`.

## Rules no test proves yet

- An OAuth connector is limited to 60 calls a minute per user, in Redis (`OAUTH_RATE_LIMIT` in `apps/erp/app/routes/api+/mcp+/_index.ts`).
- A write recorded against a person refuses every actor but a user and takes the person from `ctx.actor.userId` (`production_startOperationTimer`, `production_endOperationTimer`).
- `scripts/check-workflow-catalog.ts` fails on a workflow catalog step that names a tool that does not exist.

## Where to start reading

- The route: `apps/erp/app/routes/api+/mcp+/_index.ts`, then `serveMcpRequest` (`packages/ee/src/mcp/server.ts`).
- One entry for every server-side caller (MCP, the in-app agent, workflows): `callOperation` (`apps/erp/app/routes/api+/v1+/lib/call.server.ts`), then `runServiceFn`.
- The generator: `buildServiceFnTools` (`scripts/lib/service-fn-metadata.ts`), `linkIdLookups` (`scripts/lib/id-lookups.ts`).
- Search and output: `createNameComparator`, `formatMcpResult`, `unknownArguments`.

## Domain terms

- Auth — an OAuth bearer token, or an API key (`crbn_…`). `companyId` and `userId` always come from the credential. An OAuth connector's calls run on its user's live permissions in the token's company; an API key acts as its creator, within its scopes.
- Rate limits — per API key, and on Carbon Cloud per company across its keys (`companyPlan.apiRateLimit`). Carbon staff raise both for a bulk load.
- Token-lean output — MCP answers a list as CSV, capped at `MCP_MAX_ROWS` rows and `MCP_MAX_CHARS` characters; the HTTP API and the other `callOperation` callers get the exact data. On real rows CSV costs about half the tokens of compact JSON.
- File uploads — two steps, so the bytes never pass through the model: a per-record upload URL tool returns a signed URL, the client PUTs the bytes, then `documents_insertUploadedDocument` (or `items_insertModelUpload` for a CAD model) registers the row. A document URL is signed as the caller, so it needs a user token: it works on the OAuth path, not with an API key. A model URL is signed as the system into `temp-staging`.
- File downloads — a link, never the bytes. `documents_getDocumentDownloadUrl` returns a /download/<token> link that names the key's creator and expires after `FILE_LINK_SECONDS`, so it cannot outlive a revoked key. A record's file has one READ per upload tool; the service role signs it (`signRecordFileUrl`), because an API key is not a storage user.

## Never

- Publish a function that is unsafe with nothing but its input. The API runs the gate and `run`, nothing a route does around the call.
- Hide a requirement in a form validator's `.refine()`. The published schema cannot show it; give the API input the base object (`baseJobOperationValidator`) and fill what a caller leaves out.
- Publish a write gated on `"employee"`, or one whose building blocks write under the caller's RLS, without `refuseKeyWithout` first and its needs in `@remarks`.
- Hard-code `app.carbon.ms` in a discovery endpoint. Use `getAppUrl()`.
- List individual tools in docs. `search_tools` and the manifest are the live list.
