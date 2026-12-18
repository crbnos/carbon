# Projects Module

Engineering and contract projects: a tree of typed elements, the charge numbers that jobs, purchase lines, invoices, time and issues post to, and the project ledger that sums their cost.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/projects
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/projects
```

- Browser flows: `tests/e2e/projects/` (the WBS: 881F templates, pinned codes, CSV and MS Project XML), records in `tests/e2e/records/projects/`. Browser tests run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- Saving and submitting time is tested with people: `tests/integration/people/save-timesheet-entry.test.ts`, `tests/integration/people/submit-timesheet-week.test.ts`.
- Project stock is tested with inventory: `tests/integration/inventory/post-receipt/project-receipt.test.ts`, `tests/integration/inventory/post-receipt/grouped-receipt.test.ts`, `tests/integration/inventory/issue/project-issue.test.ts`.
- Billing and invoices: `tests/integration/sales/generate-contract-billable-items.test.ts`, `tests/integration/invoicing/create-project-billing-invoices.test.ts`, `tests/integration/invoicing/post-purchase-invoice/project-invoice.test.ts`.
- Pegs in SQL: `tests/integration/sql/harden-pegs-for-supply.test.sql`, `tests/integration/sql/soften-pegs-for-return.test.sql`.
- Cutover re-cost: `tests/integration/accounting/activate-accounting/project-recost.test.ts`.

## Rules no test proves yet

- A project does not close while one of its purchase order lines or jobs is open (`updateProjectStatus`).
- Releasing a Capitalize project first creates its assets under construction (`ensureCapitalAssets`).
- A locked plan takes a plan-layer write only inside a Draft change request (`requireEditablePlanRoute`).
- A change request applies in one transaction. An element delete in it is refused when the element or one below it has a charge (`applyChangeRequest`).
- A branch has one billing element, and an element a contract line bills stays one (`updateProjectElementBilling`).
- A planning group is not deleted while it has a member, a purchase order line or a job (`deletePlanningGroup`).
- A stock transfer without lines is not approved (`updateProjectStockTransferStatus`).
- An approver reads another employee's clock-ins and absences of the week as the system, scoped to the company and the employee, and nothing else as the system (`getTimesheetApprovalView`).
- `projectStock` is chosen while the project is Draft; later saves keep the stored value (`updateProject`).

## Where to start reading

- Which account a charge posts to: `resolveProjectPostingAccount` (`projects.service.ts`).
- May this charge number take a charge: `assertChargeable` (`projects.service.ts`) at posting, `chargeNumberError` (`projects.service.ts`) when a document is saved.
- Every ledger row and its billable item: `insertProjectLedgerRows` (`projects.service.ts`).
- Time: `saveTimesheetEntry`, `postTimesheet`, `createTimesheetCorrection` (`projects.server.ts`).
- An approver's view of another employee's week: `getTimesheetApprovalView` (`projects.server.ts`). It reads another person's clock-ins and absences as the system, gated on Edit on Approvals, although RLS keeps them on the Timecards and People pages. A route never passes a service-role client for it.
- Project stock moves: `postProjectStockTransfer` (`projects.server.ts`).
- Close and its WIP relief: `closeProject` (`projects.service.ts`).

## Domain terms

- Charge number — a project, or a project plus one element. It is the cost object a job, a purchase line, an invoice line, a time entry or an issue names.
- Cost treatment — decides the GL account when a cost posts, never later. Statistical has no project account, Expense is Project Expense, Contract is Project WIP, Capitalize is the asset under construction. The nearest element with a treatment decides, else the project. The screens name them No project accounting, Expense, Contract WIP and Fixed Asset (`useCostTreatments`); messages a person reads use those names.
- Project ledger — `projectLedger`, the actual cost. A row is never updated or deleted: a void writes a negative row with `reversalOfId`. A Statistical charge writes no row.
- Technically Complete — the screens call it "Work Complete". Closed has no way back.
- Plan layer — the fields a baseline stores and a change request edits (`PLAN_LAYER_FIELDS`). State, owner, dates and labels are progress: they always write live.
- WBS code — `projectElement.wbsCode` stores a pinned code only. Every other code is derived from the element's place in the tree (`computeWbsCodes`).
- Project stock — the project owns the stock received for it. A null owner is unassigned stock; the pickers send `COMMON_STOCK_OWNER` for it.
- Borrow and Payback — a Borrow moves stock at the lender's cost. A Payback gives the lender back the borrowed cost, and the borrower takes the difference as Payback Variance.
- Peg — which member of a planning group a piece of grouped supply is for. Soft is MRP's to move, Hard is received or completed, Manual is a planner's override. A peg row is superseded, never updated.
- Readable id — `<identifier>-<n>`. A move never renumbers an element, and the project identifier never changes after creation.

## Never

- Write `projectLedger` outside a posting. Use `insertProjectLedgerRows`.
- Update a Posted `timesheetEntry`. Use `createTimesheetCorrection`.
- Change a cost treatment in `resolveProjectPostingAccount` alone. The SQL function `project_posting_account` mirrors it; change both.
- Write a `feeds` link outside `saveParameterFormula`.
- Call projects code from `packages/ee`. The approvals engine only sets the change request's status; the ERP runs `applyChangeRequest`.

## How it connects

- production — a job carries a charge number; `loadJobProjectCharge` makes the project its cost object in place of WIP. `createProjectJob` makes a job for an element.
- purchasing — a purchase order line carries a charge number; `createPurchaseOrderLineFromMaterial` makes one from a plan line.
- invoicing — purchase invoice, charge and reimbursement lines carry a charge number; `loadInvoiceProjectCharges` reads the project side.
- inventory — receipts and issues stripe stock by project; a grouped receipt hardens pegs (`hardenPegsForSupply`).
- sales — a contract line bills a billing element and its subtree.
- accounting — the Project dimension, the Project WIP and Project Expense defaults, CIP assets (`capitalizeCip`) and the indirect rates run.
- MES — saves, submits and posts time through the same postings (`erpPosting`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The whole subsystem: `apps/erp/app/modules/projects/docs/projects-system.md`
- Billing and revenue: `apps/erp/app/modules/projects/docs/project-billing.md`
- DCAA timekeeping, unallowable cost, R&D tax: `apps/erp/app/modules/projects/docs/government-contracting.md`
- Budget control and stop work: `packages/ee/src/project-control/AGENTS.md`
- Burden: `packages/ee/src/indirect-rates/AGENTS.md`
- Specs: `.ai/specs/2026-10-03-projects.md`, `.ai/specs/implemented/2026-10-09-project-billing.md`

## Feature guides

- `apps/erp/app/modules/projects/docs/government-contracting.md`: Government Contracting
- `apps/erp/app/modules/projects/docs/project-billing.md`: Project Billing
- `apps/erp/app/modules/projects/docs/projects-system.md`: Projects
