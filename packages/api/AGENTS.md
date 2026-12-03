# @carbon/api

The contract layer of the Carbon API: `defineServiceFn` (one operation with its input, permission and body), the postings other packages call, the permission rules, and the types of the generated operation manifest. Internal; never published.

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/api && pnpm exec vitest list
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/platform
```

- `tests/integration/platform/` holds the tests of the layer itself: the gate, row rules, transactions, database refusals, postings and their replay.
- Every module folder under `tests/integration/` calls its operations through this layer, so a change here can fail any of them.
- The package has no browser test.

## Rules no test proves yet

- The output wrapper never rejects a response (`jsonSchema`).
- An input schema zod cannot represent passes every request through, and unknown input keys are kept (`jsonSchemaInput`).
- The ERP's internal endpoint accepts from the MES only the postings in `MES_POSTINGS` (`isMesPosting`).

## Where to start reading

- One operation, its gate and its error handling: `defineServiceFn` (`packages/api/src/service-fn.server.ts`).
- What a route does with a result: `respond`, `dataOrThrow` (`packages/api/src/service-fn.server.ts`).
- A permission rule and how it is decided: `resolvePermissions`, `requirementOfRows` (`packages/api/src/permissions.ts`).
- A call from jobs, ee or the MES into the ERP: `PostingContract`, `posting`.
- The gate of each MES action, one constant per action that the route and the ERP's posting share (`jobCompletePermission`): `packages/api/src/postings.ts`.
- A signed server-to-server call: `signInternalCall`, `verifyInternalCall` (`packages/api/src/internal-call.ts`).
- The helpers around a one-function operation: `payload`, `unwrap`.

## Domain terms

- Service function — one operation: input schema, permission rule and body. Routes, the REST API and the MCP server all call the same one.
- Gate — the permission check `defineServiceFn` runs before the body. The rules are in `packages/api/src/permissions.ts`; they are evaluated by `admits` in `@carbon/database/access`, as a route's gate is.
- Refusal — a returned `CarbonError`. `ctx.transaction` rolls back on a returned refusal, not only on a throw. A refused gate's `forbidden` carries a `needsAccess` reason built from the gate the author wrote (`refusalReason`, `@carbon/database/access`), and its message is that reason's sentence. `ctx.requireAccess(gate)` throws it for a gate the data decides; the service function logs it once at warning and returns it, also when a catch returned or threw it as the `cause` of another error. `run`/`attempt` rethrow it whole (`isAccessRefusal`): a `ServerFnError` would drop its pages. An RLS refusal (`42501`) stays the plain `forbidden`: Postgres does not say which action it refused.
- Internal error — a failure that is not the caller's. Its message is withheld and logged. A database refusal the caller can fix (a duplicate, a missing reference) goes out as that refusal instead (`databaseRefusal`).
- Posting — an ERP write that `@carbon/jobs`, `@carbon/ee` or the MES needs but cannot import. The contract is here; the ERP registers the implementations with `registerPostings`. A new caller adds its posting to `PostingContract`, and the ERP fails to typecheck until it implements it.
- Manifest — the generated list of every operation (`ManifestEntry`). The data is `tool-metadata.json` in the ERP, written by `pnpm generate:mcp` and not committed. Its digest is committed and checked by `pnpm check:manifest`.
- Input and output wrappers — `jsonSchemaInput` validates a request. `jsonSchema` validates nothing, because the HTTP body is reshaped after the operation returns and does not match the declared response schema.
- Identity on a payload — `payload` overwrites `companyId` and the audit fields from the caller, whatever the input holds. `userId` is set only on request, because some inputs name another user with it.
- Stock stripe — a project's stock, or common stock (null). See `apps/erp/app/modules/inventory/docs/inventory-system.md` (Project stock).

## Never

- Hand-edit the manifest or its digest. Change the generator (`scripts/lib/service-fn-metadata.ts`) and the manifest types together.
- Import app code. An app hands in its router and context through `registerCarbon`, and the type of `api` through `Register` in `@carbon/auth/auth.server`.
- Rename `packages/api/src/internal-call.ts` to a `.server` file. MES services that client components import load it lazily, and React Router refuses a `.server` import anywhere in the client graph.
- Import `@orpc/openapi` as a value in `packages/api/src/schema.ts`. It is a devDependency; keep the import type-only.
- Add a runtime dependency without asking. `kysely` is not one: the Kysely types come from `@carbon/database/client`.

## How it connects

- apps/erp — every module's `.server.ts` defines its operations with `defineServiceFn`. `apps/erp/app/modules/carbon.server.ts` registers the router; `apps/erp/app/modules/postings.server.ts` the postings.
- apps/mes — calls postings through the ERP's internal endpoint (`erpPosting`), with the input schemas of the client-safe `postings` export.
- @carbon/jobs and @carbon/ee — call `posting` and `postingOrThrow`.
- @carbon/auth — `authorize` returns the bound `api`. This package depends on it, never the reverse at run time.
- scripts — `scripts/lib/service-fn-metadata.ts` and `scripts/lib/manifest-digest.ts` write and hash the manifest.
- Browser — the MES client imports the `postings` and `stock-stripes` exports, so they must stay free of server imports. A `.server` export never reaches the browser.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/api
```

## Design records

- The manifest, the generator and the call path: `.claude/rules/mcp-tools-reference.md`
- Where service functions live: `.claude/rules/module-files.md`, `.claude/rules/conventions-services.md`
