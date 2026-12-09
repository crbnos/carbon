# Projects Module

## Rules no test proves yet

- A project does not close while one of its purchase order lines or jobs is open (`updateProjectStatus`).
- A locked plan takes a plan-layer write only inside a Draft change request (`requireEditablePlanRoute`).
- A change request applies in one transaction. An element delete in it is refused when the element or one below it has a charge (`applyChangeRequest`).
- A branch has one billing element, and an element a contract line bills stays one (`updateProjectElementBilling`).
- A planning group is not deleted while it has a member, a purchase order line or a job (`deletePlanningGroup`).

## Domain terms

- Cost treatment — decides the GL account when a cost posts, never later. Statistical has no project account, Expense is Project Expense, Contract is Project WIP, Capitalize is the asset under construction. The nearest element with a treatment decides, else the project. The screens name them No project accounting, Expense, Contract WIP and Fixed Asset (`useCostTreatments`); messages a person reads use those names.
- Project ledger — `projectLedger`, the actual cost. A row is never updated or deleted: a void writes a negative row with `reversalOfId`. A Statistical charge writes no row.
- Technically Complete — the screens call it "Work Complete". Closed has no way back.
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

## Feature guides

- `apps/erp/app/modules/projects/docs/government-contracting.md`: Government Contracting
- `apps/erp/app/modules/projects/docs/project-billing.md`: Project Billing
- `apps/erp/app/modules/projects/docs/projects-system.md`: Projects
