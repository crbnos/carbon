---
paths:
  - "apps/erp/app/routes/api+/mcp+/**"
  - "apps/erp/app/routes/api+/v1+/lib/**"
  - "packages/ee/src/mcp/**"
  - "scripts/generate-mcp.ts"
  - "scripts/lib/service-fn-metadata.ts"
  - "scripts/lib/operation-facts.ts"
  - "scripts/lib/output-schemas.ts"
  - "scripts/lib/id-lookups.ts"
---

# Carbon ERP MCP Server

The ERP publishes its service functions as MCP tools and as the HTTP API. One runtime catalog describes both; one oRPC procedure per operation runs both. The protocol engine is commercial (`packages/ee/src/mcp/`); the dispatch and the manifest stay in the app and are passed to it.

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
- One entry for every server-side caller (MCP, the in-app agent, workflows): `callOperation` (`apps/erp/app/routes/api+/v1+/lib/call.server.ts`), then `callServiceFn`.
- The catalog the API and MCP run from: `buildOperationCatalog` (`packages/api/src/catalog.server.ts`), built at startup from the router and `OPERATION_FACTS` as `OPERATIONS` (`apps/erp/app/routes/api+/v1+/lib/operations.server.ts`).
- The generator: `buildOperationFacts` (`scripts/lib/operation-facts.ts`) reflects what only the type checker knows (each output, whether a list pages, where an id input comes from) into `operation-facts.generated.server.ts`, with `reflectOperations` (`scripts/lib/service-fn-metadata.ts`), `idLookups` (`scripts/lib/id-lookups.ts`) and `outputSource` (`scripts/lib/output-schemas.ts`).
- Search and output: `createNameComparator`, `formatMcpResult`, `unknownArguments`.

## Domain terms

- Published — a `defineServiceFn` const in a `<module>.server.ts` whose definition sets `publish`. Its tool name is <module>_<constName>; its HTTP path is `POST /api/v1/<module>/<constName>`. Renaming or moving the const renames the tool, with no alias.
- Operation facts — `apps/erp/app/routes/api+/v1+/lib/operation-facts.generated.server.ts`, written by `pnpm generate:mcp`. A service function declares no `output`: its response schema is generated from what `run` returns, written as `rows.*` schemas where a row matches.
- Manifest — the runtime catalog, snapshotted by `tool-manifest.test.ts` into `tool-manifest.digest.json`: one line per operation, so a contract change is one line in review. `pnpm generate:mcp` rewrites the facts and the digest; CI fails when either is stale.
- Classification — View alone is READ, Full is DESTRUCTIVE, anything else is WRITE. `publish: "read"` and `publish: "destructive"` override it.
- The four meta-tools — `search_tools`, `describe_tool`, `call_tool`, `call_destructive_tool`. Every operation is reached through them; each call tool refuses the other's tools, so a client can ask before a delete.
- Auth — an OAuth bearer token, or an API key (`crbn_…`). `companyId` and `userId` always come from the credential. An OAuth connector's calls run on its user's live permissions in the token's company; an API key acts as its creator, within its scopes.
- Rate limits — per API key, and on Carbon Cloud per company across its keys (`companyPlan.apiRateLimit`). Carbon staff raise both for a bulk load.
- Token-lean output — MCP answers a list as CSV, capped at `MCP_MAX_ROWS` rows and `MCP_MAX_CHARS` characters; the HTTP API and the other `callOperation` callers get the exact data. On real rows CSV costs about half the tokens of compact JSON.
- Rich text is Markdown — a tool takes notes and work instructions as Markdown and stores a Tiptap document (`toTiptapDoc`, `TiptapText`).
- File uploads — two steps, so the bytes never pass through the model: a per-record upload URL tool returns a signed URL, the client PUTs the bytes, then `documents_insertUploadedDocument` (or `items_insertModelUpload` for a CAD model) registers the row. A document URL is signed as the caller, so it needs a user token: it works on the OAuth path, not with an API key. A model URL is signed as the system into `temp-staging`.
- File downloads — a link, never the bytes. `documents_getDocumentDownloadUrl` returns a /download/<token> link that names the key's creator and expires after `FILE_LINK_SECONDS`, so it cannot outlive a revoked key. A record's file has one READ per upload tool; the service role signs it (`signRecordFileUrl`), because an API key is not a storage user.

## Never

- Publish a function that is unsafe with nothing but its input. The API runs the gate and `run`, nothing a route does around the call.
- Hide a requirement in a form validator's `.refine()`. The published schema cannot show it; give the API input the base object (`baseJobOperationValidator`) and fill what a caller leaves out.
- Publish a write gated on `"employee"`, or one whose building blocks write under the caller's RLS, without `refuseKeyWithout` first and its needs in `@remarks`.
- Hard-code `app.carbon.ms` in a discovery endpoint. Use `getAppUrl()`.
- List individual tools in docs. `search_tools` and the manifest are the live list.

## How it connects

- every ERP module — its `<module>.server.ts` operations; the router is `apps/erp/app/modules/router.server.ts`.
- billing — the `MCP` feature; `serveMcpRequest` throws `EntitlementError`, which the route answers with 402.
- workflows — steps name tools by these names and run through `callOperation`.
- the in-app agent — calls `callOperation` and shares the search aliases (`packages/ee/src/mcp/doc-search.ts`).
- documents — download tokens and storage paths.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Service functions and module files: `.claude/rules/module-files.md`, `.claude/rules/conventions-services.md`
- `packages/api/AGENTS.md`
- `.ai/specs/2026-11-14-document-download-links-api.md`
