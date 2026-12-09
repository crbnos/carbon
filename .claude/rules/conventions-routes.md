---
paths:
  - "apps/*/app/routes/**"
---

# Route conventions

## Do

- Begin an authenticated ERP loader with `await authorize(request, { ... })`.
- Make a slow layout loader faster (one query, the direct connection, work shared through middleware context).
- Return shell data that does not gate rendering as a promise, read with `useResolved` (`~/hooks/useResolved`). When the component stays mounted across records, pass the record id as its third argument.
- Await data that adds or removes something on first paint (a nav item, a card). Await only the part that decides whether the thing exists, and stream what fills it in.
- Give every page a document title: `recordMeta(...)` on a record route, `newRecordMeta("Sales Order")` on a new-record route, `moduleMeta("Sales")` on a module layout (`~/utils/meta`).
- Throw a legacy action's success redirect (`throw redirect(...)`).

## Never

- Never export `shouldRevalidate` from a layout to skip its loader. Only the root and the app shell skip.
- Never export a `clientAction`.

## Copy from

- Module layout with `moduleMeta` and a `RecordOutlet`: `apps/erp/app/routes/x+/accounting+/_layout.tsx`.
- Action: `apps/erp/app/routes/x+/job+/$jobId.details.tsx`.
