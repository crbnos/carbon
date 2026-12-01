# Service Jobs and Customer Returns

Depot and field service on one customer unit: its coverage, time cost, estimate,
invoice and revenue, the RMA lines that open and close it, the MES screens, My
Time and the dispatch grid.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

The module guide (`apps/erp/app/modules/service/AGENTS.md`) gives the list
commands and every test folder. Also:

```bash
# Locked statuses, coverage, My Time rows: shared with the MES
cd packages/utils && pnpm exec vitest list src/service-job
```

- The RMA's credit and replacement: `e2e/database/sales/sales-return-service-lines.test.ts`.
- The dispatch grid's drop rule: `apps/erp/app/components/ScheduleMatrix/schedule-matrix.test.ts`.
- The accounting sync of Service Revenue:
  `packages/ee/src/accounting/core/sales-document-components.test.ts`.

Write a title as the rule, never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here. The module guide lists more.

- An employee has one running clock (`CLOCK_ALREADY_RUNNING`, backed by the
  unique index `serviceJobTime_open_clock_key`).
- Send files the estimate PDF before it changes anything; a failed email keeps
  the send and returns a warning (`sendServiceJobEstimate`).
- A serial-tracked Service or Warranty line is not received without its serial
  (`postReceipt`).
- A unit ships back only when its job is in `SHIP_BACK_JOB_STATUSES` and its
  asset is At Depot (`shipServiceUnits`).
- A no-charge replacement needs a Warranty line whose job is Completed and not
  repairable (`replaceReturnedUnit`).
- My Time refuses a day with more than one entry on the job
  (`setServiceJobDayHours`).

## Where to start reading

- Coverage accounts and the time cost pairs:
  `apps/erp/app/modules/service/service-job-plan.ts`.
- What a job's invoice bills: `apps/erp/app/modules/service/service-job-invoice-plan.ts`.
- RMA in and out: `apps/erp/app/modules/inventory/receipt-service-return.ts`,
  `apps/erp/app/modules/inventory/shipment-service-return.ts`.
- The RMA status: `getSalesReturnOrderStatus` (`packages/utils/src/status.ts`),
  written by `refreshSalesReturnOrderStatus`.
- The MES side: `apps/mes/app/services/service.service.ts`.
- The month-end accrual and its invoice relief: `synthesizeServiceJobRevenue`,
  `planServiceJobRevenue`.

## Domain terms

- **Locked** — Completed, Invoiced and Cancelled (`SERVICE_JOB_LOCKED_STATUSES`).
  Child writes go through `editableServiceJob`, postings through
  `lockServiceJob`.
- **No WIP** — the customer owns the unit, so time and parts cost go straight
  to the coverage account.
- **Contract coverage** — posts like Billable but has no invoice action.
- **Time posting date** — an entry posts on its `entryDate`, or on the
  company's today when that period is Closed or Locked or the day is before
  the cutover. An entry posted before the cutover cannot change.
- **Revenue** — a Billable job earns over time (ASC 606). Each Revenue
  Recognition run accrues earned to date less unbilled accruals, Dr
  `contractAssetAccount` / Cr `serviceRevenueAccount`. The invoice clears the
  accrual first as a "Contract Assets" leg and credits the rest to Service
  Revenue. That leg is unclassified for accounting sync
  (`classifyAccountingPostingRole`), so the provider books the whole line as
  revenue. Warranty and Contract jobs never earn revenue.
- **Itemless Service line** — the labor and fixed price lines of a job's
  invoice are `'Service'` lines with no item. Old `'Labor'` lines post the same.
- **Serial at the depot** — Available, with no ledger stock. On-hand skips it;
  a list that reads status alone still shows it.
- **Customer asset status** — In Service, At Depot (received for service) or
  Returned (scrapped, or its sales shipment voided).
- **Resolved RMA line** — received, and a stock line has a disposition, or a
  service line's job is done and its unit shipped back, scrapped or replaced.

## Never

- Set an RMA's status in a posting. Call `refreshSalesReturnOrderStatus`
  inside the transaction that changed an input.
- Write the `'Labor'` invoice line type.
- Build a people × days drag grid on its own `DndContext`. Use `ScheduleMatrixDnd`
  and `resolveMatrixDrop` (`apps/erp/app/components/ScheduleMatrix/`).
- Rely on `changeReturnLineToService` being atomic: it changes the coverage,
  then the line, in two steps.
- Write from an MES or My Time route on the service role without the route's
  own `companyId` check.

## How it connects

- **resources** — the time posting copies maintenance labor
  (`postMaintenanceEvent`, `diffLaborGroups`).
- **accounting sync** — `packages/ee/src/accounting/docs/accounting-sync-handlers.md` (Service Revenue).
- **production** — the People matrix shares `ScheduleMatrix`.
- **projects** — My Time shows service rows; they never enter submit, approval
  or DCAA.
- **datasets** — each seeds labor rates, five jobs and an RMA:
  `packages/database/src/datasets/docs/onboarding-company-templates.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=mes
```

## Design records

- Module guide: `apps/erp/app/modules/service/AGENTS.md`
- `.ai/specs/2026-10-22-service-jobs-and-returns.md`
- `.ai/specs/2026-10-31-service-labor-rates-and-time-posting.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/service-job+/**`
- `apps/erp/app/routes/x+/service-jobs+/**`
- `apps/mes/app/routes/x+/service*`
- `apps/mes/app/services/service.service.ts`
- `apps/erp/app/modules/inventory/receipt-service-return.ts`
- `apps/erp/app/modules/inventory/shipment-service-return.ts`
