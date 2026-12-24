# @carbon/planning

The planning engines, under AGPL: MRP, finite scheduling, and the promising reads (delivery date check, quote lead time, buildable quantity). They run in process in Node, inside the ERP or the Inngest worker that calls them.

## The rules are the test titles

```bash
# Unit tests beside the code: the pure engines
cd packages/planning && pnpm exec vitest list
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/planning
```

- The database tests cover the writes, the planning lock and the races between a run and a person. One job guard is in `tests/integration/production/`.
- The package has no browser test of its own. The screens it feeds are tested in `tests/e2e/production/scheduling.e2e.ts` (the Forecast, best case, projected finish, the Operations, Dates and People boards), and `tests/e2e/purchasing/planning.e2e.ts`, `tests/e2e/production/planning.e2e.ts` and `tests/e2e/items/supersession.e2e.ts` (Material Planning: Order, Make, Apply, Dismiss, Firm, Release from the drawer); `tests/e2e/production/planning-run.e2e.ts` (an MRP run's drawer).
- `packages/planning/src/mrp/plan-company.test.ts` is the golden test of `planCompany`. Never edit its snapshot to make a change pass.

## Rules no test proves yet

- An expedite what-if simulates and writes nothing (`runExpediteWhatIf`).
- Without `deps` a run plans no group segment and writes no peg (`runMrp`, `MrpDeps`).
- The delivery date check writes nothing; the caller stores the result (`checkDeliveryDates`).
- The buildable read takes an item's open jobs from `job`, not from the `openProductionOrders` view, which leaves out a job made for a sales order (`loadBuildable`).
- The worklist is written only after the plan's own transaction commits, in the same retried attempt (`generatePlanningActions`).
- A failed write of the run log, or of its start time, never fails the run (`logPlanningRun`, `runMrp`).

## Where to start reading

- One MRP run, load to worklist: `runMrp` (`packages/planning/src/mrp/mrp.ts`).
- The run log, one row per run, written last: `writePlanningRun` (`packages/planning/src/mrp/planning-run-log.ts`).
- The pure plan between the loads and the writes: `planCompany` (`packages/planning/src/mrp/plan-company.ts`).
- A run racing a person's change: `retryOnPlannedOrderChange` (`packages/planning/src/mrp/planned-order-write.ts`).
- Scheduling a location: `runLocationSchedule` (`packages/planning/src/scheduling/run-schedule.ts`).
- May this date be promised: `decideDeliveryDate` (`packages/planning/src/promising/delivery-date-check.ts`).
- How many can be made now: `computeBuildable` (`packages/planning/src/promising/buildable.ts`).

## Domain terms

- Run — one MRP or scheduling pass. The newest run wins: a run that started before the last saved one saves nothing and returns `skipped` (`newestRunSaves`). A skipped run is a success. Every MRP run writes one `planningRun` row, Skipped and Failed too, with its first `PLANNING_RUN_CHANGE_LIMIT` planned-order changes (`planningRunChange`) and action changes (`planningRunActionChange`, routine updates last). A Failed run keeps what its attempts committed before the failure. The actions a deleted planned order takes with it (the foreign key cascades) count as the run's deletions.
- Planning lock — the one advisory lock per company (`lockCompanyPlanning`). Every writer of a planned order or a planning action takes it first, the ERP's convert, firm, edit and apply included. Nothing locks a whole run.
- Snapshot — the Planned and Firm orders a run read first (`readPlannedOrderSnapshot`). Each write checks them again under the lock. A change means the attempt plans again.
- Held planned order — a Firm order, or one inside the time fence. A run never rewrites it; it counts as supply.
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

- @carbon/jobs — the MRP cron and the schedule recalculation call `runMrp` and `runLocationSchedule`.
- apps/erp — `runMRP` in `production.service.ts` is the one way the ERP reaches MRP. Sales, items, inventory and the schedule routes call the promising reads and the scheduler. The item planning chart reads `freeStockByWeek` through `loadSupplyAndDemand`, the flows and rule of the delivery date check, over every charted week where the check looks only to the item's lead time. The MRP Runs page reads `planningRun` (`getPlanningRuns`), and its drawer a run's `planningRunChange` and `planningRunActionChange` rows (`getPlanningRunChanges`, `getPlanningRunActionChanges`).
- @carbon/database — the shared engine code (`explodeBom`, the planning lock, precision). Import its subpaths, never a file path.
- @carbon/utils — date maths, planning sizing and the time fence (`isPlannedOrderHeld`), shared with the planning drawers.
- @carbon/ee — depends on nothing here at run time except types; this package imports only its pure `pegging` module.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/planning
```

## Design records

- MRP run, planned orders, segments, pegging: `packages/planning/docs/mrp-system.md`
- Scheduling data model: `packages/planning/docs/scheduling-data-structures.md`
- Supersession in MRP: `apps/erp/app/modules/items/docs/supersession-system.md`

## Feature guides

- `packages/planning/docs/mrp-system.md`: MRP (Material Requirements Planning)
- `packages/planning/docs/scheduling-data-structures.md`: Production scheduling
