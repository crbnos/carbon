# @carbon/query

The client data layer of the ERP and the MES: the TanStack Query cache in
front of route loaders, and the realtime system that keeps the cache and the
pages current.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the package. List them before you change
anything:

```bash
cd packages/query && pnpm exec vitest list
```

- The tests cover the pure parts: the cache, the invalidation middleware, the
  live list plan and the realtime filter. The hooks have no test.
- No folder of `e2e/database/` tests this package.
- `no-raw-revalidator` (`ci/checks/`) fails an import of React Router's own
  `useRevalidator` in app code; `no-postgres-changes` fails a subscription
  to `postgres_changes`.

Write a title as the rule ("drops a company the user was removed from"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A channel reconnects when the tab returns after 5 minutes hidden, and every
  reconnect reloads the page's data (`useRealtimeChannel`).
- A realtime reload waits for a save in flight (`useRealtimeRevalidator`).
- `useAction` runs `onSettled` when the action redirects and returns no data;
  `onSuccess` and `onError` need data.
- A live list is read from IndexedDB first, and its stored copy is written
  only when the change log is read (`useLiveList`).
- The current company's stored lists are removed when the change log refuses
  the caller.

## Where to start reading

- Caching a loader: `cachedClientLoader` in `src/cache.ts`.
- Reading an `api+` URL in a component: `useLoaderQuery`; from an event
  handler: `cachedApiQuery`.
- What a mutation invalidates: `createInvalidationMiddleware`.
- A route's tables: `RouteRealtime` in `src/useRealtime.tsx`.
- Whole lists kept current: `planSync` in `src/liveList.ts`, then
  `useLiveList`.
- A mutation with callbacks and the error toast: `useAction`,
  `toastServiceError`.

## Domain terms

- **Loader entry** — a cached loader result, keyed by company, pathname and
  search. Never a hand-written key. Any request that is not a GET marks every
  loader entry stale; a route names no list its action changes.
- **Self-refreshed read** — `useLoaderQuery(url, { invalidate: false })`: data
  no save or realtime change touches, refetched on its own interval only.
- **`handle.realtime`** — a route's declaration of the tables it shows.
  `RouteRealtime`, mounted once in each app shell, subscribes and reloads the
  page. A component that is not a route uses the app's `useRealtime`.
- **Realtime table** — a table with a broadcast handler in
  `packages/database/src/event-system/attachments.ts`. `RealtimeTable` is
  derived from it, so an unknown table does not compile.
- **Broadcast** — a message on a private topic that names the table, the
  operation and the ids. It carries no row. The rows are read again through
  PostgREST, so RLS still decides what the user sees.
- **Topic** — `company:<companyId>:<table>`, `company:<companyId>:reference`
  or `user:<userId>:<table>`. Each shape has a `realtime.messages` policy.
- **Live list** — a whole list (items, customers, suppliers, people) held in
  the cache and on the device, keyed by company and user: it is that user's
  RLS view.
- **Cursor** — the transaction id `table_changes_since` hands back. Not a row
  count, a sequence value or a timestamp: a sequence value is taken before
  commit, so "the highest I saw" skips a row that commits late.
- **`@carbon/query/cache`** — the half with no React or UI import, for a
  route module. The package root pulls in `@carbon/react`.

## Never

- Name a module here `*.client.ts` or `*.server.ts` when a route calls it at
  module load. React Router empties a `.client` module on the server, and
  `root.tsx` calls `createInvalidationMiddleware` there.
- Subscribe with `postgres_changes`. The `supabase_realtime` publication is
  empty: it delivers nothing and reports no error.
- Read row data from a realtime payload.
- Export a `clientAction` to invalidate, or write a query key by hand.
- Show an action's error with `toast.error`. Call `toastServiceError`.

Ask before changing the cache key, what the middleware invalidates, or adding
a topic shape.

## How it connects

- **erp, mes** — the root sets `createInvalidationMiddleware` as client
  middleware; the shell calls `setClientCompanyId` during render (the company
  cookie is httpOnly) and mounts `RouteRealtime` and `LiveLists`.
- **@carbon/database** — owns the broadcast and change-log functions and the
  list of realtime tables.
- **@carbon/react** — defines `useRevalidator`, re-exported here.
- **@carbon/account** — its panes read with `useLoaderQuery`.
- Imports no app code and no server package.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/query
```

## Design records

- The design and its decisions:
  `.ai/specs/2026-10-04-client-query-cache-and-realtime-broadcast.md`
- `.claude/rules/clientAction-patterns.md`, `.claude/rules/realtime-system.md`
- The `realtime.messages` policies: `.claude/rules/authz-manifest.md`
