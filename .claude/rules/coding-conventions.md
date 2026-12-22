---
paths:
  - "apps/**"
  - "packages/**"
---

# Coding Conventions (General)

Applies to all app and package code. The focused rules: `conventions-database.md` (schema, RLS, tenancy), `conventions-forms.md` (`ValidatedForm`, validators, actions), `conventions-services.md` and `module-files.md` (service functions and module files), `conventions-ui.md` (components, motion, polish), `conventions-routes.md` (loaders, actions, route files).

## Do

- Use pnpm. The workspaces are listed in `pnpm-workspace.yaml` (`.claude`, `apps/*`, `packages/*`, `ci`, `ci/checks`, `docs`, `docs/content`, `contrib/building/examples/*`, `tests`, `tests/e2e`).
- Treat the apps as React Router v7 apps with `remix-flat-routes`, not Remix.
- Start every new source file with its SPDX header: `AGPL-3.0-only`, or `LicenseRef-Carbon-Commercial` under `packages/ee/` and in `.ee.` files. Write it with `pnpm --filter @carbon/checks license-headers`. Moving a file across that boundary swaps its header (`commercial-licensing.md`).
- Read and write with the Supabase client (`SupabaseClient<Database>`); use Kysely for multi-row transactions.
- Import ERP app code as `~/…` and MES app code as `#/…`, never a `../` path (`no-parent-import`); a sibling import (`./x`) is fine. Import workspace packages as `@carbon/*`.
- Import `redirect` and `redirectExternal` from `@carbon/utils/redirect`. `redirect` stays on this origin, so a destination from a query string needs no check. Leave the origin only with `redirectExternal` and a URL the server built.
- Authenticate every request with `authorize` (`@carbon/auth/auth.server`). `flash` is in `@carbon/auth/session.server`; `error`, `success` and `assertIsPost` in `@carbon/auth`.
- Name folders in kebab-case (`packages/ee/src/paperless-parts`). Name `ui/` feature folders and component files in PascalCase (`ui/StorageRules/StorageRuleForm.tsx`).
- Put a sub-feature inside its domain module as a `ui/{Feature}/` folder plus functions in the module's files. Create a module only for a new business domain.
- Put MES services in `apps/mes/app/services/` and MES components in `apps/mes/app/components/`.
- Keep global UI state in zustand (`apps/erp/app/stores/ui.ts`).
- Build every URL with `path.to.*` from `~/utils/path`.
- Reach for `@carbon/react` and the fields of `~/components/Form` before writing custom UI. Prefer built-in variants to ad-hoc `bg-*` and `text-*` classes.
- Re-export ERP shared components from `apps/erp/app/components/index.ts`.
- Write functional components with props typed inline, by `type`, or by `z.infer<typeof validator>`.
- Compute a value derived from loader data during render. Keep only the user's own input in state.
- Style with Tailwind. Use the theme's CSS variables for colors (`hsl(var(--primary))` in a chart), never a hard-coded color.
- Write validators in zod with `zfd` from `zod-form-data`.

## Errors

- Log a failure once, in the code that handles it. A helper that throws or returns the failure does not log it.
- Before you throw a 5xx `Response` or `data()`, log it: `logger.error("<what failed>", { ...context, error })` with `getLogger("erp", "<module>")`. A thrown `Error` is logged by `handleServerError` (`@carbon/logger/middleware.server`).
- Pass the record ids to the `error()` result helper as its third argument. It logs; do not log before calling it.
- Log a failure you swallow on purpose (best-effort cleanup, an ignored `{ error }`, `.catch(() => {})`).
- Write a log message as a fixed sentence; put the values in the properties (`{ companyId, error }`).
- Write the body of a thrown 4xx `Response` for a person: it is shown on the route error screen (`routeErrorCopy`). Never pass a database or provider error as the body.
- A redirect is control flow; log nothing.

## Comments

- A comment says why, never what. The code already says what it does.
- Give every export a reader may call a TSDoc block (`/** … */`): editors and the API docs show it.
- Open the block with one summary line for the caller.
- Add `@param name - …` only where the name and type do not say it, `@returns` only when the result is not obvious, and `@throws` whenever it throws.
- Write a `//` comment only inside a body, on a line whose reason is not obvious.
- Never write a comment that restates the code, or leave commented-out code: git keeps the old version.
- Never put a ticket number or a date in a comment: they rot. The commit message holds them.
- `carbon/export-comment-tsdoc` fails a `//` comment directly above an export. Directives (`// @ts-`, `// oxlint-`, `// eslint-`, `// SPDX`) are not comments.

## Never

- Never use `npm`.
- Never hand-edit generated DB types.
- Never seed `useState` from loader or route data, or copy the data in with an effect.
- Never parse request input with `schema.parse()`.
- Never copy a component or hook into both ERP and MES. Put it in a package; an app file of that name only re-exports it.
- Never use nanostores.
- Never write `console.*`. Use `@carbon/logger`.
- Never `@ts-expect-error` or `@ts-ignore` a missing property (TS2339) on a `@carbon/database` generated type: find the migration that dropped the column and restore it.
- Never cast a row to `{ field?: T }` to read a column its query does not return: it is always `undefined`. Widen the select, view or RPC and regenerate types.

## Enforced by a check

- `spdx-license-header`: every first-party source file starts with its SPDX header.
- `no-restricted-imports` (oxlint): `redirect` comes from `@carbon/utils/redirect`, not `react-router`.
- `no-duplicated-app-file`: a component or hook both apps need lives in a package.
- `no-state-copy-of-loader-data`: no `useState` seeded from loader data.
- `module-shape`: no barrel, one file set per module, and no other top-level file in a module.
- `carbon/export-comment-tsdoc`: a comment on an export is a TSDoc block.
- `no-console` (oxlint): no `console.*` outside terminal tools.

## See also

- `.claude/rules/date-handling.md`, `.claude/rules/numeric-precision.md`, `.claude/rules/clientAction-patterns.md`
