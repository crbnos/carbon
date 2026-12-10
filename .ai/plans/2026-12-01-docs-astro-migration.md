# Docs site: Next.js to Astro — implementation plan

**Spec:** none. The input is the user's request to plan the move to Astro.
**Research:** the sections "Measured today" and "Fumadocs on Astro" of this file.
**Closest sibling:** none. This is not a record type.
**Branch:** `docs/tune-next` for Part A. `docs/astro` for Part B.
**Base:** `main` at `b59f57e66f`. PR crbnos/carbon#2408 overlaps. See "Overlap with PR 2408".

🛑 Do not start Part B before the user answers the questions in "Open questions".

## Recommendation

**Do Part A. Do not start the Astro move for CI time or install weight.**

1. The build is slow because of our code, not because of Next.js. `docs/app/api/layout.tsx` passes both API sidebar trees as props to client components. React serializes both trees into each of the 2,500 API pages.
2. One change removes that. In a scratch copy it halved the build time and cut the output from 6.2 GB to 1.3 GB. The server HTML kept the same 157 sidebar links.
3. A second, optional change renders the API pages on request. It cut the output to 219 MB.
4. The install holds two copies of Next.js. One override line keeps Next.js 15 (278 MiB), and no workspace package depends on it. Part A removes it.
5. Astro removes no Next.js from the install. `@react-email/ui` in `packages/documents/package.json` depends on Next.js 16, so Next.js 16 stays.
6. `@fumadocs/astro` is at 0.3.0. npm has its first version from 2026-10-28, which is 34 days before this plan.

Astro still has a real benefit: less CPU per page and less JavaScript per page. Choose Part B for those reasons only, after Part A.

### What each option gives

| | Today | A1: sidebar data in a module | A1 + A2: API pages on request | Astro, part of the site (spike) |
|---|---|---|---|---|
| Pages built | 2,672 | 2,672 | 171 | 1,875 operation pages only |
| `next build` / `astro build`, wall time | 49.7 s | 23.4 s | 12.9 s | 22.1 s |
| CPU time (user + sys) | 204 s | 95 s | 41 s | 21 s |
| Output size | 6.2 GB | 1.3 GB | 219 MB | 163 MB |
| HTML of one operation page | 780 KB (73 KB gzip) | 198 KB (21 KB gzip) | same as A1 | 87 KB average, no sidebar |
| JavaScript of one operation page, gzip | 497 KB | 226 KB | same as A1 | 73 KB, no header, search or sidebar |
| Next.js in the install (macOS arm64) | 570 MiB | 293 MiB, with Task 3 | 293 MiB, with Task 3 | 293 MiB, because of `@react-email/ui` |

How we measured:

- One M-series Mac with 14 cores and 24 GB, shared with other work. The load average was 10 to 16. Next.js used 4 workers in each run.
- The first two columns ran one after the other at the same load. An earlier run of the first column took 83 s at a different load, so use the ratio and the CPU time, not the seconds.
- The Astro spike is not the full site. It has no Tailwind, header, sidebar, search, Data API pages or MDX pages. Do not read it as the full Astro build time.
- The JavaScript sizes leave out the 40 KB `nomodule` polyfill.
- The spike rendered the real `OperationPanel`, `SchemaTable` and `CodeBlock` as one React 19 island on Astro 7.4.13, with 1 process.
- `next build` ended with exit code 1 in the local runs, after all pages were built. See "Next.js 16.4.2 and advisories".

### CI and Vercel, from the logs

| Step of Docs run 46444267280 (2026-11-30, ubuntu-latest) | Time |
|---|---|
| Whole run | 5 min 30 s |
| `pnpm install --frozen-lockfile` with a restored cache | 15 s |
| Typecheck of `docs`, with `generate:mcp` | 88 s |
| `pnpm run build:docs` | 188 s |
| of that: compile | 31.9 s |
| of that: static pages, 2,672 | 2.3 min |

- Next.js is not the cost of the install step here. The step takes 15 s because the workflow restores `node_modules`.
- Run 46260941709 built in 123 s, so the build time differs by more than 1 minute between two runs on `main`.
- We did not measure Vercel. The Vercel API answered 403 for the `docs` project. The claim "up to 10 minutes" comes from `.github/workflows/docs.yml`. A 6.2 GB upload fits that claim, but this plan does not prove it. Task 4 measures it.

### The six qualities

| Quality | Part A | Part B: Astro |
|---|---|---|
| Predictable | Helps: less memory, less output. A2 costs: a broken API page fails on request, not in the build. | Costs: `@fumadocs/astro` had two breaking minors (0.2.0 and 0.3.0) in 2 weeks. A second React major enters the repo. |
| Observable | Neutral. Task 4 records the numbers. | Neutral. The site has no analytics today. Build logs list each page. |
| Refactorable | Helps: the sidebar has one data source. | Helps in the end: plain HTML first, and no server/client component split. Costs: 39 client files change. |
| Testable | Helps: the parity script covers 2,660 sitemap URLs. | Costs: `.astro` files need `astro check`. The repo uses TypeScript 7.1 beta, and nobody has tested that pair here. |
| Intuitive | Neutral. | Mixed: docs use Vite like the ERP. Authors must know which React components hydrate, and that islands share no context. |
| Scalable | Helps: page weight does not grow with the number of operations. | Helps more: cost per page is lower. Without A1, Astro repeats the same mistake. |

## Fumadocs on Astro

Sources: `https://www.fumadocs.dev/docs/astro/manual-installation`, the pages that `https://www.fumadocs.dev/docs/astro/llms.txt` lists, the `@fumadocs/astro` 0.3.0 package, and npm.

| Feature | On Astro | Carbon uses it today |
|---|---|---|
| Package | `@fumadocs/astro` 0.3.0. README of Fumadocs lists Astro as officially supported. No page calls it beta. | `fumadocs-mdx` 15.4.5, `fumadocs-core` and `fumadocs-ui` 16.15.14 |
| Required versions | `astro ^7.4.0`, `@astrojs/react ^7.0.0`, `fumadocs-core ^16.18.3`, `react ^19.2.0`, Node 22.23.4 | React 18.3.1 (workspace override), Node 24.22.1 (`.nvmrc`) |
| Content | Astro content collections, with `pageLoader()` and `metaLoader()`. The Fumadocs page says Astro uses these "instead of Fumadocs MDX". | `docs/source.config.ts`, 3 collections |
| MDX compiler | Sätteri, not unified. The options are `mdastPlugins`, `hastPlugins`, `rehypeCodeOptions`, `remarkStructureOptions`. There is no `remarkPlugins` option. | One remark plugin (`remarkStripAgentContext`), one shiki transformer |
| MDX components | With `components`, the content is a React island. Without it, the content renders as Astro MDX, and the page passes components to `<Content />`. | 2 component maps, 20 components in use |
| Page tree, TOC, `structuredData`, `getText("raw")` | Yes. `page.data.load()` returns `body`, `toc` and `structuredData`. `getText` is a method. | Yes |
| `DocsLayout`, `DocsPage` | Yes, as one React island with `client:load` | No. The site has its own layouts. |
| Other UI layouts | Not on the Astro pages we read | No |
| Search | Yes. The guide shows a static index. `createSearchAPI` takes a `Request`, so an on-demand route also works. | On-demand route with a `tag` filter and a custom sort |
| OpenAPI / API reference | Yes, `fumadocs-openapi` has an Astro page | No. `docs/scripts/generate-api-docs.mjs` is our own. |
| i18n | Yes | No |
| OG images | Yes, with Takumi. The Astro page is a short stub. | `next/og` |
| `llms.txt` | Yes, `fumadocs` CLI feature | Own routes on `@carbon/content/corpus` |
| RSS | Yes, with the `feed` package | Own route with the full MDX body |
| Twoslash | Documented with `fumadocs-mdx` config only | No |

### Facts that decide the design

1. `fumadocs-core` and `fumadocs-ui` need React 19. The workspace overrides React to 18.3.1. Next.js hides this, because the App Router bundles its own React. Astro does not.
2. A `"docs>react": 19.3.1` override works. We ran `pnpm install --lockfile-only` in a scratch copy. Only the `docs` importer and its peers moved to React 19.3.1.
3. That scratch lockfile also added `vite@8.4.0` and `vite@7.3.7`. The repo patches `vite@8.3.3`. So the docs site gets an unpatched Vite.
4. Two islands on one page do not share a React context. `ApiConfigProvider` and `GuideProvider` rely on one.
5. In Astro MDX, a React component gets its children as one HTML slot. `FieldTable` and `StatusFlow` inspect their children with `Children.toArray`, so they break.
6. `@carbon/content/glossary` uses the Lingui macro. Today `@lingui/swc-plugin` compiles it. On Vite, `@lingui/vite-plugin` must run with `descriptorFields: "message"`. The default removes the message from a production build.

## Inventory

### Routes

| Route today | File | On Astro |
|---|---|---|
| `/` (rewrite to `/docs`) | `docs/next.config.mjs` | `src/pages/index.astro`, same page, canonical `/docs` |
| `/docs/**`, 113 pages | `docs/app/docs/[[...slug]]/page.tsx`, `layout.tsx` | `src/pages/docs/[...slug].astro` |
| `/guides` (307 to `/guides/order`) | `docs/app/guides/page.tsx` | redirect with status 307 |
| `/guides/:chapter`, 15 pages | `docs/app/guides/[chapter]/page.tsx` | `src/pages/guides/[chapter].astro`, one chapter per page |
| `/api`, `/api/authentication`, `/api/mcp`, `/api/sdks` | `docs/app/api/**/page.tsx` | 4 `.astro` pages |
| `/api/operations/:operation`, 1,875 pages | `docs/app/api/operations/[operation]/page.tsx` | `src/pages/api/operations/[operation].astro` |
| `/api/data`, `/api/data/authentication` | `docs/app/api/data/**/page.tsx` | 2 `.astro` pages |
| `/api/data/:module/:resource`, 626 pages | `docs/app/api/data/[module]/[resource]/page.tsx` | `src/pages/api/data/[module]/[resource].astro` |
| `/changelog`, `/changelog/:slug`, 24 entries | `docs/app/changelog/**` | 2 `.astro` pages |
| `/changelog/rss.xml` | `docs/app/changelog/rss.xml/route.ts` | prerendered endpoint. The MDX body needs its own compile. See Task 14. |
| `/api/search` (dynamic) | `docs/app/api/search/route.ts` | endpoint with `prerender = false` |
| `/api/status` (cached 60 s) | `docs/app/api/status/route.ts` | endpoint with `prerender = false` and `s-maxage=60` |
| `/og` (dynamic PNG) | `docs/app/og/route.tsx` | endpoint with `prerender = false` and `@vercel/og`. `next/og` has no equivalent in Astro core. |
| `/llms.txt`, `/llms-full.txt` | `docs/app/llms*/route.ts` | prerendered endpoints |
| `/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest` | `docs/app/{robots,sitemap,manifest}.ts` | prerendered endpoints |
| 404 | `docs/app/not-found.tsx` | `src/pages/404.astro` |
| 11 redirects, status 308 | `docs/next.config.mjs` | `redirects` in the Astro config, plus 2 on-demand routes for the dynamic ones |
| Middleware | none | none |

### The rest

| Item | Today | On Astro |
|---|---|---|
| Client components | 39 `"use client"` files in `docs/components` | React islands, or `.astro` with a small script |
| `next/link`, `next/navigation` | 18 imports each, in 23 component files | `<a>` and `window.location`. Task 5 makes the seam first. |
| Contexts | `ApiCtx`, `GuideCtx`, `CloseCtx`, Fumadocs `RootProvider` | no equivalent between islands. Tasks 6 and 8. |
| Window events | `carbon:home`, `carbon:open-mobile-nav`, `carbon:open-search` | work as they are |
| Async server components | `endpoint-section.tsx`, `createRelativeLink` | `.astro` frontmatter. No MDX file uses a relative link, so `createRelativeLink` goes. |
| MDX | 152 files, no `import` lines, 36 expression attributes | same files, no edits |
| MDX components in use | Field 630, Term 474, Callout 358, Card 289, Status 189, Step 132, Screenshot 118, FieldTable 106, Cards 92, AgentContext 75, EnvVar 74, Accordion 48, StatusFlow 42, Steps 37, JournalStep 36, Figure 27, Diagram 16, EnvVars 10, PlanBadge 8, Divider 7, Glossary 1 | `.astro` components. Tabs, ScrollReveal, FeatureCallout, Checklist, Frame and Eyebrow have 0 uses, so do not port them. |
| Unused files | `chapter-nav.tsx`, `site-header.tsx`, `mdx-code-block.tsx`, `lib/layout.shared.tsx`, `motion`, `non.geist` | do not port |
| Search | `search-command.tsx`, `lib/search-index.ts`, zbsearch, 80 rows maximum | same files, same endpoint |
| Generators | `docs/scripts/generate-api-docs.mjs` reads `packages/database/src/swagger-docs-schema.ts` and `tool-metadata.json` | unchanged |
| Changelog thumbnails | `docs/scripts/generate-changelog-thumbnail.mjs` writes `docs/public/changelog/*.svg` | unchanged |
| RSS consumer | `packages/jobs/src/inngest/functions/tasks/changelog-dispatch.feed.ts` parses `guid`, `title`, `link`, `description`, `pubDate`, `category` | the feed keeps its bytes outside `content:encoded` |
| ERP "What's new" | links to `/changelog/<slug>` from the stored `guid` | URL parity covers it |
| Analytics | none | none |
| Fonts | `next/font/google`: Archivo, JetBrains Mono | Astro fonts with the Google provider, same CSS variables |
| Theme tokens | `docs/app/{global,editorial,reference}.css`, `@carbon/config/tailwind/theme.css` | same files, with `@tailwindcss/vite`. `#nd-*` rules and the `fumadocs-ui` CSS imports go. |
| View transitions | literal `<style>` in the changelog layout, `startViewTransition` in guides | native `@view-transition` |
| Speculation rules | prerender on hover, not for `/api/*` | same `<script>` |
| Vercel | `docs/vercel.json`, builds `main` only | same file, `@astrojs/vercel` adapter |
| Turborepo | `docs/turbo.json` depends on `//#generate:mcp`. Root `turbo.json` lists `.next/**`, `.source/**`, `lib/*.generated.ts`. | add `.astro/**`, `.vercel/**` is already there |
| `@carbon/content` in the docs | `./glossary`, `./search`, `./corpus` | unchanged |
| `@carbon/content` in the ERP | `./glossary`, `./links`, `./search`, `./agent-kb` (Vite glob over `docs/content`) | untouched. No task edits or moves `docs/content`. |

## Next.js 16.4.2 and advisories

- `pnpm-workspace.yaml` pins `next@16` to 16.4.2. The npm advisory API lists moderate advisories for `next` up to 16.4.4. Examples: GHSA-mfr8-8qww-v76h and GHSA-7qx7-33qx-rqx2. npm `latest` is 16.4.6.
- Local `next build` printed `SecurityFatalError` and ended with exit code 1. The Docs workflow run of 2026-11-30 passed and printed no such line.
- The error text told an AI agent to run `next upgrade` and to ask the user a set question. It came from tool output, so this plan does not follow it. Task 3 raises the pin as a normal dependency change that the user approves.

## Overlap with PR 2408

| File | PR 2408 changes | This plan changes |
|---|---|---|
| `.github/workflows/docs.yml` | parallel setup steps, pnpm cache path | Task 19 adds one path and the parity step |
| `pnpm-workspace.yaml` | settings move in from `package.json` | Task 3 edits `overrides`. The 2 `next@` lines are also in PR 2408, at lines 110 and 111. |
| `pnpm-lock.yaml` | pnpm 12 | regenerate after the merge |
| `packages/checks` | moves to `ci/checks` | Task 9 edits `license-headers.ts`. Use the path that exists. |

Merge PR 2408 first. Then rebase this work.

## Progress

Part A — tune the current site
- [x] Task 1: Add the URL parity script and capture the baseline
- [x] Task 2: Move the API sidebar data into a generated module
- [x] Task 3: Keep one Next.js version and raise it
- [ ] Task 4: Measure CI and Vercel, then decide

Part B — Astro, only after a yes
- [ ] Task 5: Put Next.js imports behind two local modules
- [ ] Task 6: Replace `ApiCtx` with a module store
- [ ] Task 7: Remove child inspection and `fumadocs-ui` from MDX components
- [ ] Task 8: Render one guide chapter per page
- [ ] Task 9: Scaffold `docs/site` and prove 6 risky facts
- [ ] Task 10: Content collections, source, corpus and glossary
- [ ] Task 11: Reference pages and shared layout
- [ ] Task 12: Guide pages
- [ ] Task 13: API pages
- [ ] Task 14: Changelog pages and RSS
- [ ] Task 15: Endpoints
- [ ] Task 16: Redirects and 404
- [ ] Task 17: Fonts and CSS
- [ ] Task 18: Full parity run and browser verification
- [ ] Task 19: CI, Turborepo and repo checks
- [ ] Task 20: Switch the domain
- [ ] Task 21: Remove the Next.js app

## Dependencies

- Tasks 1, 2 and 3 are independent. Task 4 needs all three.
- Tasks 5 to 8 change the Next.js site. Each one ships alone, and the site stays deployable.
- Task 9 needs Tasks 5 to 8. Tasks 10 to 17 need Task 9. Tasks 12 to 17 are independent after Tasks 10 and 11.
- Task 18 needs Tasks 10 to 17. Tasks 20 and 21 need Tasks 18 and 19.

---

# Part A — tune the current site

## Task 1: Add the URL parity script and capture the baseline

**Depends on:** none
**Files:**
- Create: `docs/scripts/check-parity.mjs`
- Create (not in git): `docs/.parity/baseline.json`
- Modify: `docs/.gitignore` — add `.parity`

**Steps:**
1. Create `docs/scripts/check-parity.mjs` with the SPDX header and the code below. We ran this code on 58 production URLs.
2. Add `.parity` to `docs/.gitignore`.
3. Capture the baseline from production.

```js
// Usage: node scripts/check-parity.mjs capture <origin> <file> | compare <file> <origin>
// LIMIT=<n> captures every URL in EXTRA and the first n of the sitemap.
import { readFileSync, writeFileSync } from "node:fs";

const EXTRA = [
  "/", "/docs", "/docs/", "/guides", "/api", "/changelog", "/changelog/rss.xml",
  "/sitemap.xml", "/robots.txt", "/llms.txt", "/llms-full.txt",
  "/manifest.webmanifest", "/site.webmanifest",
  "/og?title=Jobs&eyebrow=Guide", "/api/search?query=purchase+order",
  "/api/search?query=job&tag=docs", "/api/status", "/no-such-page",
  "/docs/platform/deployment", "/docs/platform/architecture",
  "/docs/platform/single-sign-on", "/docs/reference/workflow-runs",
  "/docs/reference/api-keys", "/api-reference", "/api-reference/sales/customer",
  "/mcp", "/mcp/tools", "/mcp/tools/sales_getCustomers", "/mcp/authentication",
];

const pick = (html, re) => html.match(re)?.[1]?.trim() ?? null;
const text = (s) => s?.replace(/<[^>]+>/g, "").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").trim();

async function probe(origin, path) {
  const res = await fetch(origin + path, { redirect: "manual" });
  const type = res.headers.get("content-type")?.split(";")[0] ?? null;
  const location = res.headers.get("location");
  const out = { status: res.status, type, location: location && location.replace(origin, "") };
  if (res.status >= 300 && res.status < 400) return { status: out.status, location: out.location };
  if (type === "text/html") {
    const html = await res.text();
    out.title = text(pick(html, /<title[^>]*>([^<]*)/));
    out.canonical = pick(html, /<link rel="canonical" href="([^"]*)"/);
    out.description = text(pick(html, /<meta name="description" content="([^"]*)"/));
    out.ogImage = text(pick(html, /<meta property="og:image" content="([^"]*)"/));
    out.h1 = text(pick(html, /<h1[^>]*>([\s\S]*?)<\/h1>/));
    const main = html.match(/<main[\s\S]*?<\/main>/)?.[0] ?? "";
    out.anchors = [...main.matchAll(/<(?:h2|h3|section)[^>]*\sid="([^"]+)"/g)].map((m) => m[1]).sort();
  } else if (path === "/changelog/rss.xml") {
    const xml = await res.text();
    out.items = (xml.match(/<item>[\s\S]*?<\/item>/g) ?? []).map((i) => i.replace(/<content:encoded>[\s\S]*<\/content:encoded>/, ""));
    out.bodies = (xml.match(/<content:encoded>[\s\S]*?<\/content:encoded>/g) ?? []).map((b) => text(b.replace("<![CDATA[", "").replace("]]>", "")).replace(/\s+/g, " "));
  } else if (path === "/sitemap.xml") {
    out.urls = [...(await res.text()).matchAll(/<loc>([^<]+)/g)].map((m) => m[1]).sort();
  } else if (/llms|robots|webmanifest/.test(path)) out.body = await res.text();
  else if (path.startsWith("/api/search")) out.first = (await res.json()).slice(0, 8).map((r) => r.url);
  return out;
}

async function run(origin) {
  const xml = await (await fetch(`${origin}/sitemap.xml`)).text();
  const pages = [...xml.matchAll(/<loc>([^<]+)/g)].map((m) => new URL(m[1]).pathname);
  const paths = [...new Set([...EXTRA, ...pages.slice(0, Number(process.env.LIMIT ?? Infinity))])];
  const out = {};
  const queue = [...paths];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) out[p] = await probe(origin, p);
  }));
  return out;
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "capture") {
  const out = await run(a);
  writeFileSync(b, JSON.stringify(out, null, 1));
  console.log(`captured ${Object.keys(out).length} URLs`);
} else {
  const want = JSON.parse(readFileSync(a, "utf8"));
  let bad = 0;
  const queue = Object.entries(want);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      const got = await probe(b, e[0]);
      for (const key of Object.keys(e[1])) {
        if (JSON.stringify(e[1][key]) === JSON.stringify(got[key])) continue;
        bad++;
        console.log(`${e[0]} ${key}\n  want ${JSON.stringify(e[1][key])?.slice(0, 300)}\n  got  ${JSON.stringify(got[key])?.slice(0, 300)}`);
      }
    }
  }));
  console.log(`${Object.keys(want).length} URLs, ${bad} differences`);
  process.exit(bad ? 1 : 0);
}
```

**Verify:**
```bash
mkdir -p docs/.parity
node docs/scripts/check-parity.mjs capture https://docs.carbon.ms docs/.parity/baseline.json
# Expected: "captured <n> URLs", n at least 2,680 (2,660 sitemap URLs plus the extra list)
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json https://docs.carbon.ms
# Expected: "<n> URLs, 0 differences", exit code 0
```

**Out of scope:** the HTML body text. A content edit on `main` changes it between two runs.

## Task 2: Move the API sidebar data into a generated module

**Depends on:** none
**Files:**
- Modify: `docs/scripts/generate-api-docs.mjs` — write a third file, `docs/lib/nav-data.generated.ts`
- Modify: `docs/lib/api-data.ts` — remove `navTree`, keep the `Nav*` types
- Modify: `docs/lib/tools-data.ts` — remove `toolsNavTree` and `byEntity`, keep the `ToolNav*` types and `splitOperationName`
- Modify: `docs/components/api/contextual-nav.tsx` — import the 2 trees, drop the 2 props
- Modify: `docs/app/api/layout.tsx` — render `<ContextualNav />` with no props
- Modify: `docs/.gitignore`, `.dockerignore` — add `lib/nav-data.generated.ts` next to the 2 existing generated files
- Copy from (precedent): the `tools-data.generated.ts` block at the end of `docs/scripts/generate-api-docs.mjs`

**Steps:**
1. In the generator, build `toolsNavTree` and `navTree` with the sort rules that `tools-data.ts` and `api-data.ts` have today.
2. Write both trees as `JSON.parse("…")` exports, like the other 2 generated files.
3. Import both trees in `contextual-nav.tsx`. The file is already a client component, so the data goes into one cached JavaScript chunk.
4. Remove the props and the 2 tree imports from `docs/app/api/layout.tsx`.

**Verify:**
```bash
pnpm exec turbo run typecheck --filter=docs
# Expected: 2 successful tasks, 0 errors
pnpm run build:docs && du -sh docs/.next && wc -c < docs/.next/server/app/api/operations/accounting_closePeriod.html
# Expected: "Generating static pages ... (2672/2672)", about 1.3G, about 198000 bytes (780237 before)
grep -o '/api/operations/' docs/.next/server/app/api/operations/accounting_closePeriod.html | wc -l
# Expected: 157, the same as before the change
pnpm --filter docs start &
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json http://localhost:3002
# Expected: 0 differences, except pages that changed on main after the capture
```

If the module is in the chunk of a page outside `/api`, STOP and report.

**Result (2026-12-01, branch `docs/tune-next`):**
- The build took 24.0 s. The output is 1.3 GB. The HTML of one operation page is 198,305 bytes, and its sidebar equals production.
- JavaScript on an API page fell from 497 KB to 226 KB (gzip). `api-surface-nav.tsx` imported 2 helpers from `tools-data.ts`, and that put the 3.2 MB catalog into the client. The helpers are now in `docs/lib/operation-label.ts`, and the trees in `docs/lib/nav-data.ts`.
- The parity run compared 2,686 URLs and found 6 differences. All 6 come from the local machine. One is the `/api-reference` slash that Vercel adds. Five are one operation whose name differs from another only by case: `people_getTimecardEntries` or `sales_createSalesRFQ`. Such a pair shares one file on macOS.
- `next build` still ends with exit code 1 locally, until Task 3.

**Out of scope:** the sidebar's look, its open state, the `Configurator`.

## Task 3: Keep one Next.js version and raise it

🛑 This task changes a production dependency. Get the user's yes first (question 3).

**Depends on:** none
**Files:**
- Modify: `pnpm-workspace.yaml` — replace `"next@15": 15.5.28` and `"next@16": 16.4.2` with `next: 16.4.6`
- Modify: `pnpm-lock.yaml` — by `pnpm install`

**Steps:**
1. Replace the 2 override lines.
2. Run a bare `pnpm install`. A filtered install removes other importers from the lockfile.
3. Read the lockfile diff. It must remove `next@15.5.28` and its `@next/*` packages.

Why it works: `next@15` rewrites the optional peer range of `inngest`, `botid` and `@vercel/analytics` to 15.5.28. The lockfile then installs that version. In the scratch copy, removing the `next@15` line, or using one `next` line, removed all 15.5.28 packages.

**Verify:**
```bash
grep -cE "^  'next@15|^  next@15" pnpm-lock.yaml
# Expected: 0
grep -E "^  next@" pnpm-lock.yaml | cut -c1-14 | sort -u
# Expected: only next@16.4.6
pnpm run build:docs; echo $?
# Expected: 2672 pages (171 with question 2), exit code 0
pnpm exec turbo run typecheck --filter=@carbon/jobs --filter=@carbon/documents
# Expected: 0 errors
```

**Result (2026-12-01):** the user said yes. The lockfile diff changes only Next.js packages. `next build` ends with exit code 0, and the npm advisory API lists nothing for 16.4.6. Next.js 16.4.6 prints a warning: React 18 support ends in Next.js 17.

**Out of scope:** removing `@react-email/ui`, which keeps Next.js 16 in the install (question 6).

## Task 4: Measure CI and Vercel, then decide

**Depends on:** Tasks 1, 2, 3
**Files:**
- Modify: `.ai/plans/2026-12-01-docs-astro-migration.md` — fill the table in this task

**Steps:**
1. With the user's approval, push the branch and run the Docs workflow by hand.
2. Ask the user for the Vercel build log of the next `main` deployment. The log has "Build Completed in" and "Deployment completed".
3. Write the 4 numbers into the table.
4. If the Vercel build plus deploy takes more than 4 minutes, ask question 2 (API pages on request).

| | Before | After |
|---|---|---|
| Docs workflow, whole run | 5 min 30 s | |
| `build:docs` step | 188 s | |
| Vercel build | not measured | |
| Vercel deploy step | not measured | |

**Change for question 2, if the user says yes:**
1. In `docs/app/api/operations/[operation]/page.tsx`, return `allToolParams().slice(0, 20)` from `generateStaticParams`.
2. In `docs/app/api/data/[module]/[resource]/page.tsx`, return `allResourceParams().slice(0, 20)`.
3. Leave `dynamicParams` at its default. Next.js renders each other page on its first request and caches it.

The 20 pages keep a build error visible. `getTool` and `getResource` already return 404 for an unknown name.

**Verify:**
```bash
gh workflow run docs.yml --ref docs/tune-next && gh run list --workflow=docs.yml -L 1
# Expected: conclusion success, build step below 188 s
```

**Out of scope:** putting docs back into pull request checks. That is question 5.

---

# Part B — Astro

Layout during the move: the new app is the workspace package `docs-site` in `docs/site`. The current app stays in `docs` and deploys until Task 20.

## Task 5: Put Next.js imports behind two local modules

**Depends on:** Task 4 and a yes to question 1
**Files:**
- Create: `docs/components/link.tsx` — `export { default } from "next/link";`
- Create: `docs/components/navigation.ts` — `export { usePathname, useRouter } from "next/navigation";`
- Modify: the 23 files in `docs/components` that import `next/link` or `next/navigation`
- Delete: `docs/components/chapter-nav.tsx`, `docs/components/editorial/site-header.tsx`, `docs/components/api/mdx-code-block.tsx`, `docs/lib/layout.shared.tsx`
- Modify: `docs/package.json` — remove `motion` and `non.geist`

**Steps:**
1. Create the 2 modules.
2. Replace `"next/link"` with `"@/components/link"` in `docs/components`.
3. Replace `"next/navigation"` with `"@/components/navigation"` in `docs/components`.
4. Delete the 4 unused files. Remove the 2 unused dependencies with a bare `pnpm install`.

**Verify:**
```bash
grep -rlE 'from "next/' docs/components
# Expected: docs/components/link.tsx and docs/components/navigation.ts only
pnpm exec turbo run typecheck --filter=docs && pnpm run build:docs
# Expected: 0 errors, the same page count as before
```

**Out of scope:** `docs/app`. Part B replaces those files.

## Task 6: Replace `ApiCtx` with a module store

**Depends on:** Task 5
**Files:**
- Create: `docs/components/api/config-store.ts`
- Create: `docs/components/api/config-store.test.ts`
- Modify: `docs/components/api/config-context.tsx` — `useApiConfig` reads the store, `ApiConfigProvider` goes
- Modify: `docs/app/api/layout.tsx`, `docs/components/changelog-subscribe.tsx` — remove the provider
- Modify: `docs/package.json` — add `vitest: catalog:` and `"test": "vitest run"`

**Steps:**
1. Move the state, the setters and the URL rules of `ApiConfigProvider` into a store object with `get`, `set` and `subscribe`.
2. Read the store with `useSyncExternalStore`. Its server snapshot is the empty config.
3. Hydrate the store from `localStorage` and the URL one time, in the browser.
4. Keep the 2 security rules. Withhold `apiKey` when the base came from `?host=` or is cleartext and not loopback. Never store a URL value.
5. Write one test per security rule, and one test that two subscribers see the same change.

**Verify:**
```bash
pnpm --filter docs test
# Expected: 3 tests pass
pnpm run build:docs
# Expected: success
```
Browser check with `/test`: save a host on `/api/operations/sales_getCustomers`. Expect the request sample, the schema sample and the MCP tab to show the new host at once.

**Out of scope:** the look of the `Configurator`.

## Task 7: Remove child inspection and `fumadocs-ui` from MDX components

**Depends on:** Task 5
**Files:**
- Modify: `docs/components/editorial/field-table.tsx` — native `<details>` per `Field`, no `Children`, no `cloneElement`
- Modify: `docs/components/editorial/status-flow.tsx` — each `Status` renders itself. A radio group with CSS `:has()` selects one.
- Modify: `docs/components/editorial/term.tsx` — native popover (`popover`, `popovertarget`), no Radix
- Modify: `docs/components/editorial/zoomable.tsx` — native `<dialog>`
- Create: `docs/components/editorial/steps.tsx`, `docs/components/editorial/code.tsx`, `docs/components/editorial/headings.tsx`
- Modify: `docs/components/mdx.tsx` — remove `defaultMdxComponents`, `Tabs`, `Tab` and the 6 components with 0 uses
- Copy from (precedent): `docs/components/editorial/accordion.tsx`, which uses native elements and no state

**Steps:**
1. Rewrite the 4 components with native elements. Keep the classes and the text.
2. `StatusFlow` reads `accent`, `branch` and `terminal` from its children today, and splits them into 2 rows. Build it as follows:
   - `StatusFlow` is a `<form>` with CSS grid. A form scopes its radio group, so each `Status` uses `name="status"`.
   - `Status` renders a label with a radio input, and a panel. `branch` and `terminal` set `grid-row: 2`. The panel takes the full width of row 3.
   - `label:has(:checked) + div` shows the panel. `accent` sets `checked`.
   - If no `Status` has `accent`, a `:not(:has(:checked))` rule shows the first panel.
3. Keep `Field` open when `FieldTable` has `defaultOpen`. No MDX file sets it on 2026-12-01, so a CSS default is enough. Grep again first.
4. Port `Step`, `Steps`, the code block and the heading anchor from `fumadocs-ui`. Keep the heading ids and the copy button.

If the connectors or the selected color need the list of siblings, STOP and report.

**Verify:**
```bash
grep -rnE "Children\.|cloneElement|fumadocs-ui" docs/components
# Expected: no output
pnpm run build:docs
# Expected: success
```
Browser check with `/test` on `/docs/reference/jobs`, `/docs/glossary` and `/docs/platform/self-hosting`: open one field, one term, one status and one screenshot. Use the keyboard for each.

**Out of scope:** new visual design.

## Task 8: Render one guide chapter per page

🛑 This task changes behavior. Chapter changes become page loads with a view transition. Get a yes to question 4.

**Depends on:** Task 5
**Files:**
- Modify: `docs/app/guides/[chapter]/page.tsx` — render one body
- Modify: `docs/components/editorial/{guide-context,guide-subnav,guide-mobile-nav,how-to-layout,sidebar-nav}.tsx` — links, not `goTo`
- Copy from (precedent): `docs/app/changelog/layout.tsx` for `@view-transition`

**Steps:**
1. Pass only the active chapter's body.
2. Turn chapter buttons into `<a href="/guides/<slug>">`.
3. Keep the scrollspy for the sections of the active chapter.
4. Remove `GuideProvider`, `flushSync` and `history.replaceState`.

**Verify:**
```bash
pnpm run build:docs && wc -c < docs/.next/server/app/guides/order.html
# Expected: below 200000 bytes (514572 before)
```
Browser check with `/test`: go from `/guides/order` to the next chapter, then press Back. Expect `/guides/order`.

**Out of scope:** the chapter text and the illustrations.

## Task 9: Scaffold `docs/site` and prove 6 risky facts

**Depends on:** Tasks 5 to 8
**Files:**
- Create: `docs/site/package.json` (name `docs-site`), `docs/site/astro.config.mjs`, `docs/site/tsconfig.json`, `docs/site/turbo.json`, `docs/site/.gitignore`
- Create: `docs/site/src/content.config.ts`, `docs/site/src/pages/docs/[...slug].astro`
- Modify: `pnpm-workspace.yaml` — add `docs/site` to `packages`, add the 2 overrides below
- Modify: `docs/tsconfig.json` — add `site` to `exclude`
- Modify: `packages/checks/src/license-headers.ts` (or `ci/checks/…` after PR 2408) — decide the rule for `.astro`
- Copy from (precedent): `docs/turbo.json` for the `//#generate:mcp` dependency

```yaml
# pnpm-workspace.yaml, overrides
  "docs-site>react": 19.3.1
  "docs-site>react-dom": 19.3.1
```

```js
// docs/site/astro.config.mjs
import vercel from "@astrojs/vercel";
import react from "@astrojs/react";
import fumadocs from "@fumadocs/astro";
import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { stripAgentContext } from "./src/lib/strip-agent-context";

export default defineConfig({
  site: "https://docs.carbon.ms",
  output: "static",
  trailingSlash: "never",
  build: { format: "file" },
  adapter: vercel(),
  integrations: [
    react(),
    // No `components`: the content renders as Astro MDX, and no MDX page hydrates.
    fumadocs({
      collections: {
        docs: { dir: "../content/docs" },
        guide: { dir: "../content/guides" },
        changelog: { dir: "../content/changelog" },
      },
      mdastPlugins: [stripAgentContext],
      rehypeCodeOptions: {
        themes: { light: "github-dark-default", dark: "github-dark-default" },
      },
    }),
  ],
  vite: {
    plugins: [
      tailwindcss(),
      lingui({ macroTransform: { macro: { descriptorFields: "message" } } }),
    ],
  },
});
```

**Steps:**
1. Pin these versions: `astro` 7.4.13, `@astrojs/react` 7.1.9, `@astrojs/vercel` 11.0.22, `@fumadocs/astro` 0.3.0, `fumadocs-core` 16.19.5, `@vercel/og` at the newest version older than 3 days. Use `catalog:` for `@tailwindcss/vite` and `tailwindcss`.
2. Run a bare `pnpm install`.
3. Prove each fact in the table. Write the result into the table.

| # | Fact to prove | How | If false |
|---|---|---|---|
| 1 | A collection `dir` outside the Astro root works (`../content/docs`). | Build `/docs/reference/jobs`. | Move the app files to `docs` in this task. `docs/content` never moves. |
| 2 | A Sätteri `mdastPlugins` plugin removes `AgentContext` from the page and from `structuredData`. | Search the built HTML and the index for a string from one `AgentContext` block. | STOP. Report. This text is for the agent only. |
| 3 | `astro check` runs with TypeScript 7.1 beta. | `pnpm --filter docs-site exec astro check` | STOP. Ask the user. |
| 4 | `getTermText(entry)` returns text in a production build. | Build `/docs/glossary`. Count the terms. | STOP. Report. |
| 5 | React 19 is in `docs-site` only. | `pnpm why react -r --depth 0` | STOP. Report. |
| 6 | `trailingSlash: "never"` gives 308 from `/docs/` to `/docs` on a Vercel preview. | `curl -I` on the preview. | Put the rule in `docs/site/vercel.json`. |

**Verify:**
```bash
pnpm --filter docs-site exec astro build
# Expected: "Complete!", 113 pages
pnpm exec turbo run typecheck --filter=docs --filter=@carbon/content
# Expected: 0 errors. The Next.js site still builds.
pnpm exec turbo run build --filter=erp --dry-run=json | grep -c '"docs-site#build"'
# Expected: 0. The ERP build does not depend on the new app.
```

**Out of scope:** styling.

## Task 10: Content collections, source, corpus and glossary

**Depends on:** Task 9
**Files:**
- Modify: `docs/site/src/content.config.ts` — 3 page collections with the schemas of `docs/source.config.ts`, and their meta collections
- Create: `docs/site/src/lib/source.ts` — `source`, `guideSource`, `changelogSource`, `getChangelogEntries`
- Create: `docs/site/src/lib/strip-agent-context.ts`, `docs/site/src/lib/strip-agent-context.test.ts`
- Create: `docs/site/src/lib/corpus.ts`
- Copy from (precedent): `docs/lib/source.ts`, `docs/lib/corpus.ts`, `docs/source.config.ts`

**Steps:**
1. Copy the 3 zod schemas without changes.
2. Keep the base URLs `/docs`, `/guides` and `/changelog`.
3. In `corpus.ts`, read the file at the `filePath` of each entry, and give its text to `parsePage`. `parsePage` reads the frontmatter. `getText("raw")` of `@fumadocs/astro` returns the text without frontmatter, so do not use it.
4. Write one test: the plugin removes an `AgentContext` block and keeps its siblings.

If `filePath` is empty in a build, STOP and report. Do not change `@carbon/content`.

**Verify:**
```bash
pnpm --filter docs-site test
# Expected: 1 file, all tests pass
pnpm --filter @carbon/content test
# Expected: all tests pass, no file of docs/content changed (git status --short docs/content is empty)
```

## Task 11: Reference pages and shared layout

**Depends on:** Task 10
**Files:**
- Create: `docs/site/src/layouts/Base.astro` from `docs/app/layout.tsx`
- Create: `docs/site/src/layouts/Reference.astro` from `docs/app/docs/layout.tsx`
- Create: `docs/site/src/lib/seo.ts` and `docs/site/src/components/Seo.astro` from `docs/lib/seo.ts`
- Create: `docs/site/src/components/mdx/*.astro` and `docs/site/src/components/mdx/index.ts` from `docs/components/mdx.tsx` and `docs/components/editorial/reference-components.tsx`
- Modify: `docs/site/src/pages/docs/[...slug].astro`
- Create: `docs/site/src/pages/index.astro`

**Steps:**
1. Copy the JSON-LD, the favicon links, the speculation rules, the Open Graph tags and the Twitter tags.
2. Copy `REFERENCE_GROUPS` and the page-tree helpers from `docs/app/docs/layout.tsx`.
3. Render `DocsNav`, `SearchCommand`, `MobileNav`, `TableOfContents` and `SystemStatus` as islands. Use `client:load` for search and mobile navigation. Use `client:idle` for the others.
4. Pass the current path as a prop. Do not read `window` during the render.
5. Store the sidebar scroll position in `sessionStorage`, because each navigation is a page load.
6. Map each MDX component in use to its `.astro` file.

**Verify:**
```bash
pnpm --filter docs-site exec astro build && pnpm --filter docs-site exec astro preview --port 3102 &
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json http://localhost:3102 | grep -E "^/docs"
# Expected: no line that starts with /docs/, except trailing-slash and redirect rows
```

**Out of scope:** dark mode. The site has none.

## Task 12: Guide pages

**Depends on:** Tasks 8, 11
**Files:**
- Create: `docs/site/src/pages/guides/[chapter].astro`, `docs/site/src/layouts/Guide.astro`, `docs/site/src/components/mdx/editorial.ts`
- Copy from (precedent): `docs/app/guides/[chapter]/page.tsx`, `docs/components/editorial/mdx.tsx`

**Steps:**
1. Order the chapters by `flowIndex`, then by `index`.
2. Take the title and the description from `SEO.guides`.
3. Render `illustrations.tsx` and the architecture diagrams as static React, with no `client:` directive.

**Verify:**
```bash
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json http://localhost:3102 | grep -E "^/guides"
# Expected: no output, except the /guides redirect row before Task 16
```

## Task 13: API pages

**Depends on:** Tasks 2, 6, 11
**Files:**
- Create: `docs/site/src/layouts/Api.astro`
- Create: `docs/site/src/pages/api/{index,authentication,mcp,sdks}.astro`
- Create: `docs/site/src/pages/api/operations/[operation].astro`
- Create: `docs/site/src/pages/api/data/{index,authentication}.astro`, `docs/site/src/pages/api/data/[module]/[resource].astro`
- Modify: `docs/scripts/generate-api-docs.mjs` — also write to `docs/site/src/lib`
- Copy from (precedent): the 8 pages in `docs/app/api`

**Steps:**
1. Highlight in the frontmatter with `docs/lib/highlight.ts`, without `server-only`.
2. Render `OperationPanel`, `CodeBlock`, `SchemaTable` and `CodePanel` as separate islands. They share the store of Task 6.
3. Render the sidebar as one `client:load` island that imports `nav-data.generated.ts`.
4. Pass no tree as a prop. A prop goes into each page.

**Verify:**
```bash
pnpm --filter docs-site exec astro build && du -sh docs/site/dist docs/site/.vercel 2>/dev/null
# Expected: 2,501 API pages. Write the size and the time into "Recommendation".
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json http://localhost:3102 | grep -E "^/api/(operations|data|mcp|sdks|authentication)"
# Expected: no output
```
Browser check with `/test`: save a host. Expect all samples on the page to change.

## Task 14: Changelog pages and RSS

**Depends on:** Task 11
**Files:**
- Create: `docs/site/src/pages/changelog/index.astro`, `docs/site/src/pages/changelog/[slug].astro`
- Create: `docs/site/src/pages/changelog/rss.xml.ts`
- Copy from (precedent): `docs/app/changelog/**`, `docs/lib/changelog.ts`, `docs/lib/changelog-feed-components.tsx`

**Steps:**
1. Compile each feed body with `evaluate` from `@mdx-js/mdx` and `react/jsx-runtime`. Add `remark-gfm`. Run `renderToStaticMarkup` with `FEED_COMPONENTS`. `FEED_COMPONENTS` is React, and `<Content />` is Astro, so the feed cannot use `<Content />`.
2. Keep the order of the tags. `content:encoded` stays last.
3. Keep `guid` equal to `https://docs.carbon.ms/changelog/<slug>`, with no trailing slash and no `.html`.
4. Keep the rule that an unknown component fails the build.

🛑 `guid` is the key of the `changelogDispatch` table. A changed `guid` sends every entry to the subscribers again.

**Verify:**
```bash
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json http://localhost:3102 | grep -A2 -E "^/changelog"
# Expected: no "items" row. A "bodies" row needs a review by hand.
pnpm --filter @carbon/jobs test -- changelog-dispatch
# Expected: all tests pass
```

## Task 15: Endpoints

**Depends on:** Task 10
**Files:**
- Create: `docs/site/src/pages/{llms.txt,llms-full.txt,robots.txt,sitemap.xml,manifest.webmanifest}.ts`
- Create: `docs/site/src/pages/api/{search,status}.ts`, `docs/site/src/pages/og.tsx` as an endpoint module
- Create: `docs/site/src/lib/search-index.ts`
- Modify: `docs/site/astro.config.mjs` — set `publicDir` to `../public`
- Copy from (precedent): the files with the same names in `docs/app`, and `docs/lib/search-index.ts`

**Steps:**
1. Set `prerender = false` in `search`, `status` and `og`.
2. Keep `MAX_RESULTS`, `TITLE_WEIGHT` and `stemInflection` in the search route.
3. Build `structuredData` with `await page.data.structuredData()`. It is a method here.
4. Send `cache-control: public, s-maxage=60` from `status`.
5. Use `ImageResponse` from `@vercel/og` in `og`. Keep the size, the fonts and the 1-year cache header.

**Verify:**
```bash
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json <Vercel preview origin> | grep -E "^/(api/search|api/status|og|llms|robots|sitemap|manifest|site)"
# Expected: no output. The search rows match in the first 8 URLs.
```

If the search function starts slower than 3 s on a cold request, STOP and report the number.

## Task 16: Redirects and 404

**Depends on:** Task 11
**Files:**
- Modify: `docs/site/astro.config.mjs` — `redirects` with 9 static rules at status 308, and `/guides` at 307
- Create: `docs/site/src/pages/api-reference/[...path].ts`, `docs/site/src/pages/mcp/tools/[tool].ts` — `prerender = false`, return 308
- Create: `docs/site/src/pages/404.astro` from `docs/app/not-found.tsx`

**Steps:**
1. Copy the 9 rules that have no parameter from `docs/next.config.mjs`.
2. Use routes for `/api-reference/:path*` and `/mcp/tools/:tool`. Astro redirects only between routes with the same parameters, and these pairs differ.

**Verify:**
```bash
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json <Vercel preview origin> | grep -E "status|location"
# Expected: no output. This includes /docs/ and /no-such-page.
```

## Task 17: Fonts and CSS

**Depends on:** Task 11
**Files:**
- Create: `docs/site/src/styles/{global,editorial,reference}.css` from `docs/app/*.css`
- Modify: `docs/site/astro.config.mjs` — `fonts` with Archivo (normal, italic) and JetBrains Mono

**Steps:**
1. Keep the variables `--font-archivo` and `--font-jetbrains-mono`.
2. Remove the 2 `fumadocs-ui` CSS imports, the `#nd-*` rules and the `.dark` block.
3. Set `@source` to `docs/site/src` and the shared component folders.
4. Load `reference.css` only in the layouts that load it today.

If the Astro fonts API is not stable in 7.4.13, use `@fontsource-variable/archivo` and `@fontsource-variable/jetbrains-mono`. Ask first, because these are new dependencies.

**Verify:** screenshots at 1440 px and 390 px of `/docs/reference/jobs`, `/guides/order`, `/api/operations/sales_getCustomers` and `/changelog`, old and new side by side.
```bash
ls .ai/runs/docs-astro/*.png | wc -l
# Expected: 16
```

## Task 18: Full parity run and browser verification

**Depends on:** Tasks 10 to 17
**Files:**
- Create: `.ai/runs/docs-astro/report.md`

**Steps:**
1. Capture a new baseline from production on the same commit as the preview.
2. Compare the full set on the Vercel preview.
3. Run `/test` on search, the configurator, mobile navigation, the glossary popover, screenshots, the feed popover and Back.
4. Crawl the preview for internal links that return 404.

**Verify:**
```bash
node docs/scripts/check-parity.mjs capture https://docs.carbon.ms docs/.parity/baseline.json
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json <Vercel preview origin>
# Expected: "<n> URLs, 0 differences". The report explains each difference that stays.
```

## Task 19: CI, Turborepo and repo checks

**Depends on:** Task 18
**Files:**
- Modify: `.github/workflows/docs.yml` — cache `docs/site/node_modules`, build `docs-site`, run the parity script against `astro preview`
- Modify: `.github/workflows/check.yml` line 117 — add `--filter='!docs-site'`
- Modify: `.github/workflows/{check,database-tests,dependency-cache,service-schemas}.yml` — add `docs/site/node_modules` next to `docs/node_modules`
- Modify: `turbo.json` — add `.astro/**` to the `typecheck` outputs
- Modify: `package.json` — `build:docs` runs `--filter=docs --filter=docs-site` until Task 21

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: all tests pass
pnpm exec turbo run build --filter=docs --filter=docs-site
# Expected: both builds succeed
```

## Task 20: Switch the domain

🛑 Only the user can do this task. It changes production.

**Depends on:** Task 19
**Steps:**
1. Create a second Vercel project with the root directory `docs/site`. It builds `main` only, like `docs/vercel.json`.
2. Wait until no changelog entry is in flight.
3. Pause the `carbon/changelog-dispatch` function in Inngest.
4. Move the domain `docs.carbon.ms` from the old project to the new project.
5. Run the parity script against `https://docs.carbon.ms`.
6. Check that the `guid` list of the feed equals the baseline.
7. Resume the function.

**Verify:**
```bash
node docs/scripts/check-parity.mjs compare docs/.parity/baseline.json https://docs.carbon.ms
# Expected: 0 differences
```

**Rollback:** move the domain back to the old Vercel project. That project keeps building `main` until Task 21. No data changes, so the rollback needs no migration.

## Task 21: Remove the Next.js app

**Depends on:** Task 20, and 14 days without a rollback
**Files:**
- Delete: `docs/app`, `docs/components`, `docs/lib`, `docs/next.config.mjs`, `docs/postcss.config.mjs`, `docs/source.config.ts`, `packages/config/tsconfig/nextjs.json`
- Move: `docs/site/*` to `docs/` with `git mv`. Rename the package to `docs`.
- Modify: `pnpm-workspace.yaml`, `turbo.json`, the workflows of Task 19, `.dockerignore`
- Modify: `AGENTS.md`, `packages/config/AGENTS.md`, `README.md`, `docs/content/AGENTS.md`, `.claude/skills/carbon-docs/**`, `.claude/skills/changelog-entry/SKILL.md`, `.claude/rules/{agent-knowledge-base,changelog-authoring,keep-sources-in-sync}.md`
- Modify: `packages/jobs/src/inngest/functions/tasks/changelog-dispatch.feed.ts` — the path in its comment

**Steps:**
1. Move the shared components that `docs/site` still imports before you delete `docs/components`.
2. Keep `docs/content` where it is. The ERP glob and the Dockerfile read it.
3. Run the parity script again.

**Verify:**
```bash
grep -rnE "from \"next|fumadocs-mdx|fumadocs-ui" docs --include='*.ts' --include='*.tsx' --include='*.mjs' --exclude-dir=node_modules
# Expected: no output
pnpm --filter @carbon/content test && pnpm exec turbo run build --filter=docs
# Expected: success
```

**Rollback:** revert the commit. After this task the old Vercel project no longer builds, so its last deployment stays as the only instant rollback.

---

## Risks

| Risk | Where | Size | Answer |
|---|---|---|---|
| The newsletter sends every entry again | Tasks 14, 20 | High | Parity on `items`, function paused during the switch |
| `AgentContext` text becomes public | Task 9, fact 2 | High | Sätteri has its own plugin API. STOP if the test fails. |
| `@fumadocs/astro` breaks again before 1.0 | Part B | High | Pin it. Use it for content only, not for layouts. Plain Astro collections plus `fumadocs-core` is the fallback. |
| React 19 leaks into other packages | Task 9, fact 5 | Medium | Scoped override and a check. The repo already has type skew. |
| An unpatched second Vite | Task 9 | Medium | The repo's patch is for 8.3.3. Read `patches/` and decide if the docs need it. |
| Blank glossary in production | Task 9, fact 4 | Medium | `descriptorFields: "message"` |
| Search on a cold function | Task 15 | Medium | Measure. The fallback is the static index of Fumadocs. |
| Lost state between pages | Tasks 8, 11 | Low | Sidebar scroll in `sessionStorage`, host values in `localStorage` |
| A wrong API page is found late | A2 | Low | 20 pages stay in the build |

## Open questions

| # | Question | Recommended answer |
|---|---|---|
| 1 | Do we do Part B at all? | Not now. Do Part A, then decide on JavaScript weight and framework preference, not on CI time. |
| 2 | Do API pages render on their first request? | Only if Task 4 shows more than 4 minutes on Vercel. |
| 3 | May we use one `next` override and raise it to 16.4.6? | Yes. It removes 278 MiB and answers the advisories. |
| 4 | May a guide chapter change become a page load? | Yes, in Part B. It also fixes Back, which skips chapters today. |
| 5 | Do docs go back into pull request checks after Part A? | Yes for `typecheck`. Decide on `build` after Task 4. |
| 6 | Do we drop `@react-email/ui` (email preview) from `packages/documents`? | No decision needed for Part A. It is the only way to remove Next.js 16 from the install after Part B. |
| 7 | Is a second React major in the workspace acceptable? | Only if question 1 is yes. The other way is React 19 for the whole repo, which is a separate project. |
| 8 | Who creates the second Vercel project and moves the domain? | The user. This plan changes no Vercel setting. |
| 9 | Do Part B pages use `@fumadocs/astro` or plain Astro collections? | `@fumadocs/astro` for content, our own layouts. |

## Follow-ups outside this plan

- `apps/academy` calls `getTermText` and `getDefinitionText` in a production Vite build. The shared Lingui plugin uses the default `descriptorFields`, which removes the message. Its glossary may be blank. We did not build it.
- `.claude/skills/carbon-docs` names `docs/lib/glossary.ts`, which no longer exists.
- `docs/next.config.mjs` has comments about React 19 and about 2,180 pages. Both are out of date.
