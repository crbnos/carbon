# Contract financing (progress payments and PBP)

Customary progress payments (FAR 32.5, SF 1443) and performance-based payments (FAR 32.10) on a customer
contract, and how the government's payment is held and liquidated.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

```bash
# The pure engine: SF 1443 lines, loss ratio, rates, liquidation, PBP requests
cd packages/ee && pnpm exec vitest list src/contract-financing
# Which invoices a contract deposit may pay
cd packages/utils && pnpm exec vitest list src/payment-funding.test.ts
```

- No database test covers the request lifecycle, the payment link or the contract deposit scope.
  `e2e/database/invoicing/post-payment/post-payment-deposit-scope.test.ts` proves the rental agreement scope
  only.

Write a title as the rule ("bills a Cumulative event only after every earlier event"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- A contract has at most one Draft request (`createFinancingRequest`).
- Submit takes the contract's next number; a Withdrawn request keeps its number; withdrawing a Draft deletes it
  (`submitFinancingRequest`, `withdrawFinancingRequest`).
- An override is allowed on a Draft only, on the lines in `SF1443_OVERRIDABLE_LINES` (`overrideRequestLine`).
- Posting a payment marks the Approved requests it receives as Paid (`markFinancingRequestsPaid`).
- A delivery invoice of the contract's own sales order bills the contract (`loadSalesInvoiceDocumentIds`).
- A new contract deposit needs a Draft or Active contract of the payment's customer (`checkDepositDocument`).

## Where to start reading

- The SF 1443 and PBP arithmetic: `computeSf1443`, `buildPbpRequest` (`packages/ee/src/contract-financing/compute.ts`).
- What a request is computed from: `loadSf1443Inputs`.
- The request lifecycle: `createFinancingRequest` to `withdrawFinancingRequest` in
  `packages/ee/src/contract-financing/service.server.ts`.
- Which invoices belong to a contract: `loadContractInvoiceIds` (`packages/database/src/deposit-scope.ts`).
- The payment side: `linkFinancingPayment` and `markFinancingRequestsPaid` calls in
  `apps/erp/app/modules/invoicing/invoicing.server.ts`.
- The invoice page's expected liquidation: `getExpectedLiquidation`.

## Domain terms

- **Feature** — `GOVERNMENT_CONTRACTING`. Authoring calls `requireEntitlement`; the readers do not;
  `getExpectedLiquidation` degrades to null. A gated company sees `UpgradeOverlaySection`. The contract shows
  the Financing tab when `useGovernmentContracting()` is true.
- **Client-safe split** — `@carbon/ee/contract-financing` holds the pure engine, validators and row types;
  `@carbon/ee/contract-financing.server` holds the authoring and the readers.
- **Request** — Draft → Submitted → Approved → Paid, or Withdrawn from Submitted. A Draft has no number.
- **Computed and overridden lines** — `lines` holds the computed SF 1443 lines; `overrides` holds the value,
  reason, user and time per line; `requestedAmount` is line 26 with the overrides applied.
- **Line 11** — allowable project ledger cost, burden included, of the contract's projects through the
  costs-through date. Line 12a adds the unallowable cost.
- **PBP request** — bills complete events no live request billed. Its amount never comes from the ledger;
  incurred cost is information only.
- **Contract deposit** — the government's payment is a customer deposit with `payment.customerContractId`, the
  third deposit scope beside the sales order and the rental agreement. It posts to the prepayment account like
  any deposit.
- **Liquidation** — the deposit applied to a delivery invoice. The invoice stays gross; the invoice page shows
  the expected liquidation.

## Never

- Import `@carbon/ee/contract-financing.server` from a client module, or derive the client-safe types from it.
- Change which invoices belong to a contract (the header, a line, or a line of the contract's own sales order)
  in one place only. `packages/database/src/deposit-scope.ts` has it, and `getOpenInvoicesForParty`
  (`invoicing.service.ts`) holds its own copy: change both, or funding and the payment picker disagree.
- Put a number on a Draft request. A null number means Draft.

## How it connects

- **sales** — the contract and its sales order own the financing; the UI is in `ContractFinancing.ee.tsx`
  and `ContractFinancingRequest.ee.tsx`.
- **invoicing** — Record Payment opens a new payment with the contract and the request; the payment's
  post marks the request Paid.
- **projects** — line 11 reads the project ledger of the contract's projects, burden included.
- **documents** — `ContractFinancingRequestPDF` prints the request. There is no EDI export.

Open gaps: the sales invoice PDF does not print the expected liquidation, the payment form does not prefill the
deposit credit with it, and the demo datasets seed no financing.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- Spec: `.ai/specs/2026-10-12-wbs-interop-and-contract-financing.md` (Phase B)
- Research: `.ai/research/wbs-interop-and-contract-financing.md` (SF 1443 lines)
- Projects, cost objectives, unallowable cost: `apps/erp/app/modules/projects/docs/government-contracting.md`
- Contracts: `apps/erp/app/modules/sales/AGENTS.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/contract+/$id.financing*.tsx`
- `apps/erp/app/modules/sales/ui/Contracts/ContractFinancing*.ee.tsx`
- `apps/erp/app/routes/file+/contract+/financing.*`
- `packages/database/src/deposit-scope.ts`
- `packages/utils/src/payment-funding.ts`
