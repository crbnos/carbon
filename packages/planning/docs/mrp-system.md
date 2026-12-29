# MRP (Material Requirements Planning)

The MRP run, planned orders, project and group segments, and the two Material Planning grids.

## The rules are the test titles

```bash
# Engine, sizing, worklist
cd packages/planning && pnpm exec vitest list src/mrp
# Keys, BOM explosion, netting sequence
cd packages/database && pnpm exec vitest list src/mrp-
# Sizing and the time fence
cd packages/utils && pnpm exec vitest list src/planning-
# The cron
cd packages/jobs && pnpm exec vitest list mrp-companies
# Pegging
cd packages/ee && pnpm exec vitest list src/pegging
# Grids, drawers, Apply, Order
cd apps/erp && pnpm exec vitest list planning Planning
# Database: writes, lock, races, convert
cd tests && pnpm exec vitest list integration/planning
```

- More database tests: `tests/integration/production/`, `tests/integration/projects/` and `tests/integration/resources/` (the files named settle-new-supply, transfer-planning-actions, move-action-pegs and location-planning-fence).
- Browser tests of Material Planning: `tests/e2e/purchasing/planning.e2e.ts` (a reorder policy's order; Order from the drawer after Reschedule from today; Apply of a Cancel; Dismiss and Reopen; Firm and Unfirm), `tests/e2e/production/planning.e2e.ts` (Make from the drawer, then Release), `tests/e2e/production/planning-run.e2e.ts` (an MRP run lists the part it planned, which opens it in Material Planning) and `tests/e2e/items/supersession.e2e.ts`.

## Rules no test proves yet

- Plan-line demand nets its consumed PO line (`openProjectMaterialLines`).
- A run throws when the consumption window cannot be read (`runMrp`).
- The cron throws when `mrpRunTime` or `company` cannot be read (`mrpFunction`).
- A failed re-plan never fails the change (`replanAfterChange`): a planned order firmed or edited, or an item's planning saved.
- Switching planning from stock levels queues a run, never runs one in the request (`requestMrpRun`, `mrpRequestedFunction`).
- The drawer cannot move a supplier-promised due date (`updatePlanningPurchaseOrderLine`).
- An assignee must pass `isActiveCompanyEmployee` (`assignProductionPlanningActions`, `assignPurchasingPlanningActions`).

## Where to start reading

- How a key nets and explodes: `explodeBom`.
- What a run reports: `writePlanningRun`, read by `getPlanningRuns`; the planned orders it changed: `plannedOrderChanges`, read by `getPlanningRunChanges`; the actions it changed: `planningActionChanges`, read by `getPlanningRunActionChanges`.
- Which planned orders a run suggests: `createPlanSupply`, then `writePlannedOrderDiff`.
- The worklist: `generatePlanningActions`, one row in `deriveRowActions`.
- Ordering from the grid: `orderPlannedJobs`, `orderPlannedPurchases`, then `settleNewSupplyPlanningActions`.
- What the drawers suggest: `plannedOrdersFromActions`, `productionOrdersFromActions`.
- Firm / Unfirm in the drawers: on the suggested row that stands for a planned order (`useSuggestedPlannedOrders`, `plannedOrderChangeOf`), which also keeps the planner's draft through the re-plan (`draftChangesOf`); the reads and the view held while a change settles in `useDrawerPlannedOrders`; the rest, inside the horizon, in Not being ordered (`notOrderedPlannedOrderRows`).
- Grid state: `usePlanningActions`, `usePlanningRowDrafts`.

## Domain terms

- Scope — every run is company-wide. The payload's `type` and `id` are only logged.
- Projection and forecast — a planner enters `demandProjection`; MRP writes `demandForecast` and `consumedQuantity`. Reads net `forecastQuantity - consumedQuantity`.
- Reorder-point items — Fixed Reorder Quantity and Maximum Quantity. They never plan a forecast (`planDemandForecast`). With the company's `planReorderPointItemsFromStock` on, their common segment plans from on-hand and open supply alone: no demand nets (`demandExcluded` in `explodeBom`, the `stock_only` CTE of the planning RPCs, `generatePlanningActions`). Their demand rows are still written, and their own planned orders still explode to children. An item that gets no planned order (built inline as Make to Order, superseded) still nets and explodes its demand. A project without project stock is demand in the common segment, so it is excluded too. Delivery date promising still counts the demand.
- `supplyForecast` — the Order buttons write it; a run only deletes it.
- Planned orders — `plannedOrder`: Make or Buy supply MRP suggests, in the common segment, for an item on the planning grid (`eligibleOf`). The week's Order / Make action sums them and names none; a change action on a held one carries `plannedOrderId`. An order placed converts them (`convertPlannedOrdersForActions`). A planned order is never frozen.
- Pull-in limit — `companySettings.reschedulePullInLimitDays` (default 14, NULL no limit; `pullInLimitOf`). In the coverage walk (`walkOrderCoverage`), an open or held order landing more than the limit after a need does not cover it when a new order could arrive first (today plus the lead time, or the fence). The need becomes new supply, and the order is matched to later needs: no Expedite, but a Defer or Cancel when they are further off or none is left. The earliest new arrival is the fence end plus the lead time to the day (`earliestNewSupplyDate`), not its week's start, so the order the fence moved stays the need's cover. A limit under the tolerance is read as the tolerance (`pullInOf`).
- Fence and horizon — the time fence (`planningTimeFenceDays`) holds planned orders in the engine. The horizon (`planningHorizonDays`) only filters what the grids show. At both, 0 means none.
- Horizon gap — the engine plans 72 weeks, the worklist 48. A planned order due after week 48 gets no Order / Make.
- Plan-line demand — `openProjectMaterialLines`: plan-line materials of open elements, every method but Make to Order. A PO line the project consumes at receipt is not supply, so it comes off the line's demand (`purchase_order_line_consumed_by_project`).
- Project netting segments — `project_planning_segment` (SQL), `planningSegmentOf` (TS). Common keys net first; a segment nets its own stock, draws the common true surplus as a Transfer action, then gets new supply. `allowCommonSupplyForProjects` off blocks the draw. Forecast consumption, supersession and Consume First touch the common segment only.
- Planning groups and pegging — a group's members net in one segment, the group id; `pegGroupSegment` pegs its supply. Postings: `apps/erp/app/modules/projects/docs/projects-system.md`.
- Today — the location's (`locationToday`), never the browser's.
- Planning week — starts on `companySettings.planningWeekStartDay` (Sunday or Monday; `startOfPlanningWeek`). `period` has no company, so it holds Sunday and Monday weeks side by side: every read of the weeks that hold a date leaves out the other start day's grid (`otherPlanningWeekIsoDay`). A change of the day moves `demandProjection`, the open and dismissed `planningAction` rows and the Firm `plannedOrder` rows, and deletes the actuals on the old weeks (`setPlanningWeekStartDay`). A run that read the old day plans again (`PlanningWeekChangedError`), and a forecast save that read the old weeks is refused (`refuseDemandProjectionsOnOldWeeks`).

## Never

- Join ids with "-" to make a map key. Use `makeKey`, `makeLocationItemKey` or `makeActualKey`.
- Date a PO line or a job anywhere but `purchaseOrderLineArrivalDate` and `jobCompletionDate`.
- Read in a run without `fetchAll` and a stable `.order()`. Production caps a read at 1000 rows; the dev stack does not.
- Size orders again in the browser. The drawers split the open Order / Make actions (`splitIntoOrders`, `orderSizingRules`).
- Copy a piece of one planning grid into the other. Shared pieces live in `apps/erp/app/modules/production/ui/Planning/`.

## How it connects

- @carbon/planning — the engine; its guide has the run, lock and snapshot.
- production — `runMRP` is the one way in; owns planned order changes; lists the run log (`planning-runs.tsx`) and one run's changes (`planning-runs.$runId.tsx`, loaded by `loadPlanningRun`); purchasing lists the same log at `/x/purchasing/planning-runs`.
- purchasing — one PO per supplier per week (`findPlanningPurchaseOrder`).
- projects — a Transfer action becomes a Draft transfer (`applyTransferPlanningActions`); pegs follow the order (`moveActionPegsToSupply`).
- inventory — on-hand is `itemStockQuantities` less `quantityNonNettable`.
- items — the item chart reads the live open lines (`bucketSupplyByPeriod`) and the free stock per week (`freeStockByWeek`, from `@carbon/planning`'s promising reads).
- @carbon/ee — pegging, injected as `planningGroupMrpDeps`.
- @carbon/jobs — the cron (`mrpFunction`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/planning
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The package: `packages/planning/AGENTS.md`
- Projects: `apps/erp/app/modules/projects/docs/projects-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/mrp-system.md`, which loads for those files and points here.
