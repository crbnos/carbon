# Accounting provider wire facts

What each accounting provider accepts and answers, as the sync code relies on it. The engine and its terms: `packages/ee/src/accounting/docs/accounting-sync-handlers.md`. No provider sandbox runs in CI: a fact marked UNVERIFIED, or a payload marked `VERIFY` in a provider file, is unconfirmed.

## Xero

- `Idempotency-Key` is forgotten after six minutes, sooner than a Retry. A document an earlier attempt may have created is first looked up by the reference Carbon writes (`recoverInvoice`, `recoverPayment`).
- A payment's `Account` must be a BANK-type account; a mapped code that is not one parks a Warning (`providers/xero/entities/payment.ts`).
- `Reference` is dropped on an ACCPAY invoice, so a reimbursement's create recovery keys on `InvoiceNumber` (`providers/xero/entities/reimbursement.ts`).
- Files: at most 10 per invoice or bill, each under 10 MB; an oversized upload can drop the connection, so size is checked first. A file already on the document by name is not sent again, and there is no delete (`providers/xero/entities/attachments.ts`).

## Rillet

- A payment body takes `date`, not `payment_date`, which Rillet refuses (`providers/rillet/provider.ts`).
- There is no org-wide `/bill-payments` feed. `listBillPaymentsUpdatedSince` reads the bills changed since the cursor, then each bill's payments.

## QuickBooks Online

- A repeated `requestid` replays the stored create, even of a record since deleted (a person re-creates it: `recreateDeletedRemote`). It may replay a refusal too, so a retry refused with a validation fault or closed books asks again under the attempt's own key (`QboCreateRetry`).
- A 425 means the same `requestid` is still in flight; the create waits and asks again, and gets the first create's answer (`isQboRequestInFlight`).
- A US company returns every sales tax code as a tax group (`qboUsSalesRates`) and has no purchase tax. Exempt codes map to the `NON` marker.
- Closed books answer 6200 (create) or 6210 (update), for a void or delete too: PERIOD_LOCKED (`toQboPeriodLockedError`).
- An invoice or bill whose number QuickBooks already has links to that document when its party and total in the document's currency match, else parks DOCUMENT_NUMBER_CONFLICT (`pickDocumentCounterpart`).
- A payment discount or write-off goes as a journal entry the QuickBooks payment applies (`qboSettlementAdjustmentEntry`); voiding the payment deletes it.
- It books each rate of a US group rounded on its own and ignores the tax amounts sent (seen on a sandbox with classic sales tax). An invoice that would be booked at another tax is refused (`usTaxLines`). <!-- UNVERIFIED: a company with Automated Sales Tax -->
- With multicurrency off it ignores `CurrencyRef` and books document-currency amounts as home currency, so a foreign-currency invoice, bill, credit, card charge or reimbursement parks PROVIDER_SETTING (`qboCurrencyRefusal`).
- A customer or vendor's currency is fixed when it is created: a foreign party goes with its currency only while multicurrency is on (`qboPartyCurrencyRef`).
- When Preferences cannot be read, the profile stored at connect decides; a record whose currency neither settles waits and is retried, not failed (`qboCurrencyUndecided`).
- `APAccountRef` on a reimbursement `Bill` must name a Liability account of sub-type Payables (`providers/quickbooks-online/entities/reimbursement.ts`).

## Dimensions

- Rillet sends every dimension on every line and creates a missing Field or value by name (`resolveLineDimensions`, `providers/rillet/entities/shared.ts`).
- Xero and QuickBooks Online take at most 2 dimension slots (`XERO_MAX_JOURNAL_DIMENSION_SLOTS`, and `maxJournalDimensionSlots` in the QuickBooks provider).
