---
description: How the shared ERP data table exports its rows to CSV (the Download button), and how a table opts in.
paths:
  - "apps/erp/app/components/Table/**"
  - "apps/erp/app/modules/**/ui/**/*Table.tsx"
  - "apps/erp/app/routes/api+/table.export.ts"
  - "apps/erp/app/routes/api+/table.export.$exportId.ts"
  - "apps/erp/app/utils/table-jobs*.ts"
  - "packages/jobs/src/table-jobs/**"
  - "packages/jobs/src/inngest/functions/tasks/table-export.ts"
---

# Table CSV export (ERP)

The Download button of the app table (`apps/erp/app/components/Table/Table.tsx`): the browser export, the background export job, and the invoice downloads. Every table built on it gets the button; there is no opt-in prop.

## The rules are the test titles

```bash
# Column maps, export columns, the table jobs' start path, the invoice downloads
cd apps/erp && pnpm exec vitest list app/components/Table app/utils/table-jobs app/routes/x+/invoicing+
# The job: lock and slots, parts, compose, cell values, bulk slices
cd packages/jobs && pnpm exec vitest list src/table-jobs
# The one CSV encoder
cd packages/files && pnpm exec vitest list src/csv
```

No browser or database test covers the Download button or the download route.

## Rules no test proves yet

- The browser posts the background export with `fetch`, not a fetcher: a fetcher action would revalidate the list and re-read every loaded page (`useCsvDownload`).
- The download route builds the storage key from the session's company and user, so a user reaches only their own exports (`tableExportStorageKey`).
- The job reads the user's claims again before it writes, and stops with an in-app "Your export did not run" when the list's permission is gone (`canReadList`).
- An id column (`itemId`, `supplierId`, `employeeId`, `customerId`) with no `meta.exportValue` exports the record's name from the stores (`idNameMaps`).
- One notification per outcome: `notifyTableJobUser` sends an Inngest event id per export and outcome, so a retried step does not notify twice.

## Where to start reading

- Which columns export and under which label: `buildColumnMaps`, `selectExportColumns`, `exportOnlyColumn` (`components/Table/utils.ts`).
- Browser or background, per click: `useCsvDownload` (`components/Table/components/Download.tsx`).
- The start route: `apps/erp/app/routes/api+/table.export.ts`, then `startTableJob` (`apps/erp/app/utils/table-jobs.server.ts`).
- The job: `packages/jobs/src/inngest/functions/tasks/table-export.ts` and `packages/jobs/src/table-jobs/`.
- The invoice downloads: `apps/erp/app/routes/x+/invoicing+/invoice-export.server.ts`.

## Domain terms

- Browser path — every cell is the on-screen value (`meta.exportValue`, the id to name maps); the columns are the saved view's visible ones in its order, plus export-only columns. The file is `data.csv`.
- Background path — a list with a `listKey` and more rows than `BROWSER_ROW_LIMIT`. The file holds plain database values (`formatExportValue`): ISO dates, raw numbers, the stored status. No column code runs, so a computed column needs its registry entry to write it: `exportValues` for a value computed from the row, `exportNames` for a name the table reads from a client store (people, suppliers, item groups; `itemId`, `supplierId`, `employeeId` and `customerId` resolve without an entry when the file has that column), `exportRows` for any other lookup. Only the export runs the last two. The start route warns "Background export has columns its list cannot compute" for a computed column none of them covers (`uncoveredExportColumns`).
- No `listKey` — the export stops at `BROWSER_ROW_LIMIT` rows and says so.
- Export-only column — hidden in the grid, always in the CSV (`meta.exportOnly`). Item columns export as two: the readable part id, and an export-only `itemName`.
- Strip, not prefix — `stripCsvFormulaPrefix` removes a formula-leading character; `-Adjustments` exports as `Adjustments`. Every CSV goes through `@carbon/files/csv`.
- Lock and slots — one export and one bulk action per company at a time, and `MAX_RUNNING_TABLE_JOBS` across all companies. A full start is refused, never queued. While Redis is down the route starts the job anyway.
- Expiry — exports live in `temp-staging`; the daily cleanup deletes them after 7 days, and the download route then answers 404.
- Job page size — `TABLE_JOB_PAGE_SIZE` is 500, because a page asks for `limit + 1` rows and PostgREST returns at most 1,000.

## Never

- Use an underscore in an `accessorKey`: `buildColumnMaps` throws and the table does not render.
- Export a dot-path accessor (`item.name`) or an object without a `meta.exportValue`: the cell reads a flat `row[key]`.
- Put an id under another accessor key and expect its name in the file; resolve it in `meta.exportValue`. An `itemId` column needs an `exportValue` returning the readable id, or the name replaces it.
- Leave a JSX-header column without `meta.filterHeader` or `meta.exportValue`: it neither exports nor shows in the Sort picker.
- Hand-roll a CSV encoder: use `downloadCsv` / `encodeCsv` from `@carbon/files/csv`.

## How it connects

- list registry — the job runs the list's `query`, `rows` and `exportValues` (`exportListRows`); see `table-infinite-scroll.md`.
- invoicing — Sales and Purchase Invoices pass `serverExport` and `withCsvExport={false}`: their `.csv` and `.xlsx` routes read the list page by page and answer the file directly, with no job. Sales Detail and Production do the same from one read of the period (`reportDownload`).
- notifications — `NotificationEvent.TableExport` links to `apps/erp/app/routes/api+/table.export.$exportId.ts`.
- @carbon/react — its `Table` is a plain HTML table with no export.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=@carbon/jobs
```

## Design records

- Paging, the registry, bulk actions: `.claude/rules/table-infinite-scroll.md`
- Table jobs: `packages/jobs/AGENTS.md`
