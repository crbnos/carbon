---
description: MRP (Material Requirements Planning) — run flow, data model, planning UI
paths:
  - "packages/jobs/src/inngest/functions/scheduled/mrp.ts"
  - "packages/jobs/src/inngest/functions/scheduled/mrp-companies.ts"
  - "packages/planning/src/mrp/**"
  - "packages/database/src/mrp-engine.ts"
  - "packages/database/src/mrp-netting-sequence.ts"
  - "packages/utils/src/planning-sizing.ts"
  - "packages/utils/src/planning-time-fence.ts"
  - "packages/database/src/planning-lock.ts"
  - "apps/erp/app/modules/{production,purchasing}/ui/Planning/**"
  - "apps/erp/app/modules/production/planning-action-claims.ts"
  - "apps/erp/app/modules/production/production.utils.ts"
  - "packages/database/supabase/migrations/*planned-order*.sql"
  - "apps/erp/app/modules/settings/ui/Planning/**"
  - "apps/erp/app/routes/x+/production+/planning*.tsx"
  - "apps/erp/app/routes/x+/purchasing+/planning*.tsx"
  - "apps/erp/app/routes/x+/settings+/planning.tsx"
  - "apps/erp/app/routes/api+/production.planned-orders.ts"
  - "apps/erp/app/routes/api+/production.planning-open-jobs.ts"
  - "apps/erp/app/routes/api+/purchasing.planning-open-lines.ts"
  - "apps/erp/app/routes/api+/purchasing.planning-supplier-parts.ts"
  - "apps/erp/app/modules/production/production.service.ts"
  - "apps/erp/app/modules/production/production.server.ts"
  - "apps/erp/app/modules/purchasing/purchasing.service.ts"
  - "apps/erp/app/modules/settings/settings.service.ts"
  - "apps/erp/app/modules/settings/settings.models.ts"
  - "apps/erp/app/routes/api+/items.$id.$locationId.forecast.ts"
  - "apps/erp/app/hooks/useMrpScheduleDescription.ts"
  - "packages/planning/src/index.ts"
  - "packages/ee/src/pegging/**"
---

# MRP (Material Requirements Planning)

The MRP run, planned orders, project and group segments, and the two
Material Planning grids.

This file holds only what the code and the tests cannot say. How the subsystem
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule. List them before you change anything:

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
cd e2e && pnpm exec vitest list database/planning
```

- More database tests: `e2e/database/production/`, `e2e/database/projects/`
  and `e2e/database/resources/` (the files named settle-new-supply,
  transfer-planning-actions, move-action-pegs and location-planning-fence).
- No browser test covers the planning screens.

Write a title as the rule ("a planned order at another location is refused"),
never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- "Buy and Make" is planned as Buy and never exploded
  (`effectiveReplenishment`).
- Plan-line demand nets its consumed PO line (`openProjectMaterialLines`).
- A source line with no location is skipped (`planCompany`).
- A run throws when the consumption window cannot be read (`runMrp`).
- The cron throws when `mrpRunTime` or `company` cannot be read
  (`mrpFunction`).
- A failed re-plan never fails the change (`replanAfterChange`).
- The drawer cannot move a supplier-promised due date
  (`updatePlanningPurchaseOrderLine`).
- An assignee must pass `isActiveCompanyEmployee`
  (`assignProductionPlanningActions`, `assignPurchasingPlanningActions`).

## Where to start reading

- How a key nets and explodes: `explodeBom`.
- Which planned orders a run suggests: `createPlanSupply`, then
  `writePlannedOrderDiff`.
- The worklist: `generatePlanningActions`, one row in `deriveRowActions`.
- Ordering from the grid: `orderPlannedJobs`, `orderPlannedPurchases`, then
  `settleNewSupplyPlanningActions`.
- What the drawers suggest: `plannedOrdersFromActions`,
  `productionOrdersFromActions`.
- Grid state: `usePlanningActions`, `usePlanningRowDrafts`.

## Domain terms

- **Scope** — every run is company-wide. The payload's `type` and `id` are
  only logged.
- **Projection and forecast** — a planner enters `demandProjection`; MRP
  writes `demandForecast` and `consumedQuantity`. Reads net
  `forecastQuantity - consumedQuantity`.
- **`supplyForecast`** — the Order buttons write it; a run only deletes it.
- **Planned orders** — `plannedOrder`: Make or Buy supply MRP suggests, in
  the common segment, for an item on the planning grid (`eligibleOf`). The
  week's Order / Make action sums them and names none; a change action on a
  held one carries `plannedOrderId`. An order placed converts them
  (`convertPlannedOrdersForActions`). A planned order is never frozen.
- **Fence and horizon** — the time fence (`planningTimeFenceDays`) holds
  planned orders in the engine. The horizon (`planningHorizonDays`) only
  filters what the grids show. At both, 0 means none.
- **Horizon gap** — the engine plans 72 weeks, the worklist 48. A planned
  order due after week 48 gets no Order / Make.
- **Plan-line demand** — `openProjectMaterialLines`: plan-line materials of
  open elements, every method but Make to Order. A PO line the project
  consumes at receipt is not supply, so it comes off the line's demand
  (`purchase_order_line_consumed_by_project`).
- **Project netting segments** — `project_planning_segment` (SQL),
  `planningSegmentOf` (TS). Common keys net first; a segment nets its own
  stock, draws the common true surplus as a Transfer action, then gets new
  supply. `allowCommonSupplyForProjects` off blocks the draw. Forecast
  consumption, supersession and Consume First touch the common segment only.
- **Planning groups and pegging** — a group's members net in one segment,
  the group id; `pegGroupSegment` pegs its supply. Postings:
  `.claude/rules/projects-system.md`.
- **Today** — the location's (`locationToday`), never the browser's.

## Never

- Join ids with "-" to make a map key. Use `makeKey`, `makeLocationItemKey`
  or `makeActualKey`.
- Date a PO line or a job anywhere but `purchaseOrderLineArrivalDate` and
  `jobCompletionDate`.
- Read in a run without `fetchAll` and a stable `.order()`. Production caps
  a read at 1000 rows; the dev stack does not.
- Size orders again in the browser. The drawers split the open Order / Make
  actions (`splitIntoOrders`, `orderSizingRules`).
- Copy a piece of one planning grid into the other. Shared pieces live in
  `apps/erp/app/modules/production/ui/Planning/`.

## How it connects

- **@carbon/planning** — the engine; its guide has the run, lock and snapshot.
- **production** — `runMRP` is the one way in; owns planned order changes.
- **purchasing** — one PO per supplier per week (`findPlanningPurchaseOrder`).
- **projects** — a Transfer action becomes a Draft transfer
  (`applyTransferPlanningActions`); pegs follow the order
  (`moveActionPegsToSupply`).
- **inventory** — on-hand is `itemStockQuantities` less `quantityNonNettable`.
- **items** — the item chart reads the live open lines
  (`bucketSupplyByPeriod`).
- **@carbon/ee** — pegging, injected as `planningGroupMrpDeps`.
- **@carbon/jobs** — the cron (`mrpFunction`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/planning
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- The package: `packages/planning/AGENTS.md`
- Planned orders: `.ai/specs/2026-08-22-mrp-v2-planned-order-generation.md`
- Forecast consumption:
  `.ai/specs/implemented/2026-09-11-demand-forecast-consumption.md`
- Projects: `.claude/rules/projects-system.md`
