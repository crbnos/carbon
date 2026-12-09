# @carbon/locale

- `LocaleProvider` makes a Lingui instance per render; the global instance is never activated.
- `resolveLanguage` drops the region and falls back to `defaultLanguage` (`DEFAULT_LANGUAGE` when supported, else English).
- `supportedLanguages`, `languageNativeLabels` and `lingui.config.js` change together. `packages/locale/locales/nl/` is not a supported language.
- No user-facing text outside `msg`, `useLingui` or `Trans`. Ask before adding or removing a language or changing the fallback.
