# Government Contracting

The accounting system a pre-award survey (SF 1408) checks: cost objectives,
unallowable cost, DCAA timekeeping, shop labor as certified time, dilution,
labor transfers, CLIN and ACRN funding, the DCAA reports and the R&D tax
reports. All of it is community code.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

List them before you change anything:

```bash
# Saving, submitting and closing time
cd e2e && pnpm exec vitest list database/people
# Posting time, allowability, R&D rows
cd e2e && pnpm exec vitest list database/projects/post-timesheet \
  database/projects/project-charge-allowability database/projects/rd-ledger-rows
# Shop labor under DCAA
cd e2e && pnpm exec vitest list database/production/post-production-event-project-event
# The pure rules: timekeeping, funding, R&D tax
cd packages/utils && pnpm exec vitest list src/timekeeping src/contract-funding src/rd-tax
```

- Reports, labor transfers, dilution: `apps/erp/app/modules/projects/` —
  `projects.labor-distribution.test.ts`, `projects.labor-transfer.test.ts`,
  `projects.rd-tax.test.ts`, `projects.report-permissions.test.ts`,
  `timesheet-posting-plan.test.ts`.
- Missing time in SQL: `e2e/database/sql/timesheet-missing-time.test.sql`.
- Payroll import: `e2e/database/platform/import-csv-payroll-total-import.test.ts`.
- Funding actions: `e2e/database/sales/post-customer-contract/contract-funding-actions.test.ts`.

Write a title as the rule, never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- DCAA mode does not turn on while a Released project has no cost objective,
  or without both certification texts (`dcaaTimekeepingRefusal`).
- In DCAA mode a labor transfer waits for another user's approval, even with
  approvals off (`createTimesheetCorrection`).
- An unallowable ledger row bills nothing (`buildContractBillableItem`, the
  Cost Plus generator).
- A funding action change rewrites the line's funded totals as their sum, on a
  Draft or Active contract only (`syncContractLineFunding`).
- Two posts of one production event cannot both insert its timesheet entry:
  the sync locks the event first (`syncShopTimesheet`).
- A correction that moves time to another project drops its job and operation
  (`createTimesheetCorrection`).

## Where to start reading

- Every timekeeping rule: `packages/utils/src/timekeeping.ts`. The ERP and the
  MES both go through the `save-timesheet-entry` and `submit-timesheet-week`
  postings, so the rules live in one place.
- A DCAA cell save: `checkDcaaEntry`; shop time: `loadShopLabor`,
  `syncShopTimesheet` (`production.service.ts`).
- Dilution and re-dilution: `planDilution`, `planRedilutionPostings`
  (`apps/erp/app/modules/projects/timesheet-posting-plan.ts`).
- Allowability at posting: `isUnallowableCharge`, `loadUnallowableAccountIds`.
- CLIN sections and ACRN allocation: `apps/erp/app/modules/sales/contract-clin.ts`,
  `packages/utils/src/contract-funding.ts`.
- R&D tax: `packages/utils/src/rd-tax.ts`, `getRdLedgerRows`, `resolveRdDefaults`.

## Domain terms

- **DCAA mode** — `companySettings.timekeepingControls = 'DCAA'`. Off by
  default; every timekeeping control waits for it. Unallowable cost, cost
  objectives, CLINs and funding actions work in both modes.
- **`useGovernmentContracting()`** — true only in DCAA mode. It hides fields
  and is display only; the plan feature does not decide it, the server gates stay.
- **Cost objective** — Direct, IR&D, B&P, Indirect or Commercial. An Expense
  project takes IR&D, B&P or Indirect.
- **Unallowable** — the account is not Allowable, or the element or an ancestor
  is unallowable. A line that names its own account reads that account too. The
  ledger keeps the flag; a reversal copies it.
- **Shop labor under DCAA** — shop time on a consume-to-project job is project
  labor, so it is certified time. The production event skips its Labor leg and
  keeps a Draft timesheet entry in step (`timesheetEntry.productionEventId`).
  `post-timesheet` later posts the cost with the entry's job. An event with no
  person or no labor category is refused.
- **Dilution** — an Exempt employee's DCAA week posts at
  `min(1, standardWeeklyHours ÷ week hours)`. It changes cost, never hours.
- **Labor transfer** — a correction onto another charge number or labor
  category. It rebooks at the original's undiluted booked rate.
- **Certification** — the latest `timesheetCertification` row of a week is
  current; the table has no unique key.
- **R&D tax** — the work location and research role are part of a timesheet
  cell's key, as `jobId` and `jobOperationId` are. A left-out field takes its
  default; an explicit null is none.

## Never

- Write `timesheetEntryRevision` or `timesheetCertification` from app code.
  Their policies refuse every write; only the postings write them, over Kysely.
- Add a timesheet cell field without adding it to `timesheetRowKey` and its MES
  copy in `apps/mes/app/services/projects.service.ts`.
- Gate the R&D tax fields or reports on DCAA mode.
- Count missing time outside `get_missing_timesheet_days`. The notice, the
  report and the close check all read it.

## How it connects

- **production** — `post-production-event` writes shop time to the timesheet.
- **people** — payroll totals (`payrollPeriodTotal`) feed labor distribution
  and R&D wages; the close check is `getTimesheetCloseReadiness`.
- **sales** — CLIN numbers and funding actions on billing lines
  (`apps/erp/app/modules/projects/docs/project-billing.md`); progress payments: `packages/ee/src/contract-financing/AGENTS.md`.
- **jobs** — `timesheetMissingTimeFunction`, woken by pg_cron only for a DCAA
  company (`.claude/rules/event-system.md`).
- **commercial layers** — burden: `packages/ee/src/indirect-rates/AGENTS.md`; budget control and
  stop work: `packages/ee/src/project-control/AGENTS.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
pnpm exec turbo run typecheck --filter=mes
```

## Design records

- `.ai/specs/implemented/2026-10-09-government-contracting.md` (Phases 5a, 5d)
- `.ai/specs/2026-10-21-project-contracts.md` (shop labor, section 10.6)
- `.ai/research/missing-time-report.md`
- Projects: `apps/erp/app/modules/projects/docs/projects-system.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/utils/src/timekeeping.ts`
- `packages/utils/src/contract-funding.ts`
- `packages/utils/src/rd-tax.ts`
- `e2e/database/people/save-timesheet-entry.test.ts`
- `e2e/database/people/submit-timesheet-week.test.ts`
- `apps/mes/app/routes/x+/timesheet.tsx`
- `apps/mes/app/components/Timesheet/**`
