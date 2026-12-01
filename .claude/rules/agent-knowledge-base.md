---
description: Docs MDX, the glossary and the in-app agent's doc corpus all live in @carbon/content — nothing is generated or committed separately.
paths:
  - "apps/erp/app/modules/agent/**"
  - "docs/content/**"
  - "docs/source.config.ts"
  - "docs/app/llms*/**"
---

# Docs content → site, agent, apps

`@carbon/content` (`docs/content`): the docs MDX, the glossary, and the in-app
agent that answers from them (`apps/erp/app/modules/agent`).

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

```bash
# The corpus, the glossary, every docs link and anchor, the stemmer
cd docs/content && pnpm exec vitest list
# The agent: history, doc search and reads, the chat request, the prompt
cd apps/erp && pnpm exec vitest list app/modules/agent
```

No database or browser test covers the agent's threads.

Write a title as the rule ("keeps every page and section read within budget"),
never as the mechanism.

## Rules no test proves yet

- A thread read loads only the newest `MAX_THREAD_MESSAGES` messages, and never
  the read-tool outputs.
- A retry answers the stored question only when its text matches; otherwise it
  saves and answers the sent text (`startAgentTurn`).
- An answer is saved in one transaction under the id the server minted
  (`generateMessageId`); a failed turn saves nothing.
- Threads are deleted `AGENT_THREAD_TTL_DAYS` after their last message
  (`purgeStaleAgentThreads`, from the daily `cleanup` cron).
- The browser follows a `navigate` result only when it is a `/x/` url
  (`resolvePage`, `AgentNavigate`).

## Where to start reading

- What each consumer reads: `agentDocs` (`docs/content/src/agent-kb.ts`),
  `parsePage` and `stripComponents` (`docs/content/src/corpus.ts`),
  `docs/lib/corpus.ts` (llms.txt), `docs/app/api/search/route.ts` (site search).
- The agent's doc search and reads: `searchDocs`, `readDoc` (`agent.kb.ts`), over
  `createDocSearch` (`packages/ee/src/mcp/doc-search.ts`).
- The agent's tools: `createAgentTools` (`agent.tools.ts`).
- A turn: `startAgentTurn` (`agent.server.ts`), then `streamChat` (`agent.service.ts`).
- Stored rows ↔ model and panel messages: `buildModelHistory`,
  `toDisplayMessages`, `toStoredParts` (`agent.history.ts`).

## Domain terms

- **One corpus** — the site, `/llms.txt`, `/llms-full.txt`, site search and the
  agent all read the same MDX. All machine readers strip it through the one
  `stripComponents`, so they never disagree about a page.
- **No committed copy** — `import.meta.glob` bakes every page into the ERP server
  build. A docs edit reaches the agent at the next ERP build, and at once in dev.
  The ERP image copies `docs/content`, and a push to it redeploys ERP and MES.
- **Section** — doc search indexes a page split at its `##`/`###` headings. A
  section's anchor is the site's own (`headingAnchor`).
- **Bounded reads** — every tool result is re-sent on every later step, so every
  read has a size cap.
- **Server-owned thread** — the browser sends only its new question (or a retry)
  and the thread id. Nothing the browser holds reaches the model.
- **Read-only, docs-only** — the agent has no tool that reads the customer's data.

## Never

- Import `@carbon/content/agent-kb` outside a Vite build (the docs app, Node
  scripts): `import.meta.glob` is Vite-only. Feed raw MDX to `parsePage` instead.
- Add `fs` or any Node-only import to `@carbon/content`: browser code imports
  `@carbon/content/glossary` from it.
- Hardcode a docs URL without keeping `links.test.ts` green.
- Move doc search ranking into `@carbon/content`: the corpus is AGPL and the
  ranking stays in `packages/ee`, on purpose.
- Move the MDX out of `docs/`: fumadocs-mdx drops the leading `../` of a content
  folder outside the app, which breaks `getText("raw")`.

## How it connects

- **docs site** — Fumadocs reads `docs/content/docs` and `docs/content/guides` via
  `docs/source.config.ts`.
- **ee / MCP** — `createDocSearch` shares the `search_tools` engine, aliases and
  `stemInflection`.
- **utils** — the model is `agentChatModel` (`packages/utils/src/llm.ts`).
- **jobs** — `purgeStaleAgentThreads` runs from `cleanup`.
- **ERP/MES field help** — `@carbon/content/glossary`; any docs link uses
  `docUrl` / `DOCS_URL`.

## Typecheck

```bash
pnpm --filter @carbon/content typecheck
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The package: `docs/content/AGENTS.md`
- The chat SDK: `apps/erp/app/modules/agent/AGENTS.md`
