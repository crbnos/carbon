# @carbon/errors

The errors a service function returns or throws (`ServiceError`): one class per category, `defineServiceError` for a named one, and `refusal()`, which turns anything into one. Client-safe: no `pg` import.

## The rules are the test titles

```bash
cd packages/errors && pnpm exec vitest list
```

- How the gate uses them: `tests/integration/platform/` (database refusals, transactions, postings).

## Where to start reading

- The classes, `defineServiceError`, `refusal`, `isServiceError`: `src/service-error.ts` (`@carbon/errors`).
- Each category's HTTP status: `ERROR_STATUS` (`src/error-status.ts`).
- What a database failure means for the caller: `databaseRefusal` (`src/database-refusal.ts`).

## Never

- Change a `_tag` or a category: the tag goes out to API and MCP callers as `code`.
- Import anything heavier than `@carbon/database`'s client-safe subpaths (`./postgrest`, `./database-error`, `./error-reason`) and its types.

## How it connects

- `@carbon/api`, `@carbon/auth`, `@carbon/ee`, the apps and `tests/` import it. How an operation uses it: `packages/api/AGENTS.md`.
