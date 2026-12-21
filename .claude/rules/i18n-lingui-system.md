---
description: i18n via Lingui — how strings are marked, extracted, compiled, and loaded at runtime in ERP/MES.
paths:
  - "packages/locale/**"
  - "lingui.config.js"
  - "apps/erp/app/**/*.tsx"
  - "apps/mes/app/**/*.tsx"
---

# i18n with Lingui

Applies when you write user-facing text in ERP, MES or a shared UI package, add a language, or touch the catalogs and their loading.

## Do

- Translate in a component with `const { t } = useLingui()` from `@lingui/react/macro`, then `` t`…` ``. In JSX, use `<Trans>` from the same module.
- Build a string to translate later (a breadcrumb, a constant) with `msg` from `@lingui/core/macro`. Render it with the context runtime (`i18n._(descriptor)`).
- Put `t` in the deps of a `useMemo` or `useCallback` that calls it.
- After you add strings, run `pnpm lingui:extract` and commit the `.po` changes. Run `pnpm translate` (or the `translate` skill) to fill the other locales.
- Add a language to `locales` in `lingui.config.js`, to `supportedLanguages` and to `languageNativeLabels` (`packages/locale/src/config.ts`), all together.
- Write catalog paths in `lingui.config.js` as `<rootDir>/…`: the plugin resolves them against the config folder while Vite runs from `apps/<app>`.
- Get the Lingui Vite plugin through `carbon()` (`@carbon/dev/vite`). It wraps the plugin in `linguiWithoutIdQuery`, so a route module with a `?…` query id still parses as TypeScript.
- On the server, `await preloadCatalog(language)` before you render; in the browser, before `hydrateRoot`. A non-`en` page hydrated against an empty catalog does not match the server markup.

### Plurals

- In JSX, use `<Plural value={n} one="# day" other="# days" />` from `@lingui/react/macro`.
- `plural()` from `@lingui/core/macro` inside `useLingui().t` folds into the `t` message only when the enclosing component or hook is a function declaration or a plain `const X = () => …`.
- Inside a component passed inline to a call (`memo((props) => …)`, most ERP tables), Lingui expands `plural()` into a call on the global instance, which throws at runtime. Extract, typecheck and oxlint do not catch it. Build the string in a function-declaration hook and call that hook from the component.
- Check a new one by compiling the file (Vite `transformRequest`): no `@lingui/core` import may appear in the output.

## Never

- Call `t` from `@lingui/core/macro`. It calls the global instance, which is never activated, and throws "Attempted to call a translation function without setting a locale".
- Return the catalog from a loader. The root loader preloads it and returns nothing about it; `useCatalog` reads it.
- Commit a compiled `.mjs` catalog: the build makes them.
- Confuse the two providers in `root.tsx`: `LocaleProvider` is Lingui's; `I18nProvider` from `@react-aria/i18n` only sets ARIA locale formatting.
- Expect `nl` to work: `packages/locale/locales/nl/` is in neither language list.
- Put a word-choosing ternary inside t`` or <Trans> (`${n === 1 ? "day" : "days"}`): Lingui extracts it as a placeholder and every locale shows English. Use <Plural> or two whole t phrases.
- Put a string literal containing { or } inside <Trans> or t`` ({"%{yy}"}): Lingui inlines it and parses the braces as ICU placeholders. Pass it as a named variable.
- Commit TS or JS while unrelated unstaged message edits are in the tree: the pre-commit hook extracts from the working tree and stages every `.po` file.
- Pass a member expression (`gaps.methods`) to a `Plural`, `t` or `Trans` placeholder: the id becomes `{0}` and extract drops the old id's translations. Bind a named variable.
- Pass `t` from `useLingui()` into a helper and tag it there: the macro transforms `t` only where `useLingui()` binds it. Pass finished strings.

## Enforced by a check

- `no-restricted-imports` (oxlint) — no `t` from `@lingui/core/macro`.
- `carbon/lingui-macro-misuse` — no `i18n._(msg`…`)`.

## Copy from

- A plural in a memo'd table: `useBatchCountMessages` (`apps/erp/app/modules/production/ui/Batches/BatchesTable.tsx`), `useReleasedJobsMessage` (`apps/erp/app/modules/production/ui/Jobs/JobsTable.tsx`).
- A plural in a hook: `useBehindTargetLabel` (`apps/mes/app/components/JobOperation/JobOperation.tsx`).
- Breadcrumb descriptors and how they render: `handle` in any `x+` route; `apps/erp/app/components/Layout/Topbar/Breadcrumbs.tsx`.
- Catalog loading: `preloadCatalog`, `getCatalog`, `useCatalog` (`apps/erp/app/services/lingui.ts`), `apps/erp/app/entry.client.tsx`, and the root `loader` and `shouldRevalidate` in `apps/erp/app/root.tsx`.

## Terms

- Catalogs — `packages/locale/locales/{locale}/erp.po` and `mes.po`. Which sources feed each one is `catalogs` in `lingui.config.js`.
- Compile — `@lingui/vite-plugin` turns each `.po` import into a hashed chunk per locale. The four apps' builds take the `.po` files they import as Turborepo inputs (each app's `turbo.json`); nothing reads the `.mjs` that `lingui:compile` writes.
- `lingui:clean` — strips `POT-Creation-Date` and `#:` origin lines from the `.po` files to cut diff churn. `translate` runs it last.

## See also

- `packages/locale/AGENTS.md` — the languages, the provider.
- `.claude/skills/translate/SKILL.md` — filling missing translations.
