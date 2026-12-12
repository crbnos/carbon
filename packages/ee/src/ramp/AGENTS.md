# Ramp Integration

Carbon is Ramp's accounting provider. Ramp's card spend, bills, bill payments, reimbursements and repayments come into Carbon's ledger. Carbon pushes its accounts, cost centers and projects so spend is coded in Ramp, and pushes purchase orders and draft bills back.

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/ee && pnpm exec vitest list src/ramp src/spend
cd packages/jobs && pnpm exec vitest list src/inngest/functions/integrations/ramp
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/integrations/ramp integration/accounting/post-charge
cd apps/erp && pnpm exec vitest list app/modules/accounting/accounting.post-charge
```

- The webhook route: the Ramp block of `tests/integration/integrations/webhooks.test.ts`.
- Charge integrity in SQL: `tests/integration/sql/ramp-charge-integrity.test.sql`. It runs in CI with the integration tests (`crbn test --integration`); its header has the command to run it alone.
- A charge void before the cutover: `tests/integration/accounting/activate-accounting/pre-cutover-voids.test.ts`.

## Rules no test proves yet

- A card merchant resolves to its mapped supplier, else an existing supplier of that name, else the one Card Merchant supplier. It never creates a supplier per merchant (`resolveMerchantSupplier`).
- A reimbursement's employee is the one whose email is the Ramp user's. None or several fail the item; it never creates an employee (`resolveReimbursementEmployee`).
- The repayment cursor moves only over covered work: a failed item holds it before its own `repaid_at` (`computeRepaymentCursor`).
- A cost-center line refuses to post when the company group has no active Cost Center dimension (`postCharge`).
- In push-only, a draft bill is coded with the seat holder's option ids, not Carbon's account ids (`codingIdentityIntegrationId`).
- Recording a failure never fails the family (`recordRampSyncFailures`).
- The supplier contact and location setting is turned on by a Ramp install and never turned off by an uninstall (`applyPartyContactRequirements`).

## Where to start reading

- Install and every settings save: `convergeRamp` (`hooks.server.ts`).
- The sync coordinator and its step order: `rampSyncFunction` (`packages/jobs/src/inngest/functions/integrations/ramp-sync.ts`).
- Coding and amounts off the wire: `codeSelections` (`packages/ee/src/ramp/lib/coding.ts`), `normalizeRampTransactionAmount` (`packages/ee/src/ramp/lib/money.ts`).
- The outbound push: `RampPurchaseOrderSyncer` (`packages/ee/src/ramp/entities/purchase-order.ts`), `RampBillSyncer` (`packages/ee/src/ramp/entities/bill.ts`); the Carbon half is in `packages/ee/src/spend/`.
- Payment requests to bills: the `ramp-payment-requests` step (`packages/ee/src/ramp/lib/payment-requests.ts`).
- Card posting: `postCharge`, `buildChargeJournal` (`apps/erp/app/modules/accounting/accounting.service.ts`).

## Domain terms

- Coding lives in Ramp — a person codes a transaction in Ramp against the accounts Carbon pushed. With Xero, QuickBooks and Rillet, Carbon codes.
- Environment — `credentials.environment`: `sandbox`, or production when absent. Fixed while installed.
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

- Retried rows, family failures, bill dates: the doc comments in `ramp-sync-shared.ts`.

## Never

- Delete a bill mapping to force a re-push. The draft survives, the create 409s, and the invoice can never sync again.
- Import `@carbon/env` in `packages/ee/src/ramp/lib/connection.ts`. It validates unrelated variables and breaks server-only tests.

## How it connects

- accounting — `postCharge` posts a charge; the ledger provider then gets it as a card-charge object.
- invoicing — the charge and reimbursement screens.
- purchasing — a supplier needs an emailable contact and an addressed location before release (`requireSupplierContactAndLocation`).
- @carbon/jobs — the inbound families and the sweep. The push runs on the shared event engine (`resolveSyncProvider`).
- settings — the Sync Activity tab (`producesSyncOperations`); mode-gated settings (`availableWhen`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=@carbon/jobs
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Spec: `.ai/specs/implemented/2026-09-19-ramp-integration.md`
- Reimbursements: `.ai/specs/implemented/2026-09-23-reimbursements-first-class.md`
- Sync engine: `packages/ee/src/accounting/docs/accounting-sync-handlers.md`
- Guides: `packages/ee/AGENTS.md`, `packages/jobs/AGENTS.md`, `apps/erp/app/modules/invoicing/AGENTS.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/ramp-integration.md`, which loads for those files and points here.
