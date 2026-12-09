# Contract financing (progress payments and PBP)

## Rules no test proves yet

- A contract has at most one Draft request (`createFinancingRequest`).
- Submit takes the contract's next number; a Withdrawn request keeps its number; withdrawing a Draft deletes it (`submitFinancingRequest`, `withdrawFinancingRequest`).
- An override is allowed on a Draft only, on the lines in `SF1443_OVERRIDABLE_LINES` (`overrideRequestLine`).
- Posting a payment marks the Approved requests it receives as Paid (`markFinancingRequestsPaid`).
- A delivery invoice of the contract's own sales order bills the contract (`loadSalesInvoiceDocumentIds`).
- A new contract deposit needs a Draft or Active contract of the payment's customer (`checkDepositDocument`).

## Domain terms

- Feature — `GOVERNMENT_CONTRACTING`. Authoring calls `requireEntitlement`; the readers do not; `getExpectedLiquidation` degrades to null. A gated company sees `UpgradeOverlaySection`. The contract shows the Financing tab when `useGovernmentContracting()` is true.
- Line 11 — allowable project ledger cost, burden included, of the contract's projects through the costs-through date. Line 12a adds the unallowable cost.
- PBP request — bills complete events no live request billed. Its amount never comes from the ledger; incurred cost is information only.
- Contract deposit — the government's payment is a customer deposit with `payment.customerContractId`, the third deposit scope beside the sales order and the rental agreement. It posts to the prepayment account like any deposit.
- Liquidation — the deposit applied to a delivery invoice. The invoice stays gross; the invoice page shows the expected liquidation.

## Never

- Change which invoices belong to a contract (the header, a line, or a line of the contract's own sales order) in one place only. `packages/database/src/deposit-scope.ts` has it, and `getOpenInvoicesForParty` (`invoicing.service.ts`) holds its own copy: change both, or funding and the payment picker disagree.
- Put a number on a Draft request. A null number means Draft.

## How it connects

Open gaps: the sales invoice PDF does not print the expected liquidation, the payment form does not prefill the deposit credit with it, and the demo datasets seed no financing.
