# @carbon/serve

The HTTP server a self-hosted ERP or MES runs on: Fastify in front, React
Router behind. It serves the built assets and puts the app's own URL where
React Router accepts it.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/serve && pnpm exec vitest list
```

No test in `e2e/database/` covers this package. The browser suite starts the
built apps on it (`e2e/ui/serve.ts`); that suite is run by hand, not in CI.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- On shutdown, requests in flight finish, bounded at twenty seconds
  (`SHUTDOWN_MS`).
- Every Brotli copy, and every uncompressed file up to 1 MB that has none, is
  read once at start and held in memory (`loadAssets`, `HELD_IN_MEMORY`).
- A request whose content type is not a media type is refused by Fastify
  before React Router sees it.

## Where to start reading

- Start to listen: `serve`. The routes: `createApp`. Both in `src/index.ts`.
- The allowed origin: `allowedActionOrigins`.
- What is held in memory and its headers: `src/assets.ts`.
- A Node request as a fetch request: `toFetchRequest` in `src/request.ts`.

## Domain terms

- **Site URL** — the deployment's configured address (`ERP_URL`, `MES_URL`),
  passed as `siteUrl`. Behind a proxy that ends TLS the app is called over
  http while the browser says https; without this origin React Router refuses
  every form submit.
- **Precompressed asset** — the build writes a `.br` beside each asset and
  keeps the original (`precompressedAssets` in `packages/dev/vite.js`). The
  `.br` goes to a caller that accepts Brotli, the original to one that does
  not.
- **Catch-all** — React Router is a route, not the not-found handler, because
  compression attaches to routes only. `/assets/*` and `/_vercel/*` are routes
  of their own: a file or a plain 404, never a rendered page.
- **Unread body** — the content-type parsers are removed, so the request
  stream reaches React Router whole and Fastify's body limit does not apply.
- **URL joined as text** — a path of `//other.host/x` resolved against a base
  would name another host. That is why `src/request.ts` is ours.
- **Keep-alive above the proxy's** — `KEEP_ALIVE_MS` must stay above any
  load balancer's idle timeout.
- **Run as it is** — the image has no TypeScript toolchain; `node` strips the
  types. So: erasable syntax only, `import type` for types, file extensions on
  relative imports. Node refuses to strip types inside `node_modules`.

## Never

- Compress a client asset per request. The build step does it once.
- Trust `X-Forwarded-*` to decide the origin. The configured URL is the answer.
- Send the caller an error's message. Log it; answer with the status.
- Read a file while handling a request, except through `reply.sendFile`.
- Check a path inside a React Router route to keep a request away from it.
  Add a route here, in front of the catch-all.

## How it connects

- **apps** — `apps/erp/server/node.ts` and `apps/mes/server/node.ts` call
  `serve`. The `Dockerfile` copies `packages/` into the image as it is.
- **Vercel** does not use this package. Only the `node.ts` files import it;
  the build's server entry, `apps/erp/server/app.ts`, does not.
- **packages/dev** — its Vite plugin writes the files this package sends.
- It imports no workspace package, and must not: it runs without a build.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/serve
```

## Design records

None. The reasons are the comments at the top of `src/index.ts` and
`src/assets.ts`.
