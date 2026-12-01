---
paths:
  - "apps/erp/app/components/ImportCSVModal/**"
  - "apps/erp/app/modules/shared/imports.models.ts"
  - "apps/erp/app/routes/x+/shared+/import.$tableId.tsx"
  - "apps/erp/app/modules/shared/shared.service.ts"
  - "apps/erp/app/modules/shared/journal-entry-import.ts"
---

# CSV import

Bulk import of ERP records from an uploaded CSV: the wizard (upload, map
columns, map enum values), the `importCsvFile` operation, and one importer per
kind of table in `apps/erp/app/modules/shared/shared.service.ts`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

```bash
# Field maps vs schemas, enum steps, row classification, stock rows and their
# cost plan, config lookups, journal entries, payroll totals, method append
cd apps/erp && pnpm exec vitest list app/components/ImportCSVModal app/modules/shared/imports.models \
  app/modules/shared/shared.classify app/modules/shared/shared.config-lookup \
  app/modules/shared/shared.journal-entry-import app/modules/shared/shared.method-import \
  app/modules/shared/shared.payroll-total app/modules/shared/shared.plan-adjustment
# Method imports against a real database, and payroll totals
cd e2e && pnpm exec vitest list database/items/method-import database/platform/import-csv
```

- A stock import before and after the accounting cutover:
  `e2e/database/accounting/always-post-inventory-documents.test.ts`.
- A method built by import equals one built in the editors, column for column:
  `e2e/database/items/method-import-parity.test.ts`.

Write a title as the rule ("refuses an unbalanced journal whole and imports the
others"), never as the mechanism.

## Rules no test proves yet

- An importer writes only its table's listed columns (`CUSTOMER_COLUMNS` and
  siblings): it runs as the service role, so a crafted mapping must not reach
  `id` or `createdBy`.
- A storage unit import never moves a unit to another location; a row whose id
  names a unit elsewhere is a row error. Units match on location and name.
- A storage unit's or department's parent resolves in a second pass after the
  inserts commit, so a parent later in the file resolves and a bad parent fails
  its row only.
- A material lookup row that matches a company or a global row is skipped
  (`importMaterialProperties`); parents must already exist.
- Material finish, grade and dimension arrive as text and create a missing
  company row in the row's substance or shape (`resolveMaterialTaxonomyIds`).
- A contact needs a first name, a last name or an email; a blank email never
  clears a stored one (`isContactValid`).
- The stock import runs no business rules, and items get no custom fields.

## Where to start reading

- The operation and its gate: `importCsvFile` (`shared.server.ts`).
- What a table offers, validates and needs: `fieldMappings`, `importSchemas`,
  `importPermissions` (`apps/erp/app/modules/shared/imports.models.ts`).
- The dispatcher: `importCsvTable`, then `importStockQuantities`,
  `importConfigLookups`, `importMaterialProperties`, `importMethods`,
  `importJournalEntries` (`journal-entry-import.ts`), `importPayrollTotals`
  (`payroll-total-import.ts`). Quotes: `importQuotes` (`sales.service.ts`).
- Insert, update or skip: `classifyImportRow`; re-import ids: `upsertCsvMappings`.
- The wizard: `apps/erp/app/components/ImportCSVModal/`.

## Domain terms

- **Import gate** — Edit on the page that owns what the import writes
  (`pageOfTable`), the page its RLS insert policy names. The importer writes
  through a service-role connection, so this gate is the only authorization.
  Two moved tables also admit the page that keeps writing them (`importAnyOf`).
- **Idempotent re-import** — an `externalIntegrationMapping` row per record
  (`integration` `csv`): the same file updates instead of duplicating. Config and
  material lookups are create-only and skip duplicates instead; inventory
  quantity rows have no key, so they post again.
- **Opening stock** — `inventoryQuantity`, `batchQuantity`, `serialQuantity`:
  Positive Adjmt. rows for items that exist, one journal per file. The bulk path
  calls the same row builders as `bookAdjustment` (`buildItemLedgerRow`,
  `buildCostLedgerRow`, `buildAdjustmentJournalLines`), and `planStockRows`
  replays cost layers row by row as `bookAdjustment` would.
- **Method import** — `bom`, `operations`, `partWithMethod`: appends to the
  target make method version under the editors' locks; a part with an error
  writes nothing, other parts continue. `inserted`/`updated` count parts, `added`
  counts rows.
- **Journal import** — one row per journal line, grouped by reference; a journal
  is whole or nothing, written through the manual entry's building blocks.
- **Enum mapping** — a CSV value → an allowed value; an unknown value takes the
  field's Default. A Default fills every blank cell, so method fields preset none.

## Never

- Add a field to `fieldMappings` without the same field in `importSchemas`: zod
  strips an undeclared key, so the mapped column is silently dropped.
- Take an import's permission from its list page's gate; use `importPermissions`.
- Fork a stock row's shape or arithmetic into the importer: change the shared
  builder so both paths move together.
- Write per row with `bookAdjustment` in an import: a large file outlives the
  request.
- Lock a method import's rows other than as `writeGroup` does: `FOR NO KEY UPDATE`, never
  `FOR UPDATE`, on the `item`, then every version via `lockItemMakeMethods`, then the target `makeMethod`.
- Assume the server parses like the browser: the wizard previews with
  PapaParse, the importer re-parses with `parseCsv` and a permissive fallback.

## How it connects

- **Table** — a list opts in with `importCSV={[{ table, label }]}` on `<Table>`;
  `TableHeader` and `CompactToolbar` mount `ImportCSVModal`, as does the
  departments page.
- **lookups** — values made inline in the wizard go through `createImportLookups`.
- **items** — method imports reuse the editors' validators and locks
  (`methodImportLock`, `lockItemMakeMethods`).
- **accounting** — journal imports respect cutover, closed periods and the
  newest closing snapshot; `externalIntegrationMapping` is shared with the
  accounting sync (`packages/ee/src/accounting/docs/accounting-sync-handlers.md`).
- **storage** — the file sits in the company bucket; a path outside the
  company's prefix is refused by `storage(client).company(companyId)`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Journal entry import: `.ai/specs/2026-11-14-journal-entry-import.md`
- Quote import: `.ai/specs/2026-07-28-quote-bulk-import.md`
- Payroll totals: `apps/erp/app/modules/projects/docs/government-contracting.md`
