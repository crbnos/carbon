# @carbon/api

The Carbon API contract layer: `defineServiceFn` (one operation, with its input,
permission and body), the helpers a single-function leaf uses, the types for the
generated operation manifest, and the Standard-Schema wrapper that lets oRPC carry
precomputed JSON Schemas without a zod round-trip. Internal workspace package —
never published to npm.

## Always

- Treat `ManifestEntry` as the shape of the GENERATED manifest — the data itself is
  the erp app's gitignored `routes/api+/mcp+/lib/tool-metadata.json`, produced by
  `pnpm generate:mcp` (turbo root task `//#generate:mcp`; erp's and docs' `typecheck`/`build`/`test`
  depend on it). Change the generator (`scripts/lib/service-fn-metadata.ts`) and
  these types together.
- Keep `jsonSchema()` a pass-through validator (never rejects). It is the **output**
  wrapper: `shapeHttpBody` rewrites the HTTP body, so a correct response does not
  match the operation's declared response schema and validating it would reject
  real responses.
- `jsonSchemaInput()` is the **input** wrapper and DOES validate, via
  `z.fromJSONSchema` (zod is already a workspace dependency — no Ajv, no
  JSON-Schema validator library). Keep it permissive: unknown keys are
  preserved, not stripped (a service function's `z.looseObject` input reads
  them), and an unconvertible schema falls back to pass-through rather than
  failing every request to that operation.
- Keep `@orpc/openapi` imports in `schema.ts` type-only — it is a devDependency, and
  the runtime module must not pull it in.

## Never

- Hand-edit `tool-metadata.json` or `tool-manifest.digest.json` — both are generated;
  `pnpm check:manifest` (pre-commit gated) fails on a stale digest.
- Add runtime dependencies beyond the `@orpc/*` client-side packages and the ones
  the service-function layer needs (`@carbon/auth`, `@carbon/database`, `@carbon/kv`,
  `@carbon/logger`, `@carbon/utils`,
  `@supabase/supabase-js`) without asking.
- Import app code (`~/…`). An app hands in what is its own — its router and the
  context its callers run with — through `registerCarbon`, and `api`'s type
  through `Register` on `@carbon/auth/auth.server` (`apps/erp/app/modules/carbon.server.ts`).

## Validation Commands

```bash
pnpm exec turbo run typecheck --filter=@carbon/api
pnpm --filter @carbon/api test
pnpm run check:manifest        # digest current?
```

## Key Exports

| Subpath | Provides |
|---------|----------|
| `.` (index) | Manifest types: `ManifestEntry`, `ToolPermission`, `Classification`, `PermissionAction`, and `SERVICE_RULE_ERROR_CODE` (re-exports `./schema` too). Client-safe |
| `./schema` | `jsonSchema()` pass-through Standard Schema wrapper, `CarbonJsonSchemaConverter` (OpenAPI generator plugin), `CARBON_VENDOR` |
| `./service-fn.server` | `defineServiceFn`, `CarbonError`, `ERROR_STATUS`, `createServiceContext`, `ServiceContext`, `RequestOrigin` (declared on `Caller` in `@carbon/auth/auth.server`), `originOf(request)` (the request's IP through `getClientIp`, city from `X-Vercel-IP-City`, user agent) and `NO_ORIGIN` (`ctx.origin` for a call no request made), `Result`, `RouteResult`, `toResult`, `toPublicResult` (for a share-link page: an `internal` error goes out as "Something went wrong" with no `title` or `reason`; a refusal as `toResult` sends it), `refusalOf` and `readRowRequirement` (the gate, and its row read; see `./permissions`). An `Actor` is an `AccessActor` as it is, so the gate hands it to `admits` unchanged. `ctx.can(required)` is `admits` for the actor: it takes a gate, a list, `{ anyOf }`, `"employee"` or `"system"`; `ctx.refusal(required)` is the same check returning the refusal to send. `ctx.transaction` rolls back on a returned refusal — a bare `CarbonError` or a composed service function's `{ data, error }` — and returns it as the error. A failure log names the input's keys, never its values. An `internal` error (returned or thrown) whose cause is a database refusal the caller can fix — a duplicate key, a reference to nothing, a missing or malformed value, RLS — goes out as that refusal (`databaseRefusal`, `database-refusal.ts`): its category, and the operation's message followed by the record, field and value it names. An `internal` message that ends in its cause's own text (Postgres' words) loses that text: what is left goes out, else "Something went wrong" (as the refusal, with no operation message). Such an error, and any other `internal` one whose cause says something (`describeCause`, `@carbon/utils`: a RAISE text, an exception's message), also carries `title` (the operation's message) and `reason`; `toResult` sends both beside the unchanged `message`, and `respond` puts them in the flash (`respond(...).redirect(to, { message, description })` adds a second line to a success flash) |
| `./carbon.server` | `registerCarbon` (the app's router and context, called once from `entry.server.tsx` via `apps/erp/app/modules/carbon.server.ts`; it hands `registerApi` (`@carbon/auth/auth.server`) the binding, so `authorize` returns `api`; the context reads the request's origin from the caller, `auth.origin`), `bindServiceFns` / `Api`, `dataOrThrow(result)` (a loader's read of a service function that returns a plain value: the data, or the refusal thrown), `respond(request, result).redirect(to, { message, description, onError })` (a refused POST stays on its form when `staysOnForm(request)`, imported from `@carbon/auth/auth.server`). `authorize` itself lives in `@carbon/auth/auth.server` |
| `./permissions` | `needsAccessOf(authored, row?, held?)`: the `needsAccess` reason of a refusal, built from the gate the author wrote (not the widened one); it picks the gate and `gateReason` (`@carbon/utils`, the rule routes share) names its pages; a row rule names the pages its rows resolved to; `"system"`, `"employee"` and a keyed rule give null. `defineServiceFn`'s `forbidden` puts it in `detail.reason`, and `ctx.refusal(gate)` (`./service-fn.server`) returns that `forbidden` error, or null when `ctx.can(gate)` passes. An RLS `42501` on a table the registry knows becomes `needsAccess` for the pages that write it: at Edit, logged at `warning`, when the actor holds Edit on none of them (RLS refused by design, as for clocking in another person on Timecards View); with no level, logged at `error`, when the actor holds Edit on one (drift between the gate and RLS). The rules, not their evaluation: a gate is checked by `admits` / `holdsGate` (`@carbon/database/access`), the same evaluator routes use. `readGate(rule)` is the rule as its data read asks it (`widenReads` on a plain or `anyOf` rule and on each value of a keyed rule; a row rule stays), applied once by `defineServiceFn` and published by the manifest generator. `resolvePermissions` and the `Permissions` / `PermissionRule` / `Requirement` types. `Permissions` is a `PageGate`, `"system"` (the system actor only) or `"employee"`, the same as `{}`: an employee of the company (by the user actor's `role`; a portal account or a user with no role is refused) or an API key holding some grant in the company. A keyed rule refuses a value with no rule of its own (an inherited key included) as `InvalidInputError` (400) naming the field. Two rules for a table several pages share (`item` by type, `memo` by party, `revenueRecognitionRun` by type), built from the registry's `where` by `rowRule(table, level, { id, from?, path? })` and `anyOfRule(table, level)`: `{ anyOf }` passes on any one page (a list RLS filters); `{ row }` reads the row(s) the input field `id` names from `from`, joins each `path` hop (`[fk, table]`) in the caller's company, and requires the `then` of the first case the last row matches (no `equals`: the column is set). A list of ids requires every row's; an empty list is `InvalidInputError`, a missing row `NotFoundError`, a row no case matches `ForbiddenError` (a Fixture). `requirementOfRows` is that decision, pure; `readRowRequirement(db, companyId, rows)` (`./service-fn.server`) reads the rows in ONE query and `refusalOf(ctx, rule, input)` is the whole gate, for a rule only `run` can name. The `defineServiceFn` gate and `invokePosting` (`authorizePostingCaller`, ERP `shared.service.ts`) both check by these rules; neither reads rows for the system actor, and a nested call reads none |
| `./errors` | `ServerFnError`, `InvalidInputError`, `ForbiddenError`, `NotFoundError`, `isDataLayerError`, `isServerFailure`, `toServerFnError`, `RAISED_EXCEPTION` — the postings' error classes. `isServerFailure` is the database or network failing, not the request: a Node system error (`connect ECONNREFUSED …`), `pg` / `pg-pool`'s connection errors, a SQLSTATE of class 08, 40, 53, 57, 58 or XX, Kysely's `NoResultError`. `toServerFnError` makes one a 500 with no message, whatever the default status |
| `./postings.server` | The postings `@carbon/jobs`, `@carbon/ee` and MES call (MES through the ERP's internal endpoint, `erpPosting` in `apps/mes/app/services/erp.ts`), which cannot import the app: `PostingContract` (each posting's input, and the result its callers read), `registerPostings` (the app's implementations, from `apps/erp/app/modules/postings.server.ts` through `carbon.server.ts`), `posting` / `postingOrThrow`. A posting answers `{ data, error }` with the `ServerFnError` it refused with. Handles without `companyGroupId` have it read from the company. A new caller adds its posting to the contract; the ERP's registration then fails to typecheck until it implements it |
| `./postings` | Client-safe: the input schemas of the postings MES calls (`issueInput`, `postPickingInput`, `createInput`, `postInventoryAdjustmentInput`, the timesheet trio `saveTimesheetEntryInput` / `submitTimesheetWeekInput` / `postTimesheetInput`, …, plain zod with no app imports) and the results it reads, used by MES to type its calls and by the ERP to validate them; the permission rules MES checks itself (`triggerReworkPermission`, `triggerCorrectionPermission`), which the ERP's postings re-export as their own; the MES action gates, one `PageGate` constant per action that each MES route checks (`inventoryAdjustmentPermission`, which the ERP's `post-inventory-adjustment` gate reads too; `jobScrapPermission`, `jobCompletePermission`, `jobFinishPermission`, `jobStepRecordPermission`, `batchRecordPermission`, `pickingPermission`, `maintenancePermission`, `serviceJobCreatePermission`, `serviceJobEditPermission`). Every `erpPosting` call names its client (`apps/mes/app/services/erp.ts`, required): the operator's `authorize` client runs the posting in caller mode, so the ERP checks its gate against the pinned operator; the service role posts as the system, only for a side effect whose route gate already passed (a completion's issue, a production event's cost, the timesheet cost after a submit); an API key's client is refused (403). `ownTimeRule(other)` and `PostingCaller`: the timesheet postings' rule (a person's own time needs membership; another person's, or any API key, needs `other`), passed to `invokePosting` as `as`, which calls a function rule with the input and the caller; `MES_POSTINGS` / `isMesPosting`, the postings and `type` values the ERP's internal endpoint accepts from MES |
| `./internal-call` | `signInternalCall` / `verifyInternalCall`: a signed server-to-server call (HMAC-SHA256, key from HKDF over `SESSION_SECRET`, `INTERNAL_CALL_WINDOW_MS` of 5 minutes, a nonce the receiver must refuse to see twice). `assemblerCallbackToken` / `isAssemblerCallbackToken`: the token on the assembler's completion callback URL, an HMAC of the job id under `SESSION_SECRET` (minted by `@carbon/jobs`, checked in constant time by the ERP's `api+/assembler.callback.ts`; nothing stored). A receiver checks the headers first (`readInternalCallHeaders`), then reads the body with `readInternalCallBody`, which refuses more than `INTERNAL_CALL_MAX_BYTES` (1 MiB) before it verifies the signature. Server-only, but not named `.server`: MES services that client components import load it lazily, and React Router refuses a `.server` import anywhere in the client graph |
| `./stock-stripes` | Project stock stripes (Projects Phase 2a; `.claude/rules/inventory-system.md` → *Project stock*), shared by the ERP's postings and the MES: `StockStripe` (a project id, or null for common stock), `stripesForDemand` / `loadDemandStripes` (the stripes a demand may draw, in order), `splitAcrossStripes` / `drawFromStripes`, `trackedEntityStripe` / `loadTrackedEntityStripe(s)` (a lot's stripe is the one holding most of its net on-hand), `itemLedgerInStripes`, `stripeKey` (`''` for common), `withStripe`, `loadProjectStock`, `assertEntitiesInStripes` / `assertEntitiesInCommonStock` (refuse with `InvalidInputError`). The `load*` / `assert*` helpers take a Kysely handle (types only, so the module stays import-safe); the MES imports the pure `trackedEntityStripe`. The Kysely types come from `@carbon/database/client`: this package has no `kysely` dependency. Pinned by `src/stock-stripes.test.ts` |
| `./service-tools.server` | What a single-function leaf does around the service it calls. `payload(ctx, input)` puts the caller's identity on a payload: `.forCreate()` (`companyId`, `createdBy`), `.forUpdate()` (`companyId`, `updatedBy`), `.forUpsert()` (both audit fields; the payload's shape decides which survives), `.for(operation)` (the same, with the operation known at run time) or `.build()` (`companyId` only), after any of `.withUser()` (`userId`), `.withGroup()` (`companyGroupId`) and `.withoutCompany()`. It overwrites every identity key (`companyId`, `companyGroupId`, `createdBy`, `updatedBy`) the payload already has — at the top level, one level down and in a list's rows — set or not; an update drops `createdBy` and a create drops `updatedBy`, so a payload never rewrites a record's creator. `userId` is set only with `.withUser()`, since some inputs name a target user with it. The result readers: `unwrap(ctx, ...results)` (one Supabase result gives its `data`, several give a tuple, the first error is returned as a `CarbonError`; the data type is the success branch's, so a caller that checked `.error` reads `.data` without a null guard) and `paged` (`{ data, count }`). For a posting body, `run` (a throw becomes a `CarbonError` refusal) and `attempt` (the `{ data, error }` with the `ServerFnError` itself); `serverFnRefusal`, the one status → category mapping (`run` and the ERP's `fromServerFn` both use it). A programming error (`TypeError` & co.), a server failure (`isServerFailure`) or a thrown status of 500 or more is `internal` with its message withheld and logged; a plain `Error` stays the caller's refusal (`validation` at 500) with its message. A returned `{ error }` with SQLSTATE `P0001` (a `RAISE` in our SQL) is a `rule` refusal with its message |

## Consumers

- `apps/erp/app/routes/api+/v1+/lib/` — the oRPC router reads `ManifestEntry`
  and builds procedures with `jsonSchemaInput()` / `jsonSchema()`;
  `service-fn.server.ts` calls the operation through `serviceFn.path`, whose
  own gate checks the caller (there is no separate scope gate).
- `scripts/lib/service-fn-metadata.ts` + `scripts/lib/manifest-digest.ts` — the
  generator emits entries in this shape and hashes them for the digest.

## Cross-References

- `.claude/rules/mcp-tools-reference.md` — the manifest, the generator and the call path
- `.claude/rules/module-files.md` — where service functions live and how routes call them
- `.ai/plans/2026-09-07-orpc-completion.md` — D1 records why the manifest is one
  file here rather than per-module shards (deferred, with revisit triggers)
