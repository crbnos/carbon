# Project Billing

A project contract's Time & Materials, Cost Plus and Fixed Price lines bill a project's billing element and its subtree; the monthly revenue recognition run earns their revenue and relieves their Project WIP.

## The rules are the test titles

List them before you change anything:

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/sales/generate-contract-billable-items \
  integration/sales/post-customer-contract integration/invoicing/create-project-billing-invoices \
  integration/projects/project-revenue integration/inventory/post-shipment/customer-contract
# Pure rules: bill rates, funding, invoice lines
cd packages/utils && pnpm exec vitest list src/project-billing
# Percent Complete and Cost Plus pricing (commercial)
cd packages/ee && pnpm exec vitest list src/project-revenue
```

- `integration/projects/project-revenue` also lists `project-revenue-run.test.ts`. The ee tests sit in `tests/` because they call ERP postings, which `packages/ee` cannot import.
- T&M items at posting: `tests/integration/projects/project-posting.test.ts` (billable items), `tests/integration/production/post-production-event-project-event.test.ts`.
- Schedule math: `packages/database/src/contract-schedule.test.ts`.

## Rules no test proves yet

- Every revenue recognition run, from any caller, runs the commercial synthesizers first, then Right to Invoice, then the contract and service job synthesizers (`runRowSynthesizers`).
- Right to Invoice does not earn an item held for the funding limit (`synthesizeProjectRevenue`).
- The nightly job makes Cost Plus items and project invoices before the contract step, which ends a contract past its end date (`recurring-billing`).
- Billed and Written Off items are not edited (`updateProjectBillableItems`).
- Cost Plus and Percent Complete need `PROJECT_REVENUE`, in the routes and the operations (`projectRevenueRefusal`).
- A funding notice goes out once per funded cost, daily, to the sales person and the project owner (`checkContractFunding`).

## Where to start reading

- Bill rates, funding, invoice lines, holds: `packages/utils/src/project-billing.ts`.
- T&M items: `buildContractBillableItem`, `generateTimeAndMaterialsItems` (`apps/erp/app/modules/projects/projects.service.ts`).
- Cost Plus items and Percent Complete: `packages/ee/src/project-revenue/`.
- The run's community side: `progressLedgerRows`, `selectUnrelievedCost`, `writeCostRelief` (`apps/erp/app/modules/accounting/accounting.service.ts`).
- Confirm and amend checks: `checkBillingLines`, `billingBasisMismatch`.
- Delivery of a Fixed Price part: `splitBillingRowForDelivery` in `apps/erp/app/modules/sales/sales.service.ts`.

## Domain terms

- Billing line — a Time & Materials or Cost Plus line. It has no invoice schedule, rate 0, One-time revenue, a billing element and the base currency.
- Billing element — `projectElement.isBilling`. One per branch; a line bills its whole subtree.
- Project contract — `billingBasis = 'Project'`. A service contract (`Schedule`) takes only Fixed lines.
- Fixed Price — a project contract's Fixed line. It bills on its billing events, never through billable items.
- Billable item — `projectBillableItem` with `customerContractLineId`. A hold's reason is in `statusReason`.
- Funded amount and funded cost — `fundedAmount` stops billing; `fundedCost` (without the fee) is the base of the funding notice.
- Line owner of a ledger row — the line with the latest start on or before the row's date; a row before every start belongs to the earliest line. Billing, Percent Complete actuals and cost relief all read `progressLedgerRows`.
- Cost relief — a ledger row whose journal debit is on an Asset account other than inventory is relieved once, by the run or by the project's close. `projectCostRelief` holds exactly one of the schedule row or the close journal.
- Part CLINs — a project contract line may name a Part, built by a job on the line's task. The job bills through the billing element, not the job: T&M through items, Cost Plus through the generator, Fixed Price on its events. A Fixed Price delivery moves its share of the next Planned billing event to the delivery date. T&M and Cost Plus deliveries change no billing. A contract invoice line never ships stock (`isDirectItemLine`).

## Never

- Write a Cost Plus item outside `generateCostPlusItems`. Posting writes none.
- Expect a T&M item at posting for a row the job SQL wrote. The backfill gives it one at the next invoice run, or Generate Billable Items at once.
- Audit a table with `auditConfig` alone. `projectBillableItem` also needs `events: true` in `packages/database/src/event-system/attachments.ts`.
- Import ERP code from `packages/ee`. The ERP passes its writers in (`projectRevenueSynthesizers(projectRevenueWriters)`).
- Read every contract schedule row in the run's orphan cleanup or out-of-date check. `Cost Relief` and `Loss Provision` rows have no month row.

## How it connects

- projects — posting writes T&M items (`insertProjectLedgerRows`); a close relieves what no progress line owns (`apps/erp/app/modules/projects/docs/projects-system.md`, Project close).
- sales — contracts and their lifecycle: `apps/erp/app/modules/sales/AGENTS.md`.
- invoicing — `create-project-billing-invoices` is a recurring invoicing source; a void returns its items to Unbilled.
- accounting — the run, its journal and `contractLossProvisionAccount`.
- government contracting — funding actions and DCAA shop labor: `apps/erp/app/modules/projects/docs/government-contracting.md`; burden billing: `packages/ee/src/indirect-rates/AGENTS.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=@carbon/ee
```

## Design records

- `.ai/specs/implemented/2026-10-09-project-billing.md`
- `.ai/specs/implemented/2026-10-21-project-contracts.md` (Part CLINs, billing basis)
- Projects: `apps/erp/app/modules/projects/docs/projects-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/project-billing.md`, which loads for those files and points here.
