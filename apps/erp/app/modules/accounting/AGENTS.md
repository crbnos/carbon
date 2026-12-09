# Accounting Module

## Rules no test proves yet

- Journal posting and reversal, period lock and close, and depreciation runs are refused before the cutover (`requireAccountingCutover`); matching and eliminations need every company of the group (`requireGroupAccountingCutover`).
- A run's journal is reversed only through its run (`reverseJournalEntry`, `RUN_JOURNAL_SOURCES`).
- Only the latest posted depreciation run can be reversed (`reverseDepreciationRun`).
- A depreciation run is refused when a later posted run covers its months, or when it has nothing to depreciate (`createDepreciationRun`).
- The figures of the Net Investment in Leases and Rental Utilization reports (`getLeaseNetInvestment`, `getRentalUtilization`).

## Domain terms

- Natural-signed amount — `journalLine.amount` is positive on the normal side of its account: a debit for Asset and Expense, a credit for Liability, Equity and Revenue. Write it with `toStoredAmount`. Reports that show one column use `debitSigned`: a credit is negative whatever the class.
- Journal status — a manual entry is Draft, Posted, then Reversed. An automatic posting is Provisional before the cutover and Posted after it. Superseded is a Provisional journal dated before the cutover; it counts nowhere. Readers pick `GL_JOURNAL_STATUSES` (balances, reports), `DOCUMENT_JOURNAL_STATUSES` (one document's chain) or `OPEN_ITEM_JOURNAL_STATUSES` (payment and void lookups).
- The accounting cutover — `companySettings.accountingCutoverDate`. Every company writes journals and sub-ledger rows; the date decides only the journal status (`hasAccountingCutover`). A Provisional journal has no period. The enable posts one `Opening Balance` journal, dated the day before the cutover, against `migrationClearingAccount`, which must then total zero.
- Stand-in line — before the cutover, a line that needs an empty default with no fallback posts to `retainedEarningsAccount` and stores the default it wanted in `accountDefaultRole`. After the cutover the posting is refused.
- Revenue recognition — `revenueRecognitionSchedule` is the one "what to post, when" table. Each row carries its own debit and credit account. A run claims the Planned rows due by its `periodEnd` and posts one journal per month. The table also holds lease rows.
- Sales-type leases — a rental line classified `Sale`. Each schedule line spawns an Interest row, DR `netInvestmentInLeasesAccount` / CR `leaseInterestIncomeAccount`, posted by the Lease run.
- Lessee leases — leases the company pays (purchasing module). Each month has an Interest row, CR `leaseLiabilityAccount`, and an Amortization row, CR `accumulatedRightOfUseAmortizationAccount`. An Operating lease debits `operatingLeaseExpenseAccount` for both. A Finance lease debits `leaseInterestExpenseAccount` and `rightOfUseAmortizationExpenseAccount` (`scheduleRowAccounts`).
- Lease Liabilities report — `getLeaseLiabilities`. The figures are the schedule's, not the ledger's, so they tie only when the lease run is posted. The reader needs View on both accounting reports and purchasing leases.
- Lessee cutover — a lessee lease commenced before the cutover opens with three items per asset: liability, right-of-use asset at cost, accumulated amortization (`getLeaseLiabilityItems`).

## Never

- Create a Net Income account. It is computed (`NET_INCOME_ACCOUNT_ID`).
- Find a special account by its number. Read it from `accountDefault`.
- Scope the chart by company. Accounts belong to the `companyGroupId`; journals belong to the `companyId`.
- Lock a revenue run or its schedule rows before `lockContractPositions` (`shared.service.ts`). Every writer takes it first; opposite orders deadlock (`post-sales-invoice/contract-posting.test.ts`).

## Feature guides

- `apps/erp/app/modules/accounting/docs/fixed-asset-lifecycle.md`: Fixed asset lifecycle
