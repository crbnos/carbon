# Purchasing Module

Purchase orders, suppliers, supplier quotes, RFQs, supplier returns, purchasing
planning, and the leases the company pays (ASC 842).

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/purchasing
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/purchasing
```

- Browser flows: `e2e/ui/purchasing/`. They are run by hand, not in CI, so a
  rule proven only there can break unseen.
- What a test can make and do (`order.receive()`, `receipt.post()`):
  `e2e/ui/records/purchasing/`. These are the module's verbs.
- Lease postings are tested with accounting and invoicing:
  `e2e/database/accounting/post-lease/`, `e2e/database/invoicing/`,
  `e2e/database/sql/lease-api-guards.test.sql`, and
  `packages/utils/src/lease-math.test.ts`.

Write a title as the rule ("a line of another company is not found"), never as
the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- Planning changes an order only while it is Draft or Planned
  (`applyPurchasingPlanningActions`, `updatePurchaseOrderLineSchedule`).
- Deleting a purchase invoice returns its lease payments to Pending
  (`deletePurchaseInvoiceReleasingLeases`).

## Where to start reading

- Any edit of a released order: `amendPurchaseOrder`.
- May this order be received or invoiced: `purchaseOrderFundsGate`.
- Release and approval: `finalizePurchaseOrderAndNotify`,
  `decidePurchaseOrderApproval`.
- Planning's writes: `applyPurchasingPlanningActions`.
- Every lease lifecycle change: `postLeaseAction`.

## Domain terms

- **Purchase order (PO)** — Draft → Planned → Needs Approval → To Review → To
  Receive → To Receive and Invoice → To Invoice → Completed, plus Rejected and
  Closed (`purchaseOrderStatusType`). "Partially Received" is a display chip,
  not a status.
- **Released** — To Receive, To Receive and Invoice, To Invoice or Completed
  (`PURCHASE_ORDER_RELEASED_STATUSES`). Only a released order takes receipts
  and invoices.
- **Planned, not Draft, is supply.** MRP counts a Planned order's lines. A
  Draft order's lines are suggested again as a new order.
- **Revision** — an amendment of a released order, in place: the same row, with
  `revisionId` + 1. Receipts and invoices stay attached.
- **Supplier interaction** — the container a supplier quote, its RFQs, POs and
  files live under.
- **Conversion factor** — inventory units per purchase unit, on each line. See
  `apps/erp/app/modules/purchasing/docs/purchasing-conversion-factors.md`.
- **Supplier stage** — an onboarding label. It gates nothing; `supplierStatus`
  drives approvals.
- **Purchase return order** — goods sent back to a supplier. Its credit is a
  Debit memo (DR AP / CR GRNI); a Credit memo would increase AP.
- **Lease** — the company is the lessee. Each leased asset is a `leaseLine`
  with its own payments, classification and schedule. A lease with no end date
  is always Short-Term.

## Never

- Write `purchaseOrder.status` directly. Use the operation for the transition
  (`finalizePurchaseOrderAndNotify`, `reopenPurchaseOrder`,
  `closePurchaseOrderAndApprovals`, `decidePurchaseOrderApproval`).
- Hand-roll a supplier quote to PO conversion. Use `convertSupplierQuoteToOrder`.
- Write `lease.status`, `leaseLine.status`, the classification or measurement
  columns, or `leaseScheduleLine` from app code.
- Delete a purchase invoice or line that may carry Lease lines with anything
  but the `*ReleasingLeases` functions.
- Write `unitPrice`, `totalAmount`, `shippingCost` or `taxAmount` on purchase lines: they are GENERATED. Write the
  `supplier*` columns and `exchangeRate`; the Insert type wrongly allows them.

## How it connects

- **inventory** — a receipt calls `purchaseOrderFundsGate` and restates the
  order's status from its lines.
- **invoicing** — purchase invoices call the same gate; Lease invoice lines
  are drafted by `createLeaseInvoices`.
- **production** — a job's outside processing raises a PO; the line keeps the
  job's id so the receipt's cost is the job's.
- **accounting** — the lease run posts `leaseScheduleLine` rows; see its
  `AGENTS.md` (Lessee leases).
- **items** — supplier parts and their prices live in the items module.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Leases: `.ai/specs/2026-10-11-lessee-leases.md`
- Planned orders: `packages/planning/docs/mrp-system.md` (Planned orders)

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `apps/erp/app/modules/purchasing/docs/purchasing-conversion-factors.md`: Purchasing Conversion Factors
- `apps/erp/app/modules/sales/docs/customer-supplier-database-schema.md`: the supplier tables
