# @carbon/locale

The Lingui runtime for the apps: which languages exist, which one a request gets, and the provider that activates a catalog for each render. The `.po` catalogs live here too.

## The rules are the test titles

`createI18n` is tested in `src/i18n.test.ts`, in production mode too. The apps' builds compile the catalogs; `pnpm lingui:check` extracts and compiles them on demand. A feature's pull request leaves them alone: a translation pull request (`pnpm translate`) extracts its new strings.

## Rules no test proves yet

- `resolveLanguage` drops the region ("pt-BR" is "pt") and answers `defaultLanguage` for a language that is not supported.
- `defaultLanguage` is `DEFAULT_LANGUAGE` when that is a supported language, else English.
- `LocaleProvider` makes a new Lingui instance for each language and catalog. Nothing uses the global instance.

## Where to start reading

- The language list and the fallback: `src/config.ts`.
- The provider, `LocaleProvider`, and the runtime it uses, `createI18n`: `src/i18n.tsx`.
- Which sources feed which catalog: `lingui.config.js` at the repo root.
- Loading a catalog on the server and in the browser: `apps/erp/app/services/lingui.ts` (`preloadCatalog`, `getCatalog`, `useCatalog`).

## Domain terms

- Supported language — one listed in `supportedLanguages`, in `languageNativeLabels` and in `lingui.config.js`. All three change together.
- Catalog — `packages/locale/locales/{locale}/erp.po` and `mes.po`. The `.po` files are committed. The compiled `.mjs` files are ignored by git and made by the build.
- Shared sources — both catalogs include `packages/react`, `packages/form`, `packages/account`, `packages/shop-floor` and the printing UI, so a string there is translated twice.
- Dutch — `packages/locale/locales/nl/` exists but `nl` is in neither list. It is not a supported language.
- Glossary — `packages/locale/locales/glossary.json` holds the approved terms the translation step uses.
- Message descriptor — `msg` makes a string to translate later (a breadcrumb, a constant). It does not translate.

## Never

- Call `t` imported from `@lingui/core/macro`. It reads the global instance, which is never activated, and can crash a server render. Use `useLingui` or `Trans` from `@lingui/react/macro`.
- Make a runtime with `setupI18n`: use `createI18n`. Without its message compiler, production shows a string missing from the catalog as `Delete {name}?`. oxlint reports it.
- Write user-facing text outside `msg`, `useLingui` or `Trans`.
- Commit a compiled catalog.
- Add or remove a language, or change the fallback or `LocaleProvider`, without asking. Every app mounts it in `root.tsx`.

## How it connects

- apps — each `root.tsx` wraps the page in `LocaleProvider`.
- @carbon/env — the default language comes from `getBrowserEnv`. This package imports no other workspace package.
- @carbon/content — the glossary's terms are message descriptors and are extracted into the ERP catalog.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/locale
```

## Design records

- `.claude/rules/i18n-lingui-system.md` — marking strings, the extract, translate and compile steps, the pitfalls.
