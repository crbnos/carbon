# Accounting Module

Chart of accounts, bank accounts and reconciliation, journals, periods and the close, currencies, dimensions, financial reports, fixed assets, tax codes, revenue recognition and lease runs, intercompany, and the accounting cutover.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/accounting
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/accounting
```

- Add database tests first. CI runs `tests/e2e/accounting/` on demand with `/e2e`. See `tests/e2e/records/accounting/` for browser helpers.
- SQL rules (balances, cutover guards, eliminations): `tests/integration/sql/accounting-*.test.sql` and `tests/integration/sql/intercompany-elimination.test.sql`.
- See `packages/database/src/` for `accounting-cutover.test.ts`, `journal-posting-status.test.ts`, `tax-components.test.ts`, `account-import.test.ts` and `banking/`.
- `tests/integration/accounting/` covers `banking.test.ts`, `period-close-concurrency.test.ts` and `period-close-external-sync.test.ts`.
- Chart and opening balance codes: `account-import-csv.test.ts`, `trial-balance-csv.test.ts`. Fiscal closing and the ledger adjustment: `accounting.utils.test.ts`, `accounting.translation.test.ts`.
- Project and contract revenue runs: `tests/integration/projects/`. Invoice and payment postings: `tests/integration/invoicing/`.

## Rules no test proves yet

- Journal posting and reversal, period lock and close, and depreciation runs are refused before the cutover (`requireAccountingCutover`); matching and eliminations need every company of the group (`requireGroupAccountingCutover`).
- A run's journal is reversed only through its run (`reverseJournalEntry`, `RUN_JOURNAL_SOURCES`).
- Only the latest posted depreciation run can be reversed (`reverseDepreciationRun`).
- A depreciation run is refused when it has nothing to depreciate (`createDepreciationRun`).
- The figures of the Net Investment in Leases and Rental Utilization reports (`getLeaseNetInvestment`, `getRentalUtilization`).
- Every ledger drawer and the General Ledger refuse a person without Journal Entries View (`journalLinesReadGate`).

## Where to start reading

- Which account a posting uses, and the stand-in: `resolveDefaultAccount` (`packages/database/src/journal-posting-status.ts`).
- The one-way enable, step by step: `activateAccounting` (`accounting.service.ts`).
- What a run claims and posts: `proposeRevenueRecognitionRun` (`accounting.service.ts`), `postRevenueRecognitionRun` (`accounting.server.ts`).
- Period close and its snapshot: `closeAccountingPeriod` (`accounting.service.ts`).
- `correctBankReconciliationBalance` appends to `bankReconciliation.notes`.
- The tax a written line takes: `decideWrittenLineTax` (`accounting.utils.ts`).
- Who reads journal lines: `journalLinesReadGate` (`accounting.models.ts`) and `ledgerPathFor` (`accounting.utils.ts`); every other reader is in `ci/checks/src/conformance/authz/journal-reads.json`.
- Every inventory to asset move: `postAssetTransfer` (`accounting.service.ts`).
- The Sales Detail and Production reports: `loadSalesDetail`, `loadProductionReport` (`accounting.service.ts`).
- Open AR/AP loaded before accounting setup (a past `postingDate`), and the date a void reverses on: `backdatedPostingDate`, `voidPostingDate` (`shared.service.ts`).

## Domain terms

- Natural-signed amount — `journalLine.amount` is positive on the normal side of its account: a debit for Asset and Expense, a credit for Liability, Equity and Revenue. Write it with `toStoredAmount`. Reports that show one column use `debitSigned`: a credit is negative whatever the class.
- Journal status — a manual entry is Draft, Posted, then Reversed. An automatic posting is Provisional before the cutover and Posted after it. Superseded is a Provisional journal dated before the cutover; it counts nowhere. Readers pick `GL_JOURNAL_STATUSES` (balances, reports), `DOCUMENT_JOURNAL_STATUSES` (one document's chain) or `OPEN_ITEM_JOURNAL_STATUSES` (payment and void lookups).
- The accounting cutover — `companySettings.accountingCutoverDate`. Every company writes journals and sub-ledger rows; the date decides only the journal status (`hasAccountingCutover`). A Provisional journal has no period. The enable posts one `Opening Balance` journal, dated the day before the cutover, against `migrationClearingAccount`, which must then total zero.
- Stand-in line — before the cutover, a line that needs an empty default with no fallback posts to `retainedEarningsAccount` and stores the default it wanted in `accountDefaultRole`. After the cutover the posting is refused.
- Revenue recognition — `revenueRecognitionSchedule` is the one "what to post, when" table. Each row carries its own debit and credit account. A run claims the Planned rows due by its `periodEnd` and posts one journal per month. The table also holds lease rows.
- Run types — one engine, two runs (`runTypeFilter`). A Lease run claims rows of a rental agreement or a lessee lease. A Revenue Recognition run claims the rest: service-dated invoice lines, contracts, projects, service jobs.
- Sales-type leases — a rental line classified `Sale`. Each schedule line spawns an Interest row, DR `netInvestmentInLeasesAccount` / CR `leaseInterestIncomeAccount`, posted by the Lease run.
- Lessee leases — leases the company pays (purchasing module). Each month has an Interest row, CR `leaseLiabilityAccount`, and an Amortization row, CR `accumulatedRightOfUseAmortizationAccount`. An Operating lease debits `operatingLeaseExpenseAccount` for both. A Finance lease debits `leaseInterestExpenseAccount` and `rightOfUseAmortizationExpenseAccount` (`scheduleRowAccounts`).
- Tie-out — a report's figures beside the ledger's, for the whole period, unfiltered.
- WIP movement — what moved the WIP account (`wipMovements`). Every line has exactly one.
- Lease Liabilities report — `getLeaseLiabilities`: the schedule's figures, which tie to the ledger only once the lease run is posted. Needs View on accounting reports and purchasing leases.
- Lessee cutover — a lessee lease commenced before the cutover opens with three items per asset: liability, right-of-use asset at cost, accumulated amortization (`getLeaseLiabilityItems`).

## Never

- Filter journals with `status <> 'Draft'`. Use one of the three status lists.
- Delete a posted journal, or change one to Posted or Superseded by hand. Use `reverseJournalEntry`; only `activateAccounting` promotes.
- Create a Net Income account. It is computed (`NET_INCOME_ACCOUNT_ID`).
- Find a special account by its number. Read it from `accountDefault`.
- Scope the chart by company. Accounts belong to the `companyGroupId`; journals belong to the `companyId`.
- Lock a revenue run or its schedule rows before `lockContractPositions` (`shared.service.ts`). Every writer takes it first; opposite orders deadlock (`tests/integration/invoicing/post-sales-invoice/contract-posting.test.ts`).

## How it connects

- invoicing — invoices, memos and payments post here and write `taxLedger` and the Deferral rows.
- sales — rental agreements and contracts feed the schedule; a `Sale` line posts `Lease` journals.
- purchasing — lessee leases post `Lease` journals; see its `AGENTS.md` (Leases).
- inventory — movements post through account defaults; the cutover resets cost layers.
- production — a Make to Asset job completes into a fixed asset.
- projects — project revenue synthesizers run first in a revenue run (`runRowSynthesizers`).
- settings — the enable locks the cutover date and the fiscal start month (`check_accounting_config_locked`).

## Design records

- Fixed assets: `apps/erp/app/modules/accounting/docs/fixed-asset-lifecycle.md`
- Provider sync: `packages/ee/src/accounting/docs/accounting-sync-handlers.md`

## Feature guides

- `apps/erp/app/modules/accounting/docs/fixed-asset-lifecycle.md`: Fixed asset lifecycle
