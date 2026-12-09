# Ramp Integration

## The rules are the test titles

- Charge integrity in SQL: `tests/integration/sql/ramp-charge-integrity.test.sql`. It is run by hand with psql; its header has the command.

## Rules no test proves yet

- A card merchant resolves to its mapped supplier, else an existing supplier of that name, else the one Card Merchant supplier. It never creates a supplier per merchant (`resolveMerchantSupplier`).
- A reimbursement's employee is the one whose email is the Ramp user's. None or several fail the item; it never creates an employee (`resolveReimbursementEmployee`).
- The repayment cursor moves only over covered work: a failed item holds it before its own `repaid_at` (`computeRepaymentCursor`).
- A cost-center line refuses to post when the company group has no active Cost Center dimension (`postCharge`).
- The supplier contact and location setting is turned on by a Ramp install and never turned off by an uninstall (`applyPartyContactRequirements`).

## Domain terms

- Coding lives in Ramp — a person codes a transaction in Ramp against the accounts Carbon pushed. With Xero, QuickBooks and Rillet, Carbon codes.
- Install mode — `provider` takes Ramp's one accounting seat. `push-only` leaves the seat to another system and pulls only bill payments. The mode decides the OAuth scopes, so it is chosen before consent. `RAMP_MODE_PROFILES` is the ceiling; a settings toggle only narrows it.
- `rampOwnsCodingSurface` — the gate on every `accounting:write` call. Ramp has no token revocation endpoint, so a push-only install may still hold that scope from an earlier grant.
- Request bill — since 2026-11-23 every new Ramp bill comes from a payment request, and its `remote_id` is the request's `preq_` id. The whole-invoice push is left only for invoices already mapped. A paid amount unlike the request's is recorded, and written to Sync Activity as a Warning.
- Spend vendor — the `vendor_id` on a pushed order or bill is a Ramp spend vendor (`POST /vendors`), not an accounting vendor.
- Latency and correctness — a webhook only nudges `ramp-sync`; the hourly `ramp-sweep` is the guarantee.

### Ramp API facts (live-verified)

- A transaction's `amount` is deprecated and a major-unit decimal. Read `entity_amount`, signed integer minor units. A reimbursement's top-level `amount` is the same, and is never a fallback.
- Coding is on `line_items[].accounting_field_selections[]`, typed at `category_info.type`. A custom field's selections come back typed `OTHER`, so Carbon's fields are matched by `category_info.external_id`.
- Line amounts are in the merchant's currency, the header in the settlement currency (`scaleLinesToTotal`).
- `POST /accounting/connection` returns the incumbent when the seat is taken. `DELETE` leaves an `unlinked` row that keeps the provider's name (`isConnectionLinked`). Ramp does not rotate the refresh token.
- `POST /accounting/field-options` is all-or-nothing and refuses an existing option. So options converge by diff and are hidden, never deleted.
- A GL account item that carries `visible` fails the whole batch (422).
- A spend vendor needs `business_vendor_contacts` (one object) with an email, a `country`, and a `state` when the country is US.
- Ramp rewrites `purchase_order_number` (`PO000004` becomes `4`), so `external_id` is the identity and `toRampPurchaseOrderNumber` appends `-1`. `vendor_id` is create-only. Archiving deletes the order from every read and frees its number.
- Carbon pushes a draft bill and never submits it: submit needs Ramp bill-pay setup (400 `BILL_PAY_7145`). `remote_id` is the invoice id; adding `enable_accounting_sync: false` beside it is a 422. A second create with that `remote_id` is a 409 (`DEVELOPER_7153`). A draft has no delete endpoint, so Ramp owns the bill after handoff.
- The confirm (`POST /accounting/syncs`) refuses an empty list: omit it. A failure item is `{ id, error: { message } }`.
- The webhook signing encoding is undocumented; the verifier takes base64 or hex. A challenge is answered only from a signed body.

### Sync Activity

Each inbound family records a `Warning` row on the shared `accountingSyncOperation` ledger for each failed or skipped item, and deletes it when the item later syncs (`clearResolvedSyncOperations`). A synced item writes no row: the Sync Activity tab is an inbox of what did not come through, and why. The inbound families do not use the ledger's enqueue and drain.

## Never

- Delete a bill mapping to force a re-push. The draft survives, the create 409s, and the invoice can never sync again.
- Import `@carbon/env` in `packages/ee/src/ramp/lib/connection.ts`. It validates unrelated variables and breaks server-only tests.

## How it connects

- purchasing — a supplier needs an emailable contact and an addressed location before release (`requireSupplierContactAndLocation`).
