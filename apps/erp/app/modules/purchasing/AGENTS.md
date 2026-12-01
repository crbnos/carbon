# Purchasing Module

Purchase orders, suppliers, supplier quotes, RFQs, supplier returns, purchasing
planning, and the leases the company pays (ASC 842).

This file is a map. The rule for each behaviour is in the doc comment on the
function named here, and the proof is in the test named beside it. If this file
and the code disagree, the code is right: fix this file.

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
  `.claude/rules/purchasing-conversion-factors.md`.
- **Supplier stage** — an onboarding label. It gates nothing; `supplierStatus`
  drives approvals.
- **Purchase return order** — goods sent back to a supplier. Its credit is a
  Debit memo (DR AP / CR GRNI); a Credit memo would increase AP.
- **Lease** — the company is the lessee. Each leased asset is a `leaseLine`
  with its own payments, classification and schedule. A lease with no end date
  is always Short-Term.

## Invariants, and where each is proven

| Rule | Read | Proof |
|---|---|---|
| A receipt or invoice is refused unless the order is released and within its approved amount | `purchaseOrderFundsGate` | `e2e/database/purchasing/purchase-order-approval-enforcement.test.ts` |
| Every edit of a released order goes through one function, under one lock per order; an edit that raises the total past the approved amount sends the order back to approval | `amendPurchaseOrder`, `withPurchaseOrderEditLock`, `settlePurchaseOrderAmendment` | `purchasing.approval.test.ts` |
| Rejecting such an edit restores the last approved version | `restorePurchaseOrderVersion`, `planPurchaseOrderRestore` | `purchasing.approval.test.ts` |
| A manual line change on a planning-made order removes its approval bypass | `clearPlanningOrigin` | `e2e/database/purchasing/purchasing-guards.test.ts` |
| A line is never lowered below what was received or invoiced, and a released order's line is never deleted | `purchaseOrderLineAmendRefusal`, `purchaseOrderLineDeleteRefusal` | `purchasing.approval.test.ts` |
| Stop Receiving works on a released order only | `shortClosePurchaseOrderLine` | `e2e/database/purchasing/purchase-order-short-close.test.ts` |
| A changed order date moves only the lines still on the old date | `cascadePurchaseOrderDateToLines` | `e2e/database/purchasing/purchase-order-line-dates.test.ts` |
| Received and invoiced counters are written relative to the stored value | `updatePurchaseOrderLineRestatingCompletion` | `e2e/database/purchasing/order-line-counters-concurrency.test.ts` |
| Finalize is the only way a PO, supplier quote or RFQ is released | `finalizePurchaseOrderAndNotify`, `finalizeSupplierQuote`, `finalizePurchasingRfq` | `e2e/database/purchasing/purchasing-finalize.test.ts` |
| A planning quantity change keeps what was already received | `planningQuantityChange` | `purchasing.apply-purchasing-planning-actions.test.ts` |
| Planning raises one PO per supplier per week | `findPlanningPurchaseOrder` | `purchasing.planning-purchase-order.test.ts` |
| A new PO takes the supplier's default contact and location | `defaultPurchaseOrderSupplierParty` | `purchasing.supplier-party.test.ts` |
| Request Quote makes one Draft RFQ per set of suppliers | `requestQuoteFromItem` | `e2e/database/purchasing/request-quote.test.ts` |
| A lease's status, classification, measurement and schedule change only through the lease posting | `postLeaseAction` | `e2e/database/accounting/post-lease/post-lease.test.ts` |
| Past Draft, the API can write only a lease's name, notes, owner and notice date | trigger `lease_api_write_guard` | `e2e/database/sql/lease-api-guards.test.sql` |
| A Draft lease's term or asset is written together with its payment rows | `updateDraftLease`, `saveDraftLeaseLine` | `e2e/database/accounting/post-lease/draft-lease-writes.test.ts` |
| Lease arithmetic (payments, present value, schedule, remeasurement) | `packages/utils/src/lease-math.ts` | `packages/utils/src/lease-math.test.ts` |

The purchase order flow in the browser: `e2e/ui/purchasing/purchase-order.e2e.ts`.

Rules the code states that no test proves yet. Add the test before you rely on one:

- Planning changes an order only while it is Draft or Planned
  (`applyPurchasingPlanningActions`, `updatePurchaseOrderLineSchedule`).
- Deleting a purchase invoice returns its lease payments to Pending
  (`deletePurchaseInvoiceReleasingLeases`).

## Never

- Write `purchaseOrder.status` directly. Use the operation for the transition
  (`finalizePurchaseOrderAndNotify`, `reopenPurchaseOrder`,
  `closePurchaseOrderAndApprovals`, `decidePurchaseOrderApproval`).
- Hand-roll a supplier quote to PO conversion. Use `convertSupplierQuoteToOrder`.
- Write `lease.status`, `leaseLine.status`, the classification or measurement
  columns, or `leaseScheduleLine` from app code.
- Delete a purchase invoice or line that may carry Lease lines with anything
  but the `*ReleasingLeases` functions.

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

## Commands

```bash
pnpm exec turbo run typecheck --filter=erp
cd apps/erp && pnpm exec vitest run app/modules/purchasing
```

## Design records

- Leases: `.ai/specs/2026-10-11-lessee-leases.md`
- Planned orders: `.claude/rules/mrp-system.md` (Planned orders)
