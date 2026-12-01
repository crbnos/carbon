---
paths:
  - "packages/query/**"
  - "packages/database/src/realtime-tables.ts"
  - "packages/database/src/event-system/attachments.ts"
  - "packages/database/src/event-system/functions/broadcast_*.sql"
  - "packages/database/src/event-system/functions/log_*.sql"
  - "apps/*/app/components/RealtimeDataProvider.tsx"
  - "apps/*/app/stores/**"
  - "apps/erp/app/components/Table/useInfiniteRows.ts"
---

# Realtime: broadcast topics, route declarations, live lists

How a change in the database reaches an open page, and how a page catches up on
what it missed. Client code is in `@carbon/query` (`packages/query`). Nothing
uses `postgres_changes`: its publication is empty.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# Filters, live lists, the stored copies
cd packages/query && pnpm exec vitest list
# The realtime table list and its ancestor columns
cd packages/database && pnpm exec vitest list src/realtime-tables
# Infinite-scroll refresh
cd apps/erp && pnpm exec vitest list app/components/Table/infiniteRowsStore
```

- What the triggers send, who may join a topic, and what `table_changes_since`
  answers: `e2e/database/sql/realtime-broadcast.test.sql`.
- Verify a live page by changing the row while the page is open, not by reading
  the subscription code.

Write a title as the rule ("matches every change when the change does not name
that column"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A burst of messages is one reload, 300 ms after the last; a reload waits while
  a fetcher submits or a navigation runs (`RouteRealtime`).
- Every listener shares one channel per topic, owned by `RouteRealtime`; nothing
  is delivered unless it is mounted.
- A writer with triggers off (`wipeAndLoad`: restore, template revert) sends a
  null-`ids` message on every realtime topic of the company.
- When `table_changes_since` refuses the caller, the company's lists are emptied
  in memory and on the device (`LiveLists`).
- One update of a live list runs at a time (`inTurn`), and a patch is computed
  from the current rows (`commit`).
- The broadcast functions return at once when `realtime.send` does not exist.

## Where to start reading

- The message: `packages/database/src/event-system/functions/broadcast_table_changes.sql`.
  `broadcast_reference_changes` and `broadcast_user_changes` sit beside it.
- Which tables broadcast: their entry in `packages/database/src/event-system/attachments.ts`.
  `REALTIME_TABLES` and `RealtimeTable` are derived from it, so a table with no
  handler does not compile.
- A route following its tables: `RouteRealtime` (`packages/query/src/useRealtime.tsx`).
- Live lists: `LiveLists` and `useLiveList` (`packages/query/src/useLiveList.tsx`).
- The change log reader: `table_changes_since`.

### Making a page live

- Name the tables the loader reads in the route's `handle.realtime`. Update the
  list when the loader reads a new table; nothing checks it is complete.
- Scope a detail page to its record: `{ table, column, param }`
  (`RouteRealtimeTable`), or `{ table, filter }` built from the loader data. A
  plain name follows every change in the company: right for a list page.
- A table missing from `attachments.ts`: add `broadcast_table_changes` to its
  entry, `pnpm db:migrate`, then `authz migration <name>`.
- A component that is not a route: `useRealtime(table, filter?)`. One that keeps
  rows in its own state: `useChangedRows`. Raw topic access: `useTableChanges`,
  `useTopic`.
- An infinite-scroll list needs only its table name. A revalidation re-reads the
  loaded pages, up to 20 (`MAX_REFRESH_PAGES`), in place.

## Domain terms

- **Message** — `{ table, op, ids, parents }`, one per company per statement.
  `ids` and `parents` are null past 100 rows. Only ids leave the database; the
  client re-reads through PostgREST, so RLS still decides what a user sees.
- **Topic** — `company:<companyId>:<table>`, `company:<companyId>:reference`, or
  `user:<userId>:<table>`. Private: an employee may join a company topic, a user
  their own user topic. The policy is checked once, at join.
- **Parents** — each foreign key `<name>Id` column of the changed rows, old and
  new values, so a row moved to another parent reaches both pages. A column with
  more than 20 values is left out. A missing answer means "may concern me".
- **Ancestor hop** — a parent added through another table (a production event
  carries `jobId`). The hops are the `ancestors` constant in
  `broadcast_table_changes.sql`; `REALTIME_ANCESTOR_COLUMNS` types them.
- **Live list** — a picker's whole list (`useItems`, `useCustomers`, …) kept in
  the query cache and on the device, patched by broadcasts, caught up by the
  change log.
- **Change log** — `tableChange`, an UNLOGGED table written by
  `log_table_changes`, read only through `table_changes_since`. Its cursor is a
  transaction id, not a row id or a time: a sequence value is taken before
  commit and would skip a late commit.
- **Reset** — the log's answer when the cursor is missing, too old, or from
  before a crash emptied the log. The client then fetches the whole list.
- **Stored list** — company data on a device. It is removed for another company
  or user, at login, and after 24 hours unwritten (`STORED_LIST_MAX_AGE_MS`).

## Never

- Subscribe with `postgres_changes` (the `no-postgres-changes` check fails it),
  or call `carbon.channel(...)` or `useRealtimeChannel` for a broadcast topic.
- Import `useRevalidator` from anywhere but `@carbon/query`
  (`no-raw-revalidator`).
- Read `payload.new` or `payload.old`; they do not exist. Re-read by id.
- Filter on a column that only ends in `Id` but is not a foreign key
  (`readableId`). It is never sent, so the filter matches every change.
- Add `useRealtime(table, "id=in.(…)")` with the loaded ids to a list table.
- Key a client cache or a cursor without the company.
- Make `table_changes_since` VOLATILE, or give `tableChange` a foreign key to
  `company`.

## How it connects

- **event system** — broadcasts and the change log are statement handlers
  attached like any event trigger; see `event-system.md`.
- **client cache** — a reload invalidates the cached loader entries; see
  `clientAction-patterns.md`.
- **lists** — the reset key and paging: `table-infinite-scroll.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/query
```

## Design records

- `.ai/specs/2026-10-04-client-query-cache-and-realtime-broadcast.md`
- Package guide: `packages/query/AGENTS.md`
