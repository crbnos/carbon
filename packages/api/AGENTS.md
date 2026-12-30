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

## Where to start reading

- One operation, its gate and its error handling: `defineServiceFn` (`packages/api/src/service-fn.server.ts`).
- What a route does with a result: `respond` (`packages/api/src/carbon.server.ts`), `dataOrThrow` (`packages/api/src/service-fn.server.ts`).
- A permission rule and how it is decided: `resolvePermissions`, `requirementOfRows` (`packages/api/src/permissions.ts`).
- A call from jobs, ee or the MES into the ERP: `PostingContract`, `posting`.
- The gate of each MES action, one constant per action that the route and the ERP's posting share (`jobCompletePermission`): `packages/api/src/postings.ts`.
- A signed server-to-server call: `signInternalCall`, `verifyInternalCall` (`packages/api/src/internal-call.ts`).
- The helpers around a one-function operation: `payload`, `unwrap`.

## Domain terms

- Service function — one operation: input schema, permission rule and body. Routes, the REST API and the MCP server all call the same one.
- Gate — the permission check `defineServiceFn` runs before the body. The rules are in `packages/api/src/permissions.ts`; they are evaluated by `admits` in `@carbon/database/access`, as a route's gate is.
- Refusal — a returned `ServiceError` (`@carbon/errors`), declared like better-result's `TaggedError` with the `category` that gives its HTTP status; its `_tag` goes out as `code`. Built from props: `new RuleError({ message })`. `run` returns it bare or in an `Err`.
- Named refusal — when a caller branches on one refusal: `class PeriodClosed extends defineServiceError("PeriodClosed", "rule")<{ periodId: string }> {}`, then `new PeriodClosed({ periodId, message })`. Match its `_tag`, never its message.
- `refusal()` — `refusal(category, props)` for a category known at run time; `refusal(error)` for anything as a `ServiceError`: a refusal as it is, a database failure by its kind (`classify`), anything else an `InternalError`.
- Reading a result — an operation and `ctx.transaction` give a better-result `Result`: `if (r.isErr()) return r.error;`, then `r.value`. `ctx.transaction` never throws: a throw in its body comes back as its refusal (`carbon/transaction-result-used`). `toResult` sends a result to a route as `{ data, error }`, the error with its `code`.
- Workflow writes through `ctx.transaction` carry the run ID in transaction-local claims so event subscribers can distinguish automation from manual edits.
- Permission in `run` — `ctx.check(rule, input)`, the refusal or null, for an id only `run` can name; `ctx.lacks(gate)`, the refusal or null, for a gate the data decides; `ctx.can(required)` for a yes or no.
- Refused gate — its `ForbiddenError` carries a `needsAccess` reason built from the gate as its author wrote it (`refusalReason`, `@carbon/database/access`). Its message is that reason's sentence, its title the plain one. It is logged once, at warning, where it is made. An RLS refusal (`42501`) stays the plain `forbidden`: Postgres does not say which action it refused.
- Kysely — a failed statement throws, and the gate turns it into its refusal. A building block that handles a database refusal reads it with `Result.tryPromise({ try, catch })`, never a `try/catch`.
- The gate — whatever `run` returns or throws becomes its refusal by one path: `refusal(error)`, then `withDetail`, which names the columns and values a database refusal is about and titles an `internal` failure whose cause the caller can fix.
- Testing a result — `expect(result).toBeOk(value?)`, `expect(result).toBeRefused(ConflictError | "Conflict" | { category })` and `toEqual(Result.ok(…))`, from `@carbon/testing/vitest` (a setup file); read a value with `result.unwrap()`.
- Internal error — a failure that is not the caller's. Its message is withheld and logged.
- Posting — an ERP write that `@carbon/jobs`, `@carbon/ee` or the MES needs but cannot import. The contract is here; the ERP registers the implementations with `registerPostings`. A new caller adds its posting to `PostingContract`, and the ERP fails to typecheck until it implements it.
- Manifest — the generated list of every operation (`ManifestEntry`). The data is `tool-metadata.json` in the ERP, written by `pnpm generate:mcp` and not committed, nor is its digest; CI lists a pull request's changes to the digest in the Lint job's summary.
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
