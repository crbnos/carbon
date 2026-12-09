# Sales Module

## Rules no test proves yet

- A quote's quantity break is checked on the date and at the location its order line will get (`checkQuoteDeliveryDates`, `convertDocument`).
- An RMA authorizes no more than was shipped and not yet returned, under a row lock (`confirmSalesReturnOrder`).
- A drop-shipped order's sales rules read the shipment's location, never the header's (`resolveSalesOrderShipTo`).
- Every contact of a rental agreement belongs to its customer (`saveRentalAgreementContacts`).
- A rental unit is sold to its customer once, and not before the term ends (`sellRentalUnit`).
- Deleting a Draft rental credit memo returns its periods to Pending (`deleteRentalCreditMemoReleasingPeriods`).
- Deleting a Draft contract hands its sales order lines back to the order (`deleteContractReleasingSalesOrderLines`).

## Domain terms

- Quote revision — a new `quote` row with the same `quoteId` and `revisionId` + 1. A purchase order is amended in place; a quote is not.
- `discountPercent` — a fraction from 0 to 1 on quote prices and contract lines (0.10 is 10%). Forms that show percent points divide by 100 first.
- Sales rule — an `enforcementRule` row with `family` `sales`. Storage rules share the table. An error blocks; a warning passes once acknowledged.
- RMA — a `salesReturnOrder`. Each line has a return type. A Return for Service or Return for Warranty line holds one unit and is never credited.
- Rental agreement — the company is the lessor. Each unit is a fleet fixed asset on its own `rentalAgreementLine`. Purchasing's lease is the other side: the company pays.
- Rental or Sale — a unit's `lessorClassification`, set when the agreement is activated. A Sale unit leaves the books at activation, not at delivery.
- Billing period — cut from the agreement's start date, whatever day the unit is delivered. A posted rental shipment only puts the unit On Rent.
- Contract — `billingBasis` Schedule is a service contract, billed on a planned invoice schedule. Project is a project contract, which bills project work. A line's position is invoiced minus recognized: above zero it is Deferred Revenue, below zero Contract Assets.

## Never

- Compute a price by hand. Use `resolvePrice` and `applyPriceRules`.
- Hand-roll a conversion. Use `convertQuoteToOrder` or `convertSalesRfqToQuote`.
- Delete a sales invoice or line that may carry Rental or contract lines with anything but `deleteSalesInvoiceReleasingRentals` and `deleteSalesInvoiceLineReleasingRentals`.
- End a Sale unit's rental early from app code. It is a manual journal.

## How it connects

- shared — `convertDocument` does every conversion; the sales rule reads live in `shared.service.ts`.

## Feature guides

- `apps/erp/app/modules/sales/docs/customer-supplier-database-schema.md`: Customer & Supplier Database Schema
- `apps/erp/app/modules/sales/docs/quote-discount-system.md`: Quote Discount & Pricing System
