# Invoicing Module

Sales invoices, purchase invoices, credit and debit memos, payments, card charges and employee reimbursements, with the settlements, aging and tie-out that make up the receivables and payables subledger.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/invoicing
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/invoicing
```

- Browser flows: `tests/e2e/invoicing/`; what a test can make and do: `tests/e2e/records/invoicing/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- Invoice posting, the cutover and the tax ledger are tested with accounting: `tests/integration/accounting/always-post-invoice.test.ts`, `tests/integration/accounting/tax-ledger.test.ts`, `tests/integration/accounting/activate-accounting/`.
- Charges and reimbursements post from accounting: `tests/integration/accounting/post-charge/`, `tests/integration/accounting/post-reimbursement-transaction.test.ts`.
- Rounding adjustment: `tests/integration/purchasing/purchase-invoice-rounding.test.ts`.
- Two posts of one document at once: `tests/integration/platform/document-posting-concurrency.test.ts`.
- SQL reads: `tests/integration/sql/invoice-line-gl-codes.test.sql`, `tests/integration/sql/sales-invoice-customer-names.test.sql`.

## Rules no test proves yet

- Approving a force delete claims the request first, so a cancel or reject cannot run during it. A claim left for ten minutes can be taken again (`claimForceDeleteRequest`, `decideDocumentForceDelete`).
- A force delete unapplies the document's settlements, then voids it, then deletes it (`unapplyForceDeleteSettlements`, `voidForceDeleteDocument`, `deleteForceDeleteDocument`).
- Both invoice posts refuse when the read of the invoice's party fails or finds no row (`postSalesInvoice`, `postPurchaseInvoice`).
- A reimbursement posts only when its lines sum to its header amount (`linesBalanceHeader`).
- Reimbursement lines change only while the reimbursement is Draft (`upsertReimbursementLines`).
- A payment term that cannot be read stops the write of a new due date. Only a missing term falls back to Net 30 (`computeInvoiceDateDue`).
- An early payment discount applies only inside the term's discount window (`computeEarlyPaymentDiscounts`).
- A tie-out adjustment is refused before the accounting cutover (`adjustTieOut`).

## Where to start reading

- Posting and its claim: `postSalesInvoice`, `postPurchaseInvoice` in `invoicing.server.ts`.
- What a payment may apply to, per payee: `replaceInvoiceSettlements` (`invoicing.server.ts`).
- The payment journal and its locks: `postPaymentTransaction` (`invoicing.service.ts`).
- A backdated post's tax point and what its lines may not do: `backdatedIssueDate` (`invoicing.service.ts`).
- Memo tax legs: `planMemoTax` (`invoicing.service.ts`).
- A posted line's account: `changeInvoiceLineAccount` (`invoicing.service.ts`).
- The emergency delete: `decideDocumentForceDelete` (`invoicing.server.ts`).
- Payment requests: the building blocks in `packages/database/src/payment-requests.ts` (shared with the Ramp sync), the card in `ui/PaymentRequest/`. Spec: `.ai/specs/implemented/2026-11-23-supplier-payment-requests.md`.

## Domain terms

- Partially Paid, Overdue — never stored by Carbon. The `salesInvoices` and `purchaseInvoices` views derive them from `invoiceSettlement`. A payment is the only way an invoice becomes paid here. An accounting provider pull may store Paid; the views then show Paid with a zero balance.
- Memo direction — Credit or Debit, chosen apart from the party. A customer memo can be a Debit and a supplier memo a Credit. The readable id comes from the `creditMemo` or `debitMemo` sequence, by direction.
- Memo amount — `memo.amount` is the gross, the amount that moves AR or AP. `memo.taxAmount` is the tax inside it. The server works tax out from the net and the code's rate; it never takes tax from a client or from a gross.
- Settlement currencies — on `invoiceSettlement`, `appliedAmount`, `discountAmount` and `writeOffAmount` are company base currency. `sourceAmount` is the funding document's own currency. `fxGainLossAmount` is stored, not generated: the base carrying value the funding source releases less `appliedAmount` when cash comes in, the reverse when it goes out, positive a gain (`calculateSettlementFx`, called with `isAR: cashIn`).
- Payee — a payment has exactly one of `customerId`, `supplierId` or `employeeId`. An employee payment is a reimbursement payout: cash out only, reimbursement targets only, no discount and no write-off.
- Charge — a card transaction fed by Ramp. The ERP lists and voids it; it has no create or edit path.
- Reimbursement — an employee expense imported from a spend tool, Draft → Posted → Voided. It has no create path, and its currency and rate are the source transaction's.
- Line discount — `salesInvoiceLine.discountPercent` is a fraction from 0 to
  1. The form and the API send percent points. It discounts quantity × unit price only, never add-ons or shipping. `unitPrice` stays the list price.
- Lease line — a purchase invoice line of type `Lease`. It bills a lessee lease: `leaseId` names the lease, `leasePaymentId` the payment row it bills. A caller never sets `leasePaymentId`; only `createLeaseInvoices` does. A capitalized asset's payment debits the lease liability, a Short-Term one lease expense, and a line with no payment row variable lease expense (`resolveLeasePostingLine`).
- Payment request — pay this much of a supplier invoice, or as a deposit of a purchase order, by this date. Planned → Ready → Sent → Paid, or Cancelled. Posting a purchase invoice makes one for its open balance when Ramp's invoice push is on.
- Force delete — an Admin override for a document a user error has broken. It needs an approval, and it cleans up what holds the document instead of refusing.

## Never

- Write an invoice, memo, payment, charge or reimbursement status directly. Post and void through the operations in `invoicing.server.ts`.
- Derive `memo.direction` from the party, or set `Partially Paid` or `Overdue`.
- Write `fxGainLossAmount`, or mix up `appliedAmount` (base currency) and `sourceAmount` (document currency). Convert with `toBaseAmount` and `toDocumentAmount`.
- Delete a purchase invoice or line with anything but `deletePurchaseInvoiceReleasingLeases` and `deletePurchaseInvoiceLineReleasingLeases`, or a sales invoice with anything but `deleteSalesInvoiceReleasingRentals`.
- Add a create path for a charge or a reimbursement.
- Insert a salesInvoice without an opportunityId: its documents and posted PDF live under {companyId}/opportunity/{opportunityId}/. Mint one in the same transaction, as insertSalesInvoice does.

## How it connects

- accounting — every posting writes the journal and the tax ledger; charges and reimbursements post there (`postCharge`, `postReimbursement`).
- sales — orders and shipments convert to invoices (`convertDocument`); sales rules gate the post; rentals and contracts draft their own invoices.
- purchasing — orders convert to invoices; lease payments become Lease lines (`createLeaseInvoices`).
- projects — a line's charge number is checked with `chargeNumberError`; `loadInvoiceProjectCharges` says which lines debit a project.
- service — a service job bills through `createServiceInvoice`.
- integrations — Ramp feeds charges and reimbursements; Xero and QuickBooks pulls may store a Paid status.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Posted line account change: `.ai/specs/implemented/2026-11-14-invoice-line-gl-reclass.md`
- Amounts and currencies: `.claude/rules/numeric-precision.md`
- Provider sync: `packages/ee/src/accounting/docs/accounting-sync-handlers.md`
- Charges and reimbursements: `packages/ee/src/ramp/AGENTS.md`
