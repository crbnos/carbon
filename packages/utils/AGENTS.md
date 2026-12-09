# @carbon/utils

## Rules no test proves yet

- A stored theme name that is no theme has no colors and renders the default (`isThemeName`). No test names `isThemeName`.
- No module here imports `@carbon/database` at runtime outside its pure subpaths. No check or test reads the imports.

## Domain terms

- No index — import from the module that defines the helper (`@carbon/utils/date`). With an index, a change to one module reran the tests of every importer of any module.
- Pure subpaths — precision, currency, posting, ledger and lease-month math live in `@carbon/database` (`@carbon/database/precision`, `@carbon/database/ledger`), because its journal builders need them and it cannot import this package. Import them from there.
- `async` — one object. `all` and `allSettled` take functions, not promises: a promise is already running. `background` is the only way to leave work running after a response; a bare unawaited promise can be cut off by the host.
- Stored names — a theme preset name (`THEME_PRESETS`) and an avatar style (`GENERATED_AVATAR_STYLES`) are stored in browsers and user rows. Only add; a rename or a removal drops what users chose.
- `Operator` — the condition vocabulary of `src/rules.ts`. Storage rules, sales rules and workflows share it, and the evaluator gates real inventory transactions and sales lines.

## Never

- Add an `index.ts`.
- Import `@carbon/auth`, `@carbon/kv` or the `@carbon/database` root at runtime. This package runs in the browser. A type-only import is fine.
- Add IO: no network, file or database call. `src/supabase.ts` only wraps a client the caller passes in. File and image code belongs in `@carbon/files`.
- Add `node:crypto` or another Node-only import. `src/hash.ts` is the browser-safe hash.
- Add a dependency without asking. Every app bundles this package.

## How it connects

- @carbon/env — depends on this package, so code here reads `process.env` itself when it must (`TRUSTED_PROXIES`).

## Theme system

- The choice is a `theme` cookie per browser, never a database column. Each app's `getTheme` (`services/theme.server.ts`) resolves the theme to render through `themeForRequest` and `resolveTheme`.
- An unknown stored name renders the default (`DEFAULT_THEME_NAME`). Removing a theme needs no migration.
- A theme with colors (`Theme.colors`: the presets and `custom:<base>:<highlight>:<g|s>`) takes its accent from its highlight (`themeAccent`) and colors the app frame, the module sidebar and the page (`packages/utils/src/theme-colors.ts`). It never touches `--primary` or the status colors.
- Keep a seasonal theme in its own `<name>-theme.ts` file that declares everything about it on the `SeasonalTheme` object. Remove it by deleting that file, its `seasonalThemes` entry and its export. To preview one, widen its window.
