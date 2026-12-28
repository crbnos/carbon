---
description: Cursor paging and infinite scroll for ERP list tables — the loader recipe, toPage, fetchListPage, the list registry, sort rules and the 1,000-row thresholds.
paths:
  - "apps/erp/app/components/Table/**"
  - "apps/erp/app/utils/query.ts"
  - "apps/erp/app/utils/cursor.ts"
  - "apps/erp/app/utils/list-registry/**"
  - "apps/erp/app/routes/x+/**"
  - "apps/erp/app/routes/api+/table.*"
  - "apps/erp/app/modules/**/ui/**/*Table.tsx"
---

# Cursor paging and infinite scroll

Applies when you write or change an ERP list: its loader, its service query, its registry entry, its table, or a bulk action on it. Every paged list loads `PAGE_SIZE` rows and the next page as the user scrolls. There is no pager and no `?offset=` or `?limit=` in a list URL.

## Do

- Write a registered list's loader as one `loadListPage(request, list, { dataKey, firstPage, onError })` call (`apps/erp/app/utils/list-registry/load.server.ts`).
- When the loader does more (an early return, a flash without a redirect), call `fetchListPage` yourself, return `infinite: listInfinite(list, dataKey, nextCursor)` with page 1, and `listErrorPage(dataKey)` for a failed later page.
- Pass `infinite` from the loader data to `<Table infinite>` as is. Build it by hand (without `listKey`) only for rows that do not come from a registered list.
- Pass the loader's `data` array to `<Table infinite>`, or a memoized one. A copy built in the render body (`data.map(…)`) looks like a revalidation and re-reads every loaded page on every render.
- Give each list one `X_PAGING: Paging` constant. The service passes it to `setGenericQueryFilters`, the registry entry spreads it, and a loader with no entry passes it to `toPage(rows, { limit, sorts }, X_PAGING)`.
- Count with `listCount(args)` in the service's `.select`.
- Select every sortable column, the default sorts' columns and the id column: `toPage` reads the cursor values from the row.
- Name `idColumn` in `X_PAGING` when `id` is not unique (contractors: `supplierContactId`; custom field tables: `table`; the price list: `itemId`).
- Set `enableSorting: false` on a column the list's view does not have (a value computed per page, an embedded record, a joined name).
- Get values from another table through the registry entry's `rows`, which every page and the background export run. Give a column whose `meta.exportValue` computes from the row the same function in `exportValues`.
- Use `mapRows` only for what the screen alone needs (a download token per row).
- Read everything in a registry `query` from `params`, the company and `userId` (who reads the list, for a view of their own rows): the loader and the background jobs run the same query. A list that needs route params or the user's location gets no registry entry and no `listKey`.
- Put URL params that do not define the list (a drawer param, a tab) in `ignoreParams`, so a change of one keeps the loaded pages.
- A list that cannot page passes `{ limit: SINGLE_LOAD_LIMIT, offset: 0 }`, no `infinite`, and `isTruncated` when it gets exactly that many rows.
- A parent that needs every loaded row calls `useInfiniteRows` itself and passes `<Table infiniteRows={…}>`. A list that is not a `<Table>` also calls `useInfiniteScroll` itself.
- Add a bulk action as one `defineBulkAction` entry in `BULK_ACTIONS`. Its route calls `startBackgroundBulkAction` first, and every slice calls the route's own service function, so both paths apply one rule.
- A step of a table job returns counts, cursors and a small `carry` only.

### The row count

- Page 1 asks for `LIST_COUNT` (`estimated`): exact below `EXACT_COUNT_LIMIT` rows, the planner's estimate from there up.
- From that size, `useExactCount` loads the list route with `count=exact` after page 1 shows. `loadListPage` answers it with the count only (`exactCount: true`). Until then the copy says "about". The rows never wait for the count.
- A loader that counts every row itself (a report) passes `infinite.isCountExact`: no estimate, no second request.
- A loader that calls `fetchListPage` itself returns `exactCount: page.exactCount`. A loader that builds its own args drops `exactCount`, so its count stays the estimate.

### Searching line values

- Eight document lists (purchase orders, supplier quotes, purchasing RFQs, purchase invoices, sales orders, sales quotes, sales RFQs, sales invoices) also match their lines' values.
- With a search word the service reads `.rpc("search<List>", { company_id, terms }, { count, get: true })` in place of `.from("<view>")`; the function returns the view's rows, so filters, sort and paging apply as they are.
- Select `withSearchLines(COLUMNS, args)`: it adds `searchLines` only for the table on screen with a search word, never for an export or a bulk action.
- The table spreads `useLineItemRows<Row>("<list-key>")` into `<Table>`.
- Match the document's `companyId` in every line and party lookup of the SQL function: these routes read with `bypassRls`.

## Never

- Put an `.order()` before `setGenericQueryFilters`: the cursor follows only the sorts it applies.
- Filter a search on a per-row computed text: Postgres builds every row's text before it can drop one.
- Put `cursor` in an `@mcp` service function's input. MCP and the API page by `limit` + `offset`; a function only the loader calls carries no `@mcp` tag (`getAccountLedgerLines`).
- Type a list's `dataKey`, `listKey` or `idColumn` in a table: `listInfinite` builds them from the registry, so they cannot drift.
- Lock column widths with `table-layout: fixed`; `useGrowOnlyColumnWidths` holds each column at its widest so far.
- Read a single-load list with `cursor: null`: it asks for one row over the limit, PostgREST's `max_rows` cuts it, and a full list looks complete.

## Enforced by a check

- `list-select-covers-columns` — every `accessorKey`, sort and id column is in the list's `*_LIST_COLUMNS`.
- `carbon/no-raw-or-search` — search text goes into `.or()` only through `searchFilter`.

## Copy from

- A registered list's loader: `apps/erp/app/routes/x+/sales+/customers.tsx` (`loader`).
- A service query and its paging: `getSalesOrders`, `SALES_ORDERS_PAGING` (`apps/erp/app/modules/sales/sales.service.ts`).
- A registry entry: `salesOrdersList` (`apps/erp/app/utils/list-registry/sales.server.ts`).
- `ignoreParams` and a parent-owned hook: `ProductionPlanningTable`.
- A single-load list with `isTruncated`: `apps/erp/app/routes/x+/users+/customers.tsx`.
- The thresholds: `apps/erp/app/components/Table/infiniteRowsStore.ts`, `apps/erp/app/utils/pagination.ts`, `packages/jobs/src/table-jobs/`.

## Terms

- Reset key — the URL search without `after` and without `ignoreParams` (`getResetKey`). A new one drops the loaded pages, the scroll offset and an uncontrolled selection; a revalidation with the same key re-reads the loaded pages in place (`MAX_REFRESH_PAGES`).
- All matching — past `BROWSER_ROW_LIMIT` rows, "select all" on a list with a `listKey` becomes `AllMatchingSelection`, which a bulk action receives.
- Table jobs — run in the ERP containers, one per company, at most `MAX_RUNNING_TABLE_JOBS` in all; past that a request is refused, not queued.
- Footer totals add up the loaded rows only ("Total of N loaded rows").

## See also

- Tests: `cd apps/erp && pnpm exec vitest list app/components/Table app/utils/cursor app/utils/query app/utils/table-jobs`; `packages/jobs/src/table-jobs/`; `tests/integration/purchasing/deep-list-search.test.ts`.
- `.claude/rules/table-csv-export.md` — the export.
- `.claude/rules/realtime-system.md` — revalidation of loaded pages.
