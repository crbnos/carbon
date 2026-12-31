# Purchasing Module

Purchase orders, purchase requisitions, suppliers, supplier quotes, RFQs, supplier returns, purchasing planning, and the leases the company pays (ASC 842).

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/purchasing
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/purchasing
```

- Browser flows: `tests/e2e/purchasing/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- What a test can make and do (`order.receive()`, `receipt.post()`): `tests/e2e/records/purchasing/`. These are the module's verbs.
- Lease postings are tested with accounting and invoicing: `tests/integration/accounting/post-lease/`, `tests/integration/invoicing/`, `tests/integration/sql/lease-api-guards.test.sql`, and `packages/utils/src/lease-math.test.ts`.

## Rules no test proves yet

- Planning changes an order only while it is Draft or Planned (`applyPurchasingPlanningActions`, `updatePurchaseOrderLineSchedule`).
- Deleting a purchase invoice returns its lease payments to Pending (`deletePurchaseInvoiceReleasingLeases`).

## Where to start reading

- Before accounting activation, use `importOpeningPurchaseReceipts` for released orders with posted receipts. Use `inventory_importOpeningLayers` for serial and batch stock. Leave `createInventoryLayers` false when you import stock separately. Otherwise the receipt updates Average cost or records the Standard cost variance. See `tests/integration/platform/migration-http.test.ts`.
- Any edit of a released order: `amendPurchaseOrder` (`purchasing.service.ts`).
- May this order be received or invoiced: `purchaseOrderFundsGate` (`purchasing.service.ts`).
- Release and approval: `finalizePurchaseOrderAndNotify`, `decidePurchaseOrderApproval` (`purchasing.server.ts`).
- Planning's writes: `applyPurchasingPlanningActions` (`purchasing.service.ts`).
- Every lease lifecycle change: `postLeaseAction` (`purchasing.service.ts`).
- Outside processing prices: `priceOutsideProcessingLines` (`purchasing.utils.ts`), used by job release and by Reprice. One minimum for each process on an order: `repriceOutsideProcessingLines`; lines from one order to another: `movePurchaseOrderLines` (`purchasing.service.ts`). Where release and a move may put the lines: `outsideProcessingTargetRefusal` (`purchasing.models.ts`).

## Domain terms

- Purchase order (PO) — Draft → Planned → Needs Approval → To Review → To Receive → To Receive and Invoice → To Invoice → Completed, plus Rejected and Closed (`purchaseOrderStatusType`). "Partially Received" is a display chip, not a status.
- Released — To Receive, To Receive and Invoice, To Invoice or Completed (`PURCHASE_ORDER_RELEASED_STATUSES`). Only a released order takes receipts and invoices.
- Staging — Draft or Planned (`purchaseOrderStatus.sets.staging`): the supplier has not seen the order, so its outside processing lines may be repriced or moved.
- Planned, not Draft, is supply. MRP counts a Planned order's lines. A Draft order's lines are suggested again as a new order.
- Revision — an amendment of a released order, in place: the same row, with `revisionId` + 1. Receipts and invoices stay attached.
- Purchase requisition — a request for a part that waits in the buyers' queue: Open, then Dismissed by a buyer or Cancelled by its requester (`purchaseRequisitionStatus`). Ordered is not a status: an Open requisition is ordered while it points at a PO line.
- Supplier interaction — the container a supplier quote, its RFQs, POs and files live under.
- Conversion factor — inventory units per purchase unit, on each line. See `apps/erp/app/modules/purchasing/docs/purchasing-conversion-factors.md`.
- Supplier stage — an onboarding label. It gates nothing; `supplierStatus` drives approvals.
- Purchase return order — goods sent back to a supplier. Its credit is a Debit memo (DR AP / CR GRNI); a Credit memo would increase AP.
- Lease — the company is the lessee. Each leased asset is a `leaseLine` with its own payments, classification and schedule. A lease with no end date is always Short-Term.

## Never

- Change `purchaseOrder.status` directly. Use the operation for the transition (`finalizePurchaseOrderAndNotify`, `reopenPurchaseOrder`, `closePurchaseOrderAndApprovals`, `decidePurchaseOrderApproval`).
- Hand-roll a supplier quote to PO conversion. Use `convertSupplierQuoteToOrder`.
- Write `lease.status`, `leaseLine.status`, the classification or measurement columns, or `leaseScheduleLine` from app code.
- Delete a purchase invoice or line that may carry Lease lines with anything but the `*ReleasingLeases` functions.
- Write `unitPrice`, `totalAmount`, `shippingCost` or `taxAmount` on purchase lines: they are GENERATED. Write the `supplier*` columns and `exchangeRate`; the Insert type wrongly allows them.

## How it connects

- inventory — a receipt calls `purchaseOrderFundsGate` and restates the order's status from its lines.
- invoicing — purchase invoices call the same gate; Lease invoice lines are drafted by `createLeaseInvoices`.
- production — a job's outside processing raises a PO; the line keeps the job's id so the receipt's cost is the job's.
- accounting — the lease run posts `leaseScheduleLine` rows; see its `AGENTS.md` (Lessee leases).
- items — supplier parts and their prices live in the items module.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Planned orders: `packages/planning/docs/mrp-system.md` (Planned orders)

## Feature guides

- `apps/erp/app/modules/purchasing/docs/purchasing-conversion-factors.md`: Purchasing Conversion Factors
- `apps/erp/app/modules/sales/docs/customer-supplier-database-schema.md`: the supplier tables
