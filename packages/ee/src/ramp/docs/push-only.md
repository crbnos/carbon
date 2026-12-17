# Ramp beside another accounting system

The `push-only` install: QuickBooks, Xero or another system holds Ramp's accounting connection and books the spend. Carbon brings in what it needs for its own orders. Every pull here except bill payments is a switch that is off until someone turns it on; an install with no stored value reads as off (`readRampSyncGate`).

## The rules are the test titles

```bash
cd packages/ee && pnpm exec vitest list src/ramp/lib/__tests__/order-bills src/ramp/lib/__tests__/vendors src/accounting/core/bill-adjustment
cd tests && pnpm exec vitest list integration/integrations/ramp-sync-order-bills integration/integrations/ramp-sync-paid-bills integration/integrations/ramp-sync-vendors integration/integrations/accounting-sync/qbo-bill-adjustment
```

## Where to start reading

- Bills for Carbon's orders: `syncRampOrderBills` (`ramp-sync-order-bills.ts` in `packages/jobs/src/inngest/functions/integrations/`).
- Which bill an invoice stands for: `packages/ee/src/ramp/lib/order-bills.ts`.
- Payments of every paid bill, and their reversal: `StandingPayments`, `voidReversedRampPayments` (`ramp-sync-paid-bills.ts`).
- Vendors to suppliers: `syncRampVendors` (`ramp-sync-vendors.ts`), decided by `decideRampVendorSupplier`.
- The journal for the difference: `buildBillAdjustmentLines`, sent by `QboJournalEntrySyncer`.

## Domain terms

- Order bill — an approved bill matched to a Carbon purchase order. It becomes a posted invoice; every other bill is the other system's alone. There is no ready-to-sync queue to drain and nothing to confirm, so each run compares every bill with the fingerprint on its mapping (`importedBill`) and voids the invoice of one that changed or went away. The voided invoice keeps its mapping as `voidedBill`. Its files go to the invoice's interaction folder, which the Files card lists (`attachBillDocuments`).
- Bill adjustment — Ramp books the bill in the accounting system, so Carbon's invoice journal stays home (`FAMILY_OFF`). With `pushBillAdjustments` on, what the two bookings differ by goes out as a journal with no payables line. QuickBooks only (`BILL_ADJUSTMENT_PROVIDERS`). The switch travels as `adjustedLedgerFamilies` (`resolveRampCapabilities`).
- Foreign bill — Ramp converts it at a rate it does not pass on, so only the bill in the accounting system says what was booked. Its adjustment waits (`DEPENDENCY_FAILED`) until Ramp reports the bill's id there (`remote_id`), reads it (`getBookedForeignBill`), and keeps the amounts on the mapping (`booked`) for the void. `sendWaitingBillAdjustments` releases the ones that waited.
- Payee — a Ramp vendor with a `vendor_type` (`isRampPayee`). A card merchant alone has none and never becomes a supplier.
- Vendor link — the other system's vendor id on a Ramp vendor. Ramp does not set it on vendors it had before the two were connected, and refuses their bills. `syncRampVendors` sets it from Carbon's own mapping (`linkAccountingVendor`), never to a vendor another Ramp vendor has.
- Paid outside Ramp — a bill a person marked as paid (`isPaidOutsideRamp`). Ramp names no account, so a row asks for the payment in Carbon and clears once the invoice is paid.
- Coding ids — accounts and vendors on these records are the other system's ids. Carbon reads them through its own mappings for that system.

## Never

- Confirm anything to Ramp in this mode. Its queues belong to the system that holds the connection.
- Create a supplier when several match. Nothing waits on a vendor coming in, so a person decides.
