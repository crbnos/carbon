# @carbon/planning

The planning engines, under AGPL: MRP, finite scheduling, and the promising reads (delivery date check, quote lead time, buildable quantity). They run in process in Node, inside the ERP or the Inngest worker that calls them.

## The rules are the test titles

- `packages/planning/src/mrp/plan-company.test.ts` is the golden test of `planCompany`. Never edit its snapshot to make a change pass.

## Rules no test proves yet

- An expedite what-if simulates and writes nothing (`runExpediteWhatIf`).
- Without `deps` a run plans no group segment and writes no peg (`runMrp`, `MrpDeps`).
- The buildable read takes an item's open jobs from `job`, not from the `openProductionOrders` view, which leaves out a job made for a sales order (`loadBuildable`).
- The worklist is written only after the plan's own transaction commits, in the same retried attempt (`generatePlanningActions`).

## Domain terms

- Run — one MRP or scheduling pass. The newest run wins: a run that started before the last saved one saves nothing and returns `skipped` (`newestRunSaves`). A skipped run is a success.
- Planning lock — the one advisory lock per company (`lockCompanyPlanning`). Every writer of a planned order or a planning action takes it first, the ERP's convert, firm, edit and apply included. Nothing locks a whole run.
- Netting segment — `planningSegmentId`. The empty string is the common segment. A project or planning group nets its own.
- Planning action — one line of the worklist: Order, Make, Expedite, Defer, Increase, Decrease, Cancel, Overdue, Release, Transfer or Borrow. An Overdue is a change action that is never applied: an overdue order is frozen, so the planner chases it on the order. An unreleased document keeps its Release instead.
- Injected degrade — planning groups are commercial. The pegging code stays in `@carbon/ee`; a server caller passes it in as `planningGroupMrpDeps`. This is the package's only plan gate.
- Caller authenticates — every entry point takes a `Kysely` handle the caller made, and MRP also a service-role Supabase client. No function here checks a permission.
- Engine time — `closeHolidays`, `downtimeOutages` and `remainingWorkHours` are exported so the ERP's capacity views count working time as the scheduler does. Do not compute them again in the app.

## Never

- Add an entitlement or plan gate. Material planning is free.
- Import a `.server` module, not even with `await import()`. The ERP client graph reaches this package and the build fails. `@carbon/ee/pegging` (pure) is the one allowed import from `@carbon/ee`.
- Construct a connection, a pool or a database client.
- Copy the pegging code from `@carbon/ee` into this package.
- Hold a lock across a whole run. A run needs one connection.

## How it connects

- apps/erp — `runMRP` in `production.service.ts` is the one way the ERP reaches MRP. Sales, items, inventory and the schedule routes call the promising reads and the scheduler. The item planning chart reads `freeStockByWeek` through `loadSupplyAndDemand`, the flows and rule of the delivery date check, over every charted week where the check looks only to the item's lead time.
- @carbon/ee — depends on nothing here at run time except types; this package imports only its pure `pegging` module.

## Feature guides

- `packages/planning/docs/mrp-system.md`: MRP (Material Requirements Planning)
- `packages/planning/docs/scheduling-data-structures.md`: Production scheduling
