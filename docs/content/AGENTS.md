# @carbon/content

- `stemInflection` (`docs/content/src/search.ts`) is the one stemmer for docs search, MCP `search_tools` and the agent's `search_docs`.
- One crisp sentence per glossary definition; the story lives behind `href`. Ask before adding a term or changing an `href`.
- No `fs` or Node-only import outside tests. Never `getTermText` or `getDefinitionText` in ERP/MES UI (use `i18n._(entry.term)`). Never import `./agent-kb` from a non-Vite runtime or from shared UI.
