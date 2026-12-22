# Ramp beside another accounting system

The `push-only` install: QuickBooks, Xero or another system holds Ramp's accounting connection and books the spend. Carbon brings in what it needs for its own orders: their bills, what was paid, the receipts of card charges matched to them, and vendors. Every pull here is a switch, read by `readRampSyncGate`. Bill payments (`pullBills`, shown as "Bill payments") reads as on while nothing is stored; the others read as off until someone turns them on.

## The rules are the test titles

```bash
cd packages/ee && pnpm exec vitest list src/ramp/lib/__tests__/order-bills src/ramp/lib/__tests__/vendors src/ramp/lib/connection-status src/accounting/core/bill-adjustment src/accounting/providers/quickbooks-online/entities/__tests__/bill-adjustment
cd packages/ee && pnpm exec vitest list src/ramp/lib/__tests__/receipts src/ramp/scopes
cd packages/jobs && pnpm exec vitest list src/inngest/functions/integrations/ramp-sync-paid-bills src/inngest/functions/integrations/ramp-sync-policy
cd tests && pnpm exec vitest list integration/integrations/ramp-sync-order-bills integration/integrations/ramp-sync-paid-bills integration/integrations/ramp-sync-vendors integration/integrations/ramp-sync-card-receipts integration/integrations/accounting-sync/qbo-bill-adjustment
```

## Where to start reading

- Bills for Carbon's orders: `syncRampOrderBills` (`ramp-sync-order-bills.ts` in `packages/jobs/src/inngest/functions/integrations/`). Hand links and the adjustments it sends again: `ramp-sync-order-bill-adjustments.ts`.
- Which bill an invoice stands for: `packages/ee/src/ramp/lib/order-bills.ts`.
- Payments of every paid bill, and their reversal: `readPaidRampBills`, which settles reversals with `StandingPayments` and `paymentVerdict` (`ramp-sync-paid-bills.ts`).
- Vendors to suppliers: `syncRampVendors` (`ramp-sync-vendors.ts`), decided by `decideRampVendorSupplier`.
- Card receipts to an order's files: `syncRampOrderCardReceipts` (`ramp-sync-card-receipts.ts`), named by `rampReceiptFileName`. Downloads and storage shared with bill files: `ramp-sync-files.ts`.
- The journal for the difference: `buildBillAdjustmentLines`, sent by `QboBillAdjustments` (`packages/ee/src/accounting/providers/quickbooks-online/entities/bill-adjustment.ts`). Which journals go out: `loadExternalBillJournalIds` (`packages/ee/src/accounting/core/bill-adjustment.ts`).

## Domain terms

- Order bill — an approved bill matched to a Carbon purchase order. It becomes a posted invoice; every other bill is the other system's alone. There is no ready-to-sync queue to drain and nothing to confirm, so each run compares every bill with the fingerprint on its mapping (`importedBill`) and voids the invoice of one that changed or went away. The voided invoice keeps its mapping as `voidedBill`. Its files go to the invoice's interaction folder, which the Files card lists (`attachBillDocuments`).
- Bill adjustment — Ramp books the bill in the accounting system, so Carbon's invoice journal stays home (`FAMILY_OFF`). With `pushBillAdjustments` on, what the two bookings differ by goes out as a journal with no payables line. QuickBooks only (`BILL_ADJUSTMENT_PROVIDERS`). The switch travels as `adjustedLedgerFamilies` (`resolveRampCapabilities`). Turned off, it stops new adjustments, but the void of a bill whose adjustment went out still takes that adjustment back.
- Foreign bill — Ramp converts it at a rate it does not pass on, so only the bill in the accounting system says what was booked. Its adjustment waits (`DEPENDENCY_FAILED`) until Ramp reports the bill's id there (`remote_id`), reads it (`getBookedForeignBill`), and keeps the amounts on the mapping (`booked`) for the void. `sendWaitingBillAdjustments` releases the ones that waited. A bill QuickBooks holds in its own currency must match Ramp's coding exactly, at the base currency's decimal places. One whose tax sits outside its lines waits for a person to enter the adjustment.
- Payee — a Ramp vendor with a `vendor_type` (`isRampPayee`). A card merchant alone has none and never becomes a supplier.
- Card receipt — a file on a card charge a person matched to a Carbon order in Ramp. It goes to the order's interaction folder, beside its bills' files, with a mapping (`RAMP_CARD_RECEIPT_ENTITY`) that keeps it from being stored twice. Carbon books nothing for the charge: the other system has it from Ramp. A Ramp order lists its charges (`transaction_ids`). Its scope, `receipts:read`, is asked for and required only while the switch is on (`RAMP_SWITCH_SCOPES`, the mode's `settingScopes`), so turning the switch on takes a reconnect.
- Vendor link — the other system's vendor id on a Ramp vendor. Ramp does not set it on vendors it had before the two were connected, and refuses their bills. `syncRampVendors` sets it from Carbon's own mapping (`linkAccountingVendor`), never to a vendor another Ramp vendor has.
- Paid outside Ramp — a bill a person marked as paid (`isPaidOutsideRamp`). Ramp names no account, so a row asks for the payment in Carbon and clears once the invoice is paid.
- Bill payment accounts — `billPaymentBankAccountId` and `billPaymentCardAccountId`. While one is not set, payments come out of the provider-mode account it falls back to (`rampBillPaymentAccounts`), which an install that changed mode still stores. The settings form shows the account in use (`rampBillPaymentAccountsShown`), and saving one blank clears its fallback too (`rampBillPaymentFallbacksCleared`).
- Payment day — Ramp posts a bank payment to the other system on the day it completed, so Carbon books it on the company's business day of the bill's `paid_at`, not the day it started (`rampBooksPaymentsOnCompletion`, `rampBillPaymentDay`). A card-paid bill and provider mode keep the start day.
- Coding ids — accounts and vendors on these records are the other system's ids. Carbon reads them through its own mappings for that system, only when that system is Carbon's accounting integration (`rampAccountingIntegration`). An install that has not stored the holder's name keeps reading them.

## Ramp API facts (live-verified on a sandbox beside QuickBooks)

- `GET /bills` filters `approval_status`, `from_created_at` (order bills), `payment_status` and `from_paid_at` (paid bills). The two dates take a full timestamp; a date alone is a 422.
- A deleted bill drops out of `GET /bills`. `GET /bills/{id}` still answers 200, with `approval_status` `TERMINATED` and `payment.id` null (`REFUSED_APPROVALS`). A 404 means an id Ramp never had.
- A bill carries `vendor` as `{ id, name, type, remote_id, remote_name, remote_code }`.
- A line of `line_items` carries `purchase_order_line_item_id` and no `quantity`.
- `GET /vendors/{id}/contacts` lists a vendor's contacts, each with `email`, `first_name`, `last_name`, `phone` and `is_default`.
- An accounting account's `gl_account_category_info.id` names Ramp's account field: `QuickbooksCategory` beside QuickBooks.
- A bill paid by hand has `payment.payment_method` `PAID_MANUALLY`.
- A bank payment's `effective_date` is the day Ramp started it; the bill's `paid_at` is the instant it completed, and the day QuickBooks shows.

## Ramp API reads not verified live

Taken from Ramp's docs or unseen on the sandbox.

- `inventory_line_items`: every sandbox bill had the key and no lines, so the shape of its lines and of a `quantity` is unknown. A `quantity` is read only when it is a number.
- A Ramp order's `transaction_ids` leaves out the charges that paid one of its bills (Ramp's API reference), so a card-paid bill's receipt does not come twice.
- A card charge can be matched to an order Carbon created (`creation_source` `DEVELOPER_API`). Ramp's help limits matching to orders "created in Ramp and approved". Live, only an order made in Ramp was seen with `transaction_ids`.

## Never

- Confirm anything to Ramp in this mode. Its queues belong to the system that holds the connection.
- Create a supplier when several match. Nothing waits on a vendor coming in, so a person decides.
