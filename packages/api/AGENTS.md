# @carbon/api

## The rules are the test titles

- Every module folder under `tests/integration/` calls its operations through this layer, so a change here can fail any of them.

## Rules no test proves yet

- The output wrapper never rejects a response (`jsonSchema`).
- An input schema zod cannot represent passes every request through, and unknown input keys are kept (`jsonSchemaInput`).
- The ERP's internal endpoint accepts from the MES only the postings in `MES_POSTINGS` (`isMesPosting`).

## Domain terms

- Refusal — a returned `CarbonError`. `ctx.transaction` rolls back on a returned refusal, not only on a throw.
- Input and output wrappers — `jsonSchemaInput` validates a request. `jsonSchema` validates nothing, because the HTTP body is reshaped after the operation returns and does not match the declared response schema.
- Identity on a payload — `payload` overwrites `companyId` and the audit fields from the caller, whatever the input holds. `userId` is set only on request, because some inputs name another user with it.

## Never

- Rename `packages/api/src/internal-call.ts` to a `.server` file. MES services that client components import load it lazily, and React Router refuses a `.server` import anywhere in the client graph.
- Import `@orpc/openapi` as a value in `packages/api/src/schema.ts`. It is a devDependency; keep the import type-only.
- Add a runtime dependency without asking. `kysely` is not one: the Kysely types come from `@carbon/database/client`.

## How it connects

- Browser — the MES client imports the `postings` and `stock-stripes` exports, so they must stay free of server imports. A `.server` export never reaches the browser.
