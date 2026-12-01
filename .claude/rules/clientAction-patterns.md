---
paths:
  - "packages/query/**"
  - "apps/erp/app/routes/api+/**"
  - "apps/erp/app/modules/**/ui/**"
  - "apps/mes/app/components/**"
---

# Client cache: `cachedClientLoader`, `useLoaderQuery` and invalidation

Applies when a route or component in the ERP or MES reads data in the browser,
caches it, or must see it again after a save. All of it lives in `@carbon/query`
(`packages/query`). There is no app-level cache file, and no route exports a
`clientAction`.

## Do

- Cache an `api+` reference list with one line:
  `export const clientLoader = cachedClientLoader<typeof loader>()`. Pass
  `{ staleTime }` only when the default does not fit.
- Import it from `@carbon/query/cache` in a route module, not from
  `@carbon/query`: the subpath has no React or UI import, and a route module
  also runs on the server.
- Let the URL be the key (`[LOADER, companyId, pathname, search]`). Write no
  query key and no key factory.
- Render with an `api+` URL's data through `useLoaderQuery<T>(url | null)`.
  `null` waits. One request per URL, however many components read it.
- Use `{ invalidate: false, refetchInterval }` only for data no save or realtime
  change touches (it is keyed under `SELF_REFRESHED`).
- Read the same data from an event handler or an effect with `cachedApiQuery<T>(url)`.
- Send a mutation with `useAction<T>({ onSuccess, onError, onSettled })` and
  `.submit()` or `<action.Form>`. `onSuccess`/`onError` run only when the action
  returned data; an action that redirects returns none, so use `onSettled`.
- Keep `useFetcher` for a load that happens on an event (a search box, a
  drill-down click) or that calls a third party.
- Add a POST path that changes no data to `skipPaths` of
  `createInvalidationMiddleware` in `root.tsx`.
- Call `setClientCompanyId(company.id)` during render in each shell layout: the
  `companyId` cookie is httpOnly, and `getCompanyId()` returns what it set.

### A component that loads its own data

- Put the read in an `api+` route and read it with `useLoaderQuery`.
- The loader parses its query with `safeParse` (400 on failure), calls
  `authorize(request, { "<module>.<page>": "View" })` with the page the read
  serves, reads as the caller (RLS applies), and logs and throws a 500 when the
  read fails.
- The component passes `null` while it must not read (with `keepPreviousData: true`
  when it stays mounted while it slides out) and renders `query.error`.
- A router action marks the read stale, so it needs no trigger. After a plain
  `fetch`, call `refetch()`. Pass a refresh key to a child's read only for such
  a change.
- Keep a local edit as an overlay against the answer it edited, never a
  `useState` copy of the data. Put any effect left in one named hook.
- Convert an older effect read when you touch it; it is not precedent.

## Never

- Cache a page loader with `cachedClientLoader`. A route with a `clientLoader`
  leaves the combined single-fetch request, so one request becomes many. Only
  `api+` routes are cached.
- Add a `clientAction` to invalidate. The middleware marks every `LOADER` entry
  stale after any non-GET request, fetcher submissions included.
- Write `useFetcher()` + `fetcher.load(url)` in a mount effect for an `api+` list:
  one request per component, no cached value, no refetch after a save.
- Read with the browser's Supabase client in `useEffect`
  (`(async () => { await carbon.from(…) })()` or `.then(…)`): no error state, and
  it needs counters and skip flags to stay current.
- Name a module `*.client.ts` if a route calls into it while the module is
  evaluated. React Router empties `.client` modules on the server, and typecheck
  and unit tests pass with that bug in place.

## Enforced by a check

- `no-raw-revalidator` — `useRevalidator` comes from `@carbon/query`.
- `no-state-copy-of-loader-data` — no state seeded from loader or route data.

## Copy from

- A cached reference list: `apps/erp/app/routes/api+/accounting.currencies.ts` (`clientLoader`).
- A component's own read: `apps/erp/app/routes/api+/production.planned-orders.ts`
  (`loader`) and `DrawerPlannedOrders`
  (`apps/erp/app/modules/production/ui/Planning/DrawerPlannedOrders.tsx`).
- The cache, its keys and garbage collection: `packages/query/src/cache.ts`.
- The invalidation wiring: `apps/erp/app/root.tsx` (`clientMiddleware`).

## Terms

- **`window.clientCache`** — the one `QueryClient` per page, created in each
  app's `root.tsx`, so a `clientLoader`, the middleware and realtime reach the
  same client as `useQuery`. `getClientCache()` returns it (undefined on the server).
- **Blunt invalidation** — saving a part also marks customer types stale. That
  costs one extra fetch the next time the list is used; it is on purpose.

## See also

- `.claude/rules/realtime-system.md` — realtime marks the same entries stale.
- `packages/query/AGENTS.md`
