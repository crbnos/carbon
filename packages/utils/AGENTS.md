# @carbon/utils

Pure helpers shared by every app and package: dates, formatting, errors, the rule engine, themes, and the planning, rental and lease math.

## The rules are the test titles

```bash
cd packages/utils && pnpm exec vitest list
```

- One database test proves a helper against SQL: `tests/integration/planning/planning-sizing-parity.test.ts`. Other database tests import helpers from here but test their own module.
- There are no browser tests of this package.

## Rules no test proves yet

- A stored theme name that is no theme has no colors and renders the default (`isThemeName`). No test names `isThemeName`.
- No module here imports `@carbon/database` at runtime outside its pure subpaths. No check or test reads the imports.

## Where to start reading

`src/` paths are in this package. One file is one module; `src/` is the list.

- Is there already a helper: the file names in `src/`, then `src/arrays.ts`, `src/string.ts`, `src/object.ts`.
- Display and input of a number: `src/format.ts`.
- A date on the server: `src/datetime.ts`. A date anywhere: `src/date.ts`.
- Why a call failed, as data: `describeCause` (`packages/database/src/error-reason.ts`, re-exported as `@carbon/utils/error-reason`).
- Bounded parallel work and work a request leaves running: `src/async.ts`.
- The rule engine: `src/rules.ts`, `src/field-registry.ts`, `src/rules-schema.ts`.
- Dangerous goods: the class and packing group lists, the rules between the fields (`dangerousGoodsProblems`) and the printed description (`formatDangerousGoodsDescription`): `src/dangerous-goods.ts`. The lists are also CHECK constraints of `itemDangerousGoods`: change both together.

## Domain terms

- No index — import from the module that defines the helper (`@carbon/utils/date`). With an index, a change to one module reran the tests of every importer of any module.
- Pure subpaths — precision, currency, posting, ledger and lease-month math live in `@carbon/database` (`@carbon/database/precision`, `@carbon/database/ledger`), because its journal builders need them and it cannot import this package. Import them from there.
- Kind, not digits — a call site picks a format kind and never a digit count. Money (`moneyFormatOptions`): the currency's decimals are the floor and the ceiling. A per-unit rate (`rateFormatOptions`): they are the floor only, and the ceiling is `SCALE`. See `.claude/rules/numeric-precision.md`.
- `async` — one object. `all` and `allSettled` take functions, not promises: a promise is already running. `background` is the only way to leave work running after a response; a bare unawaited promise can be cut off by the host.
- Client IP — `getClientIp` reads the last `X-Forwarded-For` entry, the one a caller cannot forge. The request host is caller-influenced: compare with it, never build a link from it.
- `redirect` — goes to a path on this origin only; anything else lands on the home page. `redirectExternal` leaves the origin with a URL the server built. `safePath` is for a destination that is stored, not redirected to.
- Stored names — a theme preset name (`THEME_PRESETS`) and an avatar style (`GENERATED_AVATAR_STYLES`) are stored in browsers and user rows. Only add; a rename or a removal drops what users chose.
- `Operator` — the condition vocabulary of `src/rules.ts`. Storage rules, sales rules and workflows share it, and the evaluator gates real inventory transactions and sales lines.
- Field-to-field condition — a `Condition` with `valueField` compares its field with another field of the context, not a fixed `value`. An empty compared field leaves the condition out of the rule (`all`, `any` and `none` alike; a rule left with nothing to judge passes), so the bin's field goes in `field` and the item's in `valueField`; `canCompareFields` is that rule, and the AST schema refuses any other pair or an operator other than `eq`/`neq`. Only storage rules offer it: `item.storageTypeId`, which the storage evaluator reads from `itemStorage` (`packages/ee/src/rules/storage/server.ts`), is left out of `getFieldsForSalesRules`.
- Planning sizing — `computePlanningOrders` takes `todayDate` as input and reads no clock. The MRP engine and the item planning tab size an order through it, and it must match the SQL `calculate_quantity_to_order`.
- `needsAccess` — the reason a refused gate carries: `pages: [{ page, level }]` and `match: "all" | "any"` (`NeedsAccessReason`). Every other code is a `ValueReason` of names. Only `needs-access` reads the page registry at run time, so `error-reason` stays light.
- `requireAffected` — a single-record write that changed no row is an error with `NOT_APPLIED_CODE`, not a silent success.

## Never

- Add an `index.ts`.
- Import `@carbon/auth`, `@carbon/kv` or the `@carbon/database` root at runtime. This package runs in the browser. A type-only import is fine.
- Add IO: no network, file or database call. `src/supabase.ts` only wraps a client the caller passes in. File and image code belongs in `@carbon/files`.
- Add `node:crypto` or another Node-only import. `src/hash.ts` is the browser-safe hash.
- Add a dependency without asking. Every app bundles this package.

## How it connects

- @carbon/database — this package depends on it, never the reverse. `src/revenue-schedule.ts`, `src/rental-periods.ts`, `src/lessor-lease.ts` and `src/error-reason.ts` re-export database modules of the same name.
- @carbon/env — depends on this package, so code here reads `process.env` itself when it must (`TRUSTED_PROXIES`).
- @carbon/react — holds the browser half of mode, theme and text size (`useMode`, `useThemeValue`, `useUiScale`). This package holds the cookie and color math.
- @carbon/ee — the workflow definition types import `Operator`.
- erp, mes — register Vercel's `waitUntil` with `onBackground` in `entry.server.tsx`. Lint (`no-restricted-imports` for `redirect`, `carbon/no-raw-forwarded-headers`) and the `no-raw-rounding` check send app code to the helpers here.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/utils
```

## Design records

- Numeric precision: `.claude/rules/numeric-precision.md`
- Dates: `.claude/rules/date-handling.md`
- Themes and seasons: Theme system, below.

## Theme system

- The choice is a `theme` cookie per browser, never a database column. Each app's `getTheme` (`services/theme.server.ts`) resolves the theme to render through `themeForRequest` and `resolveTheme`.
- An unknown stored name renders the default (`DEFAULT_THEME_NAME`). Removing a theme needs no migration.
- Test a stored name with `isThemeName`. Read the theme to render in the browser with `useThemeValue()`.
- Define themes in `packages/utils/src/themes.ts` (`themes`, `presetThemes`, `seasonalThemes`). A theme supplies HSL values for the CSS variables and its four `mesh` colors per mode.
- A theme with colors (`Theme.colors`: the presets and `custom:<base>:<highlight>:<g|s>`) takes its accent from its highlight (`themeAccent`) and colors the app frame, the module sidebar and the page (`packages/utils/src/theme-colors.ts`). It never touches `--primary` or the status colors.
- A seasonal theme shows only inside the signed-in app (`isAppPath`), and replaces every theme for anyone who has not picked another while it is in season (`isInSeason`, its `available` window). Picking another theme in the app sets `SEASONAL_OFF_COOKIE`. What a pick writes is `themeCookieWrites`.
- Keep a seasonal theme in its own `<name>-theme.ts` file that declares everything about it on the `SeasonalTheme` object. Remove it by deleting that file, its `seasonalThemes` entry and its export. To preview one, widen its window.
