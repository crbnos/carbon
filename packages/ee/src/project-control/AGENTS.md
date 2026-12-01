# Project Control

Budget control, earned value, the ACWP export and stop-work orders. Commercial:
feature `GOVERNMENT_CONTRACTING`. The engine is `packages/ee/src/project-control/`.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

List them before you change anything:

```bash
# The engine: budget math, earned value, gating
cd packages/ee && pnpm exec vitest list src/project-control
# Budget check and ACWP export against a database
cd e2e && pnpm exec vitest list database/projects/project-control-budget
# Stop work and the delete refusal
cd apps/erp && pnpm exec vitest list app/modules/projects/projects.stop-work \
  app/modules/projects/projects.element-tree
```

- On Hold takes no new hours: `e2e/database/people/save-timesheet-entry.test.ts`.
- Browser flows: none. They are run by hand, so a rule proven only there can
  break unseen.

Write a title as the rule, never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A Closed period's earned value snapshot never changes, and a close waits for
  a snapshot in flight (`check_earned_value_period_open`).
- Close Earned Value runs only on a Locked period and replaces its rows
  (`closeEarnedValuePeriod`).
- Stop work needs a Released Direct project (`stopWork`).
- `resumeWork` has no feature gate, so a company that lost the feature can
  still release a stopped project.
- A technique is refused on an element that is not a work package
  (`updateElementEarnedValue`).
- The timesheet budget warning never throws (`timesheetBudgetWarning`, in the
  ERP and in `apps/mes/app/services/project-budget.server.ts`).

## Where to start reading

- May this charge go over budget: `checkBudgetAvailability`; the ERP call:
  `checkProjectBudget`.
- Time against budget: `checkTimesheetBudget`.
- Earned value: `getEarnedValue`, the pure math in
  `packages/ee/src/project-control/compute.ts`.
- ACWP and the material point: `loadAcwp`, `holdUntilIssued`.
- The period snapshot: `closeEarnedValuePeriod`.
- Stop work: `stopWork`, `stopWorkStatusRefusal`, `heldProjectRefusal`.

## Domain terms

- **Degrade and lock** — the budget checks and `getEarnedValue` return
  "ok" or `gated` without the feature; every write calls `requireEntitlement`
  first. The `.ee.tsx` UI shows a one-row upgrade (`UpgradeOverlayRow`).
- **Budget control** — None, Warn or Block, with `budgetTolerancePercent` as a
  fraction. The nearest budgeted element or ancestor decides; a budget of 0 is
  a budget. Burden is not counted.
- **Where the budget check runs** — a PO line save and PO finalize, Issue to
  Project, and a consume-to-project job's save. Block refuses; Warn saves and
  flashes the overrun.
- **A timesheet is never refused for budget** (DCAAM 7641.90). Block warns
  and notifies the project owner (`ProjectBudgetExceeded`).
- **Control account and work package** — a control account has
  `isControlAccount` and no technique. A work package is a chargeable element
  with a technique under a control account.
- **BAC** — the work package's budget in the latest baseline of format 2 or
  later on or before the date. Without one, earned value asks for a baseline.
- **Material point of measurement** — Receipt or Issue. Issue holds back
  receipt-charged material until project stock is issued, first in first out.
- **Stop-work order** — On Hold with `stopWorkDate`. Only Resume clears it.
  Time dated on or after it is refused; fewer hours is a correction and is
  allowed. A PO line or a job is not refused.

## Never

- Read the budget with one RPC per project. The check reads every charged
  project in five grouped queries.
- Refuse a timesheet save for budget.
- Change a project's status around a stop-work order. `updateProjectStatus`
  refuses it; use Resume.
- Delete an element that has an earned value snapshot. The snapshot keys have
  no ON DELETE action; `elementDeleteRefusal` says so first.

## How it connects

- **projects** — the baseline `schedule` gives BCWS; the ledger gives ACWP
  (`apps/erp/app/modules/projects/docs/projects-system.md`). Stop work sits in `updateProjectStatus`.
- **purchasing, production, inventory** — the routes under "Code outside this folder" call
  `checkProjectBudget`.
- **accounting** — the close task "Close earned value for the period"
  (`earned-value-closed`) and the ACWP export of a Closed period.
- **government contracting** — On Hold time refusals live in
  `packages/utils/src/timekeeping.ts` (`apps/erp/app/modules/projects/docs/government-contracting.md`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/ee
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- `.ai/specs/implemented/2026-10-09-government-contracting.md` (Phase 5c)
- Commercial code: `packages/ee/AGENTS.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/purchase-order+/$orderId.new.tsx`
- `apps/erp/app/routes/x+/purchase-order+/$orderId.$lineId.details.tsx`
- `apps/erp/app/routes/x+/purchase-order+/$orderId.finalize.tsx`
- `apps/erp/app/routes/x+/projects+/issue.tsx`
- `apps/erp/app/routes/x+/job+/new.tsx`
- `apps/erp/app/routes/x+/job+/$jobId.details.tsx`
- `apps/erp/app/modules/projects/ui/Costs/ProjectEarnedValue.ee.tsx`
