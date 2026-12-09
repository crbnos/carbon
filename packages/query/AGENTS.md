# @carbon/query

## Rules no test proves yet

- A channel reconnects when the tab returns after 5 minutes hidden, and every reconnect reloads the page's data (`useRealtimeChannel`).
- A realtime reload waits for a save in flight (`useRealtimeRevalidator`).
- `useAction` runs `onSettled` when the action redirects and returns no data; `onSuccess` and `onError` need data.
- The current company's stored lists are removed when the change log refuses the caller.

## Domain terms

- Loader entry — a cached loader result, keyed by company, pathname and search. Never a hand-written key. Any request that is not a GET marks every loader entry stale; a route names no list its action changes.
- Broadcast — a message on a private topic that names the table, the operation and the ids. It carries no row. The rows are read again through PostgREST, so RLS still decides what the user sees.
- Live list — a whole list (items, customers, suppliers, people) held in the cache and on the device, keyed by company and user: it is that user's RLS view.
- Cursor — the transaction id `table_changes_since` hands back. Not a row count, a sequence value or a timestamp: a sequence value is taken before commit, so "the highest I saw" skips a row that commits late.

## Never

- Name a module here `*.client.ts` or `*.server.ts` when a route calls it at module load. React Router empties a `.client` module on the server, and `root.tsx` calls `createInvalidationMiddleware` there.
- Read row data from a realtime payload.
- Export a `clientAction` to invalidate, or write a query key by hand.
- Show an action's error with `toast.error`. Call `toastServiceError`.

Ask before changing the cache key, what the middleware invalidates, or adding a topic shape.

## How it connects

- erp, mes — the root sets `createInvalidationMiddleware` as client middleware; the shell calls `setClientCompanyId` during render (the company cookie is httpOnly) and mounts `RouteRealtime` and `LiveLists`.
- Imports no app code and no server package.
