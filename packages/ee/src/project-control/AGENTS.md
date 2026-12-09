# Project Control

## Rules no test proves yet

- `resumeWork` has no feature gate, so a company that lost the feature can still release a stopped project.
- The timesheet budget warning never throws (`timesheetBudgetWarning`, in the ERP and in `apps/mes/app/services/project-budget.server.ts`).

## Domain terms

- Degrade and lock — the budget checks and `getEarnedValue` return "ok" or `gated` without the feature; every write calls `requireEntitlement` first. The `.ee.tsx` UI shows a one-row upgrade (`UpgradeOverlayRow`).
- Budget control — None, Warn or Block, with `budgetTolerancePercent` as a fraction. The nearest budgeted element or ancestor decides; a budget of 0 is a budget. Burden is not counted.
- A timesheet is never refused for budget (DCAAM 7641.90). Block warns and notifies the project owner (`ProjectBudgetExceeded`).
- BAC — the work package's budget in the latest baseline of format 2 or later on or before the date. Without one, earned value asks for a baseline.
- Material point of measurement — Receipt or Issue. Issue holds back receipt-charged material until project stock is issued, first in first out.
- Stop-work order — On Hold with `stopWorkDate`. Only Resume clears it. Time dated on or after it is refused; fewer hours is a correction and is allowed. A PO line or a job is not refused.

## Never

- Read the budget with one RPC per project. The check reads every charged project in five grouped queries.
