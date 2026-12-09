---
paths:
  - "apps/**"
  - "packages/**"
---

# Coding Conventions (General)

## Do

- Use pnpm. The workspaces are listed in `pnpm-workspace.yaml` (`.claude`, `apps/*`, `packages/*`, `ci`, `ci/checks`, `docs`, `docs/content`, `contrib/building/examples/*`, `tests`, `tests/e2e`).
- Read and write with the Supabase client (`SupabaseClient<Database>`); use Kysely for multi-row transactions.
- Name folders in kebab-case (`packages/ee/src/paperless-parts`). Name `ui/` feature folders and component files in PascalCase (`ui/StorageRules/StorageRuleForm.tsx`).
- Put a sub-feature inside its domain module as a `ui/{Feature}/` folder plus functions in the module's files. Create a module only for a new business domain.
- Keep global UI state in zustand (`apps/erp/app/stores/ui.ts`).
- Build every URL with `path.to.*` from `~/utils/path`.
- Re-export ERP shared components from `apps/erp/app/components/index.ts`.
- Write functional components with props typed inline, by `type`, or by `z.infer<typeof validator>`.
- Style with Tailwind. Use the theme's CSS variables for colors (`hsl(var(--primary))` in a chart), never a hard-coded color.

## Errors

- Log a failure once, in the code that handles it. A helper that throws or returns the failure does not log it.
- Before you throw a 5xx `Response` or `data()`, log it: `logger.error("<what failed>", { ...context, error })` with `getLogger("erp", "<module>")`. A thrown `Error` is logged by `handleServerError` (`@carbon/logger/middleware.server`).
- Log a failure you swallow on purpose (best-effort cleanup, an ignored `{ error }`, `.catch(() => {})`).
- Write the body of a thrown 4xx `Response` for a person: it is shown on the route error screen (`routeErrorCopy`). Never pass a database or provider error as the body.
- A redirect is control flow; log nothing.

## Comments

- A comment says why, never what. The code already says what it does.
- Give every export a reader may call a TSDoc block (`/** … */`): editors and the API docs show it.
- Open the block with one summary line for the caller.
- Add `@param name - …` only where the name and type do not say it, `@returns` only when the result is not obvious, and `@throws` whenever it throws.
- Never write a comment that restates the code, or leave commented-out code: git keeps the old version.
- Never put a ticket number or a date in a comment: they rot. The commit message holds them.

## Never

- Never use `npm`.
- Never hand-edit generated DB types.
- Never parse request input with `schema.parse()`.
- Never `@ts-expect-error` or `@ts-ignore` a missing property (TS2339) on a `@carbon/database` generated type: find the migration that dropped the column and restore it.
- Never cast a row to `{ field?: T }` to read a column its query does not return: it is always `undefined`. Widen the select, view or RPC and regenerate types.
