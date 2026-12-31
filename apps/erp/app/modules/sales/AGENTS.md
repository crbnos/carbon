# Sales Module

Customers, opportunities, sales RFQs, quotes and their pricing, sales orders, customer returns (RMAs), sales rules, the customer portal, rental agreements for the fleet, and service and project contracts.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/sales
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/sales
```

- Browser flows: `tests/e2e/sales/`; what a test can make and do: `tests/e2e/records/sales/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- Rental and contract math is pure and tested in `packages/database/src/`: `rental-periods.test.ts`, `lessor-lease.test.ts`, `contract-schedule.test.ts`, `contract-revenue-schedule.test.ts`, `contract-position.test.ts`, `price-trace.test.ts`.
- Rental and contract postings are tested with inventory and invoicing: `tests/integration/inventory/post-shipment/`, `tests/integration/inventory/post-receipt/`, `tests/integration/invoicing/post-sales-invoice/`, and `apps/erp/app/modules/invoicing/invoicing.rental-posting.test.ts`.
- Sales rules: `packages/ee/src/rules/sales/` and `packages/utils/src/sales-rules.test.ts`.

## Rules no test proves yet

- A quote's quantity break is checked on the date and at the location its order line will get (`checkQuoteDeliveryDates`, `convertDocument`).
- An RMA authorizes no more than was shipped and not yet returned, under a row lock (`confirmSalesReturnOrder`).
- An RMA with a receipt that is not Voided is not cancelled (`cancelSalesReturnOrder`).
- Past Draft, an RMA's status is restated from its lines in the transaction that changed them (`refreshSalesReturnOrderStatus`).
- A drop-shipped order's sales rules read the shipment's location, never the header's (`resolveSalesOrderShipTo`).
- Every contact of a rental agreement belongs to its customer (`saveRentalAgreementContacts`).
- A rental unit is sold to its customer once, and not before the term ends (`sellRentalUnit`).
- Deleting a Draft rental credit memo returns its periods to Pending (`deleteRentalCreditMemoReleasingPeriods`).
- Deleting a Draft contract hands its sales order lines back to the order (`deleteContractReleasingSalesOrderLines`).

## Where to start reading

- The price of a line: `resolvePrice` (`sales.server.ts`), then `applyPriceRules` (`sales.utils.ts`).
- Quantity breaks on the quote summary and in the Won drawer: `selectQuoteLines` and `selectOrderLines` (`ui/Quotes/quote-summary-selection.ts`).
- Quote to order, RFQ to quote: `convertQuoteToOrder` (`sales.service.ts`).
- Can a quote's lead time be kept, before it is won: `checkQuoteDeliveryDates` (`sales.service.ts`).
- May this document or line pass the sales rules: `salesDocumentGate` (`sales.service.ts`).
- An RMA's status: `refreshSalesReturnOrderStatus` (`sales.service.ts`).
- Every rental agreement lifecycle change: `postRentalAgreement` (`sales.service.ts`).
- Every contract lifecycle change: `postCustomerContract` (`sales.service.ts`).
- Splitting a line into dated deliveries: `scheduleSalesOrderLineDeliveries` (`sales.server.ts`), the write `writeDeliverySchedule` (`sales.service.ts`), the dates `planDeliverySchedule` and which deliveries a shipment takes, `isDeliveryAfterDueBy` (`sales.utils.ts`).
- How a drafted rental invoice prints: `insertRentalInvoice` copies the agreement's invoice edit with `copyDocumentEdit` (`settings.service.ts`) and `rentalInvoiceValueEdits`.

## Domain terms

- Opportunity — the container the RFQs, quotes and orders of one deal live under.
- Quote revision — a new `quote` row with the same `quoteId` and `revisionId` + 1. A purchase order is amended in place; a quote is not.
- `discountPercent` — a fraction from 0 to 1 on quote prices and contract lines (0.10 is 10%). Forms that show percent points divide by 100 first.
- Price override — a price agreed for one customer, one customer type, or all customers. The customer's wins, then its type's, then all customers', then the base price. See `apps/erp/app/modules/sales/docs/quote-discount-system.md`.
- Sales rule — an `enforcementRule` row with `family` `sales`. Storage rules share the table. An error blocks; a warning passes once acknowledged.
- RMA — a `salesReturnOrder`. Each line has a return type. A Return for Service or Return for Warranty line holds one unit and is never credited.
- Rental agreement — the company is the lessor. Each unit is a fleet fixed asset on its own `rentalAgreementLine`. Purchasing's lease is the other side: the company pays.
- Rental or Sale — a unit's `lessorClassification`, set when the agreement is activated. A Sale unit leaves the books at activation, not at delivery.
- Billing period — cut from the agreement's start date, whatever day the unit is delivered. A posted rental shipment only puts the unit On Rent.
- Delivery schedule — a `salesOrderDeliverySchedule` row grouping ordinary sales order lines, one per delivery. Its total is the sum of its lines; a delivery another record names is never replaced (`keptDeliveryLineIds`).
- Contract — `billingBasis` Schedule is a service contract, billed on a planned invoice schedule. Project is a project contract, which bills project work. A line's position is invoiced minus recognized: above zero it is Deferred Revenue, below zero Contract Assets.

## Never

- Compute a price by hand. Use `resolvePrice` and `applyPriceRules`.
- Hand-roll a conversion. Use `convertQuoteToOrder` or `convertSalesRfqToQuote`.
- Write `rentalAgreementLine.status`, `rentalBillingPeriod`, `customerContract.status`, or a contract's schedule, revenue or ledger rows from app code. Use `postRentalAgreement`, `postCustomerContract`, `createRentalInvoices` and `createContractInvoices`.
- Delete a sales invoice or line that may carry Rental or contract lines with anything but `deleteSalesInvoiceReleasingRentals` and `deleteSalesInvoiceLineReleasingRentals`.
- End a Sale unit's rental early from app code. It is a manual journal.

## How it connects

- shared — `convertDocument` does every conversion; the sales rule reads live in `shared.service.ts`.
- production — a job links to an open sales order line of its item (`getOpenSalesOrderLinesForItem`).
- inventory — `postShipment` and `postReceipt` deliver and return rental units and receive RMAs.
- invoicing — `postSalesInvoice` posts Rental and contract lines; its delete operations call the releasing functions named under Never.
- accounting — the lease run posts rental rows; the revenue recognition run recognizes contract months (`proposeRevenueRecognitionRun`).
- service — the receipt of a Service or Warranty RMA line opens a service job. See `apps/erp/app/modules/service/docs/service-jobs.md`.
- projects — a project contract bills a project's billing elements. See `apps/erp/app/modules/projects/docs/project-billing.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Pricing: `apps/erp/app/modules/sales/docs/quote-discount-system.md`
- Contract financing: `packages/ee/src/contract-financing/AGENTS.md`

## Feature guides

- `apps/erp/app/modules/sales/docs/customer-supplier-database-schema.md`: Customer & Supplier Database Schema
- `apps/erp/app/modules/sales/docs/quote-discount-system.md`: Quote Discount & Pricing System
