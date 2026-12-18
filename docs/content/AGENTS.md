# @carbon/content

Carbon's written content: the docs site's MDX, the manufacturing glossary, and the helpers that turn both into text apps and agents can read. The `docs/` Next app renders the MDX; ERP, MES and packages import the helpers.

## The rules are the test titles

```bash
cd docs/content && pnpm exec vitest list
```

- No test under `tests/` uses this package. The agent's reads of the pages are tested in `apps/erp/app/modules/agent/agent.kb.test.ts`.

## Where things are

- `docs/**`, `guides/**` — the pages. Fumadocs reads them through `docs/source.config.ts`.
- `src/glossary/` — term definitions for ERP/MES field help and the docs `<Term>` popovers.
- `src/corpus.ts` — MDX to plain markdown. Pure: callers bring the raw text.
- `src/agent-kb.ts` — every page, stripped and split into sections, for the in-app agent (`import.meta.glob`).
- `src/search.ts` — `stemInflection`, the one stemmer for docs site search, MCP `search_tools` and the agent's `search_docs`.

## Do

- Write a glossary `term` and `definition` as Lingui `msg` descriptors (`@lingui/core/macro`), so extraction picks them up. One crisp sentence per definition; the full story lives behind `href`.
- Use `TermId` where an id is known at compile time. Aliases resolve at runtime through `lookupEntry`; never add one to the `TermId` union.
- Stay isomorphic: no `fs` or other Node-only import outside tests.
- Keep `links.test.ts` green. It checks every glossary `href`, every hardcoded `DOCS_URL` link under `apps/*/app` and `packages/*/src`, and every internal MDX link against real pages and heading anchors (`headingAnchor`, github-slugger rules: "A — B" becomes `a--b`).
- Ask first before you add a glossary term (it must map to a real ERP concept) or change a term's `href`.

## Never

- Use `getTermText` or `getDefinitionText` in ERP/MES UI. Use `i18n._(entry.term)`, so the user sees their locale.
- Import `./agent-kb` from a non-Vite runtime (the docs app, Node scripts). Feed raw MDX into `./corpus` instead.
- Import `./agent-kb` from `@carbon/react` or other shared UI: it bundles every page.

## See also

```bash
pnpm exec turbo run typecheck --filter=@carbon/content
pnpm --filter @carbon/content test
pnpm exec oxlint docs/content
```

- Writing docs pages: the `carbon-docs` skill. How the pages reach the site and the agent: `.claude/rules/agent-knowledge-base.md`.
- The agent's use of these pages: `searchDocs` and `readDoc` in `apps/erp/app/modules/agent/agent.service.ts`.
