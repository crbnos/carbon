# Purchasing Module

## Rules no test proves yet

- Deleting a purchase invoice returns its lease payments to Pending (`deletePurchaseInvoiceReleasingLeases`).

## Domain terms

- Purchase order (PO) — Draft → Planned → Needs Approval → To Review → To Receive → To Receive and Invoice → To Invoice → Completed, plus Rejected and Closed (`purchaseOrderStatusType`). "Partially Received" is a display chip, not a status.
- Planned, not Draft, is supply. MRP counts a Planned order's lines. A Draft order's lines are suggested again as a new order.
- Revision — an amendment of a released order, in place: the same row, with `revisionId` + 1. Receipts and invoices stay attached.
- Supplier stage — an onboarding label. It gates nothing; `supplierStatus` drives approvals.
- Purchase return order — goods sent back to a supplier. Its credit is a Debit memo (DR AP / CR GRNI); a Credit memo would increase AP.
- Lease — the company is the lessee. Each leased asset is a `leaseLine` with its own payments, classification and schedule. A lease with no end date is always Short-Term.

## Never

- Hand-roll a supplier quote to PO conversion. Use `convertSupplierQuoteToOrder`.
- Delete a purchase invoice or line that may carry Lease lines with anything but the `*ReleasingLeases` functions.

## How it connects

- production — a job's outside processing raises a PO; the line keeps the job's id so the receipt's cost is the job's.

## Feature guides

- `apps/erp/app/modules/purchasing/docs/purchasing-conversion-factors.md`: Purchasing Conversion Factors
- `apps/erp/app/modules/sales/docs/customer-supplier-database-schema.md`: the supplier tables
