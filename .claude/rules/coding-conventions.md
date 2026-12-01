---
paths:
  - "apps/**"
  - "packages/**"
---

# Coding Conventions (General)

Applies to all app and package code. The focused rules: `conventions-database.md` (schema, RLS, tenancy),
`conventions-forms.md` (`ValidatedForm`, validators, actions), `conventions-services.md` and `module-files.md`
(service functions and module files), `conventions-ui.md` (components, motion, polish).

## Do

- Use pnpm. The workspaces are listed in `pnpm-workspace.yaml` (`apps/*`, `packages/*`, `ci`, `ci/checks`, `docs`,
  `docs/content`, `contrib/building/examples/*`, `e2e`).
- Treat the apps as React Router v7 apps with `remix-flat-routes`, not Remix.
- Start every new source file with its SPDX header: `AGPL-3.0-only`, or `LicenseRef-Carbon-Commercial` under
  `packages/ee/` and in `.ee.` files. Write it with `pnpm --filter @carbon/checks license-headers`. Moving a file
  across that boundary swaps its header (`commercial-licensing.md`).
- Read and write with the Supabase client (`SupabaseClient<Database>`); use Kysely for multi-row transactions.
- Import ERP app code as `~/…` and MES app code as `#/…`. Import workspace packages as `@carbon/*`.
- Import `LoaderFunctionArgs`, `ActionFunctionArgs`, `data` and `useNavigate` from `react-router`.
- Import `redirect` and `redirectExternal` from `@carbon/utils/redirect`. `redirect` stays on this origin, so a
  destination from a query string needs no check. Leave the origin only with `redirectExternal` and a URL the
  server built.
- Authenticate every request with `authorize` (`@carbon/auth/auth.server`). `flash` is in
  `@carbon/auth/session.server`; `error`, `success` and `assertIsPost` in `@carbon/auth`.
- Name folders in kebab-case (`packages/ee/src/paperless-parts`). Name `ui/` feature folders and component files
  in PascalCase (`ui/StorageRules/StorageRuleForm.tsx`).
- Put a sub-feature inside its domain module as a `ui/{Feature}/` folder plus functions in the module's files.
  Create a module only for a new business domain.
- Put MES services in `apps/mes/app/services/` and MES components in `apps/mes/app/components/`.
- Name route files the flat-routes way: `_index.tsx`, `_layout.tsx`, `_public+/`, `x+/`, `api+/`, `file+/`,
  `$param`, `[.]pdf`.
- Begin an authenticated ERP loader with `await authorize(request, { ... })`.
- In an action, check the request with `validator(schema).request(args, …)`, make one service-function call through
  `authorize(args.request)`, and return its result or `respond(args.request, result).redirect(...)`.
- Return plain objects or `data(value, init)` from loaders and actions.
- Make a slow layout loader faster (one query, the direct connection, work shared through middleware context).
- Return shell data that does not gate rendering as a promise, read with `useResolved` (`~/hooks/useResolved`).
  When the component stays mounted across records, pass the record id as its third argument.
- Await data that adds or removes something on first paint (a nav item, a card). Await only the part that decides
  whether the thing exists, and stream what fills it in.
- Give every page a document title: `recordMeta(...)` on a record route, `newRecordMeta("Sales Order")` on a
  new-record route, `moduleMeta("Sales")` on a module layout (`~/utils/meta`).
- Throw a legacy action's success redirect (`throw redirect(...)`).
- Give a cached `api+` loader `clientLoader = cachedClientLoader<typeof loader>()` and read it with
  `useLoaderQuery(url)`. Write no query keys by hand (`clientAction-patterns.md`).
- Declare a route's realtime tables in `handle.realtime`. Read the live lists with `useItems`, `useCustomers`,
  `useSuppliers`, `usePeople` (`realtime-system.md`).
- Keep global UI state in zustand (`apps/erp/app/stores/ui.ts`).
- Build every URL with `path.to.*` from `~/utils/path`.
- Reach for `@carbon/react` and the fields of `~/components/Form` before writing custom UI. Prefer built-in variants
  to ad-hoc `bg-*` and `text-*` classes.
- Re-export ERP shared components from `apps/erp/app/components/index.ts`.
- Write functional components with props typed inline, by `type`, or by `z.infer<typeof validator>`.
- Compute a value derived from loader data during render. Keep only the user's own input in state.
- Style with Tailwind. Use the theme's CSS variables for colors (`hsl(var(--primary))` in a chart), never a
  hard-coded color.
- Write validators in zod with `zfd` from `zod-form-data`.

## Errors

- Log a failure once, in the code that handles it. A helper that throws or returns the failure does not log it.
- Before you throw a 5xx `Response` or `data()`, log it: `logger.error("<what failed>", { ...context, error })` with
  `getLogger("erp", "<module>")`. A thrown `Error` is logged by `handleServerError`
  (`@carbon/logger/middleware.server`).
- Pass the record ids to the `error()` result helper as its third argument. It logs; do not log before calling it.
- Log a failure you swallow on purpose (best-effort cleanup, an ignored `{ error }`, `.catch(() => {})`).
- Write a log message as a fixed sentence; put the values in the properties (`{ companyId, error }`).
- Write the body of a thrown 4xx `Response` for a person: it is shown on the route error screen (`routeErrorCopy`).
  Never pass a database or provider error as the body.
- A redirect is control flow; log nothing.

## Never

- Never use `npm`.
- Never hand-edit generated DB types.
- Never import `redirect` from `react-router`.
- Never answer with `json(...)`.
- Never export `shouldRevalidate` from a layout to skip its loader. Only the root and the app shell skip.
- Never export a `clientAction`.
- Never seed `useState` from loader or route data, or copy the data in with an effect.
- Never parse request input with `schema.parse()`.
- Never copy a component or hook into both ERP and MES. Put it in a package; an app file of that name only
  re-exports it.
- Never use nanostores.
- Never write `console.*`. Use `@carbon/logger`.
- Never `@ts-expect-error` or `@ts-ignore` a missing property (TS2339) on a `@carbon/database` generated type: find
  the migration that dropped the column and restore it.
- Never cast a row to `{ field?: T }` to read a column its query does not return: it is always `undefined`. Widen the
  select, view or RPC and regenerate types.

## Enforced by a check

- `spdx-license-header`: every first-party source file starts with its SPDX header.
- `no-raw-redirect`: redirect with `@carbon/utils/redirect`.
- `no-bare-outlet`: a route under `/x` renders `RecordOutlet`, not `Outlet`.
- `index-redirect-before-loaders`: an index route that only redirects exports
  `middleware = [redirectBeforeLoaders(loader)]`.
- `no-duplicated-app-file`: a component or hook both apps need lives in a package.
- `no-state-copy-of-loader-data`: no `useState` seeded from loader data.
- `module-shape`: no barrel, one file set per module.
- `no-console` (oxlint): no `console.*` outside terminal tools.

## Theme System

- The choice is a `theme` cookie per browser, never a database column. Each app's `getTheme`
  (`services/theme.server.ts`) resolves the theme to render through `themeForRequest` and `resolveTheme`.
- An unknown stored name renders the default (`DEFAULT_THEME_NAME`). Removing a theme needs no migration.
- Test a stored name with `isThemeName`. Read the theme to render in the browser with `useThemeValue()`.
- Define themes in `packages/utils/src/themes.ts` (`themes`, `presetThemes`, `seasonalThemes`). A theme supplies
  HSL values for the CSS variables and its four `mesh` colors per mode.
- A theme with colors (`Theme.colors`: the presets and `custom:<base>:<highlight>:<g|s>`) takes its accent from
  its highlight (`themeAccent`) and colors the app frame, the module sidebar and the page
  (`packages/utils/src/theme-colors.ts`). It never touches `--primary` or the status colors.
- A seasonal theme shows only inside the signed-in app (`isAppPath`), and replaces every theme for anyone who has
  not picked another while it is in season (`isInSeason`, its `available` window). Picking another theme in the
  app sets `SEASONAL_OFF_COOKIE`. What a pick writes is `themeCookieWrites`.
- Keep a seasonal theme in its own `<name>-theme.ts` file that declares everything about it on the `SeasonalTheme`
  object. Remove it by deleting that file, its `seasonalThemes` entry and its export. To preview one, widen its
  window.

## Copy from

- Module layout with `moduleMeta` and a `RecordOutlet`: `apps/erp/app/routes/x+/accounting+/_layout.tsx`.
- Action: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.

## See also

- `.claude/rules/date-handling.md`, `.claude/rules/numeric-precision.md`, `.claude/rules/clientAction-patterns.md`
