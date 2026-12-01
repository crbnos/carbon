# @carbon/locale

The Lingui runtime for the apps: which languages exist, which one a request
gets, and the provider that activates a catalog for each render. The `.po`
catalogs live here too.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

This package has no tests. Whether every string is extracted and compiles is
checked by `pnpm lingui:check`.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- `resolveLanguage` drops the region ("pt-BR" is "pt") and answers
  `defaultLanguage` for a language that is not supported.
- `defaultLanguage` is `DEFAULT_LANGUAGE` when that is a supported language,
  else English.
- `LocaleProvider` makes a new Lingui instance for each render and activates
  it. Nothing uses the global instance.

## Where to start reading

- The language list and the fallback: `src/config.ts`.
- The provider: `LocaleProvider` in `src/i18n.tsx`.
- Which sources feed which catalog: `lingui.config.js` at the repo root.
- Loading a catalog on the server and in the browser:
  `apps/erp/app/services/lingui.ts` (`preloadCatalog`, `getCatalog`,
  `useCatalog`).

## Domain terms

- **Supported language** — one listed in `supportedLanguages`, in
  `languageNativeLabels` and in `lingui.config.js`. All three change together.
- **Catalog** — `packages/locale/locales/{locale}/erp.po` and `mes.po`. The
  `.po` files are committed. The compiled `.mjs` files are ignored by git and
  made by the build.
- **Shared sources** — both catalogs include `packages/react`,
  `packages/form`, `packages/account` and the printing UI, so a string there
  is translated twice.
- **Dutch** — `packages/locale/locales/nl/` exists but `nl` is in neither
  list. It is not a supported language.
- **Glossary** — `packages/locale/locales/glossary.json` holds the approved
  terms the translation step uses.
- **Message descriptor** — `msg` makes a string to translate later (a
  breadcrumb, a constant). It does not translate.

## Never

- Call `t` imported from `@lingui/core/macro`. It reads the global instance,
  which is never activated, and can crash a server render. Use `useLingui` or
  `Trans` from `@lingui/react/macro`.
- Write user-facing text outside `msg`, `useLingui` or `Trans`.
- Commit a compiled catalog.
- Add or remove a language, or change the fallback or `LocaleProvider`,
  without asking. Every app mounts it in `root.tsx`.

## How it connects

- **apps** — each `root.tsx` wraps the page in `LocaleProvider`.
- **@carbon/env** — the default language comes from `getBrowserEnv`. This
  package imports no other workspace package.
- **@carbon/content** — the glossary's terms are message descriptors and are
  extracted into the ERP catalog.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/locale
```

## Design records

- `.claude/rules/i18n-lingui-system.md` — marking strings, the extract,
  translate and compile steps, the pitfalls.
