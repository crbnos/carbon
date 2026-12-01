# Projects

How project cost posts, moves and is relieved: cost treatment, the project ledger,
charge gates, consume-to-project jobs, project stock, planning groups and pegs,
timesheets, capital projects, close, and the plan layer.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

List them before you change anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/projects
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/projects
# Pegging (commercial)
cd packages/ee && pnpm exec vitest list src/pegging
```

The module guide names the timesheet, receipt, billing and peg tests that live
in other folders. These are not named there:

- Consume-to-project jobs: `e2e/database/inventory/issue/project-issue.test.ts`,
  `e2e/database/production/post-production-event-project-event.test.ts`.
- Project stock in other documents: `e2e/database/inventory/post-picking/`,
  `e2e/database/inventory/post-shipment/project-stock-shipment.test.ts`,
  `e2e/database/inventory/inventory-count-project-stock.test.ts`,
  `e2e/database/sql/backflush-project-stripe.test.sql`.
- The accounting cutover: `e2e/database/accounting/activate-accounting/`
  (`project-stripes`, `project-wip`, `project-recost`).

Write a title as the rule, never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here. The module guide lists more.

- A failed job deletes the plan line made for it (`createProjectJob`).
- A plan line's job links to a part CLIN only when exactly one live line
  matches (`findPartContractLine`).
- A relocation pair writes no billable item (`buildContractBillableItem`).
- A close takes the revenue run's lock, so a row is never relieved twice
  (`relieveProjectWipAtClose`, `lockProjectRevenue`).
- A planning group refuses another company's location and an exception project
  without project stock (`upsertPlanningGroup`).
- An employee inserts, updates and deletes only their own Draft time
  (`timesheetEntry` in `packages/database/src/authz/manifest.ts`).

## Where to start reading

- Treatment, gates, contexts, the charge-at-receipt split:
  `apps/erp/app/modules/projects/project-posting.ts`.
- The SQL posting paths: `project_posting_account`, `complete_job_to_inventory`,
  `backflush_job_materials`, `project_receipt_charge_quantities`.
- Receipts: `apps/erp/app/modules/inventory/receipt-project-routes.ts`; invoices:
  `apps/erp/app/modules/invoicing/project-charges.ts`.
- Journals, close, CIP, time: `project-journal.ts`, `project-close.ts`,
  `project-cip.ts`, `timesheet-posting-plan.ts` (all in `modules/projects/`).
- Stripes: `packages/api/src/stock-stripes.ts`. Grouped receipts:
  `apps/erp/app/modules/inventory/grouped-receipt.ts`. Pegs:
  `packages/ee/src/pegging/`, `peg-transfer-plan.ts`, `stock-transfer-plan.ts`.
- Plan layer: `PLAN_LAYER_FIELDS`, `readChangeRequestId`, `applyChangeRequest`,
  and the snapshot in `packages/database/src/project-plan.ts`.

## Domain terms

- **Charge modes** — `assertChargeable` takes `new` (time, an issue, a new
  charge: Released project) or `commitment` (receipt, invoice, job, reversal,
  return: also On Hold or Technically Complete).
- **Consume-to-project jobs** — `job.consumeToProject`: the project is the job's
  cost object in place of WIP, and completion receives nothing. Refused on a
  Statistical or Capitalize charge number. `createProjectJob` is the one path
  that makes a job for a plan line or a part CLIN; `job.customerContractLineId`
  names the CLIN, but billing follows the billing element.
- **Capital projects** — Capitalize. A capital job keeps WIP and its completion
  sweeps it onto `job.fixedAssetId` (`keepsWip`). Cost on an Active asset is a
  late cost (`postCapitalization`). Details: `apps/erp/app/modules/accounting/docs/fixed-asset-lifecycle.md`.
- **Project stock** — the project owns the stock received for it. A Transfer opens
  the to-layer at the drawn cost and a Borrow at the lender's cost, no journal.
  A Payback gives the lender the borrowed cost; the borrower books the difference
  as `Payback Variance` against `inventoryAdjustmentVarianceAccount`.
- **Charge at receipt** — the receipt charges the project while the goods sit in
  its stock. A later issue writes a zero-net relocation pair
  (`relocatesReceiptCharge`); only its project side is ever relieved.
- **Planning groups, pegging and distribution** — commercial (`PLANNING_GROUPS`).
  Grouped supply carries `planningGroupId`, not `projectId`. Only
  `harden_pegs_for_supply` turns Soft pegs Hard, at receipt and at completion;
  `soften_pegs_for_return` undoes it. The returned rows split ledger rows and
  layers into member stripes. Price variance on consumed units goes to each
  member's project as `Material Variance`.
- **Project close** — a Contract project's close relieves Project WIP that no
  Right to Invoice or Percent Complete line owns, to cost of goods sold, in one
  `Project Close` journal. Each row gets a `projectCostRelief` row.
- **Shop hours** — `Labor` ledger rows with a job and not from a timesheet.

## Never

- Call `runMrp` on the server without `planningGroupMrpDeps`: the run plans
  without groups and says nothing. `@carbon/planning` never imports `.server`.
- Load one posting context per line. Use `loadProjectPostingContexts` or
  `resolveProjectLineAccounts`.
- Read `accountingEnabled` in a project posting. The journal is Provisional
  before the cutover and Posted after it (`postProjectJournal`).
- Put a Payback's lender layer at the borrower's cost. The GL would move while
  the layers do not.
- Hard-code a `path.to.projectElement*` in the element components. Read
  `useElementRoutes` (`ElementRoutesProvider`).

## How it connects

- **inventory** — stripes and their draw order: `apps/erp/app/modules/inventory/docs/inventory-system.md` (Project
  stock).
- **planning** — netting segments, plan-line demand and pegs: `packages/planning/docs/mrp-system.md`.
  The posting side (receipt, completion, variance) is in this file.
- **accounting** — the cutover opens non-job project WIP as one item and re-costs
  project issues; the revenue run relieves WIP (`apps/erp/app/modules/projects/docs/project-billing.md`).
- **MES** — posts time through `erpPosting` with system scope, after its own
  ownership check.
- **restore** — ids inside `projectBaseline.snapshot` and
  `projectChangeRequestItem` JSON are not rewritten for another company.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Module guide: `apps/erp/app/modules/projects/AGENTS.md`
- Billing and revenue: `apps/erp/app/modules/projects/docs/project-billing.md`
- DCAA time, unallowable cost, R&D tax: `apps/erp/app/modules/projects/docs/government-contracting.md`
- Budget control, earned value, stop work: `packages/ee/src/project-control/AGENTS.md`
- Burden: `packages/ee/src/indirect-rates/AGENTS.md`
- Specs: `.ai/specs/2026-10-03-projects.md`, `.ai/specs/2026-10-21-project-contracts.md`

## Code outside this folder

Nothing loads this guide for these files.

- `e2e/database/projects/post-timesheet/**`
- `e2e/database/projects/post-project-issue/**`
- `e2e/database/projects/post-project-expense*`
- `e2e/database/projects/post-project-stock-transfer*`
- `packages/api/src/stock-stripes.ts`
- `apps/erp/app/modules/inventory/grouped-receipt.ts`
- `packages/ee/src/pegging/**`
