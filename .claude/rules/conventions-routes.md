---
paths:
  - "apps/*/app/routes/**"
---

# Route conventions

Applies to route files: loaders, actions, layouts and their exports. The rest is in `coding-conventions.md`; forms in `conventions-forms.md`; a loader or action that reads or writes through a service function in `module-files.md`.

## Do

- Name route files the flat-routes way: `_index.tsx`, `_layout.tsx`, `_public+/`, `x+/`, `api+/`, `file+/`, `$param`, `[.]pdf`.
- Import `LoaderFunctionArgs`, `ActionFunctionArgs`, `data` and `useNavigate` from `react-router`.
- Begin an authenticated ERP loader with `await authorize(request, { ... })`.
- In an action, check the request with `validator(schema).request(args, …)`, make one service-function call through `authorize(args.request)`, and return its result or `respond(args.request, result).redirect(...)`.
- Return plain objects or `data(value, init)` from loaders and actions.
- Make a slow layout loader faster (one query, the direct connection, work shared through middleware context).
- Return shell data that does not gate rendering as a promise, read with `useResolved` (`~/hooks/useResolved`). When the component stays mounted across records, pass the record id as its third argument.
- Await data that adds or removes something on first paint (a nav item, a card). Await only the part that decides whether the thing exists, and stream what fills it in.
- Give every page a document title: `recordMeta(...)` on a record route, `newRecordMeta("Sales Order")` on a new-record route, `moduleMeta("Sales")` on a module layout (`~/utils/meta`).
- Throw a legacy action's success redirect (`throw redirect(...)`).
- Give a cached `api+` loader `clientLoader = cachedClientLoader<typeof loader>()` and read it with `useLoaderQuery(url)`. Write no query keys by hand (`clientAction-patterns.md`).
- Declare a route's realtime tables in `handle.realtime`. Read the live lists with `useItems`, `useCustomers`, `useSuppliers`, `usePeople` (`realtime-system.md`).

## Never

- Never answer with `json(...)`.
- Never export `shouldRevalidate` from a layout to skip its loader. Only the root and the app shell skip.

## Enforced by a check

- `no-bare-outlet`: a route under `/x` renders `RecordOutlet`, not `Outlet`.
- `no-restricted-exports` (oxlint): no route exports a `clientAction`.
- `carbon/index-redirect-before-loaders`: an index route that only redirects exports `middleware = [redirectBeforeLoaders(loader)]`.

## Copy from

- Module layout with `moduleMeta` and a `RecordOutlet`: `apps/erp/app/routes/x+/accounting+/_layout.tsx`.
- Action: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.
