# Inventory System

How stock is costed, which bin a movement takes it from, project stock stripes, and non-nettable storage.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# Bins, picks, draws, costing, non-nettable units (run on every pull request)
cd e2e && pnpm exec vitest list database/inventory
# Draw planning, held stock, returns to drawn bins, cost layer order
cd packages/database && pnpm exec vitest list src/picked-consumption src/cost-relief
cd apps/erp && pnpm exec vitest list app/modules/shared/shared.cost-layer-order app/modules/inventory
# Stripes of a demand and of a lot
cd packages/api && pnpm exec vitest list src/stock-stripes
```

- SQL alone: `e2e/database/sql/non-nettable-storage.test.sql`, `e2e/database/sql/backflush-split-across-bins.test.sql`
  (run by hand with psql).
- Project Issue, maintenance and service draws: `e2e/database/projects/post-project-issue/`,
  `e2e/database/resources/maintenance-issue-bins.test.ts`, `e2e/database/inventory/issue/service-job.test.ts`.

Write a title as the rule ("passes over a fuller non-nettable unit"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- The picking pages show each unpicked line's live bins: nettable warehouse bins that hold the item on the
  line's stripe now, fullest first (`get_picking_list_live_bins`).
- A stock transfer line's live bins are common stock in nettable bins and its From bin, never its To bin
  (`get_stock_transfer_live_bins`).
- A Put Away line has its own pick check (`putAwayPickShortfall`), not `untrackedPickShortfall`.
- A storage unit's form names why it is non-nettable: its own storage type first, then the nearest parent
  (`nonNettableSource` is tested; the route's wording is not).

## Where to start reading

- Choosing bins for a draw: `planStripedUntrackedDraw`, `chooseSourceBin`, `planHeldStockDraw`,
  `planReturnToDrawnBins` (`packages/database/src/picked-consumption.ts`).
- The stock they read: `getUntrackedBinStock`, under `lockUntrackedDraws` (`shared.service.ts`).
- Which cost layer leaves first: `orderLayersForConsumption` (`packages/database/src/cost-relief.ts`).
- Any adjustment or count variance: `bookAdjustment`; a fix of a posted row: `postStockMovementCorrection`.
- Stripes: `stripesForDemand`, `drawFromStripes` (`packages/api/src/stock-stripes.ts`).

### Live bins

A picking list line's `storageUnitId` is the bin suggested when the list was made, then the bin of its first
pick. Pages show live bins instead (above). A pick posts from the ledger, not the saved bin: an untracked pick
locks the draw, reads the bins again and splits across them. A stock transfer pick posts from its From bin and is
refused when that bin holds less common stock than the picks of the item take together
(`untrackedPickShortfall`). An unpick returns to the bins the pick drew from, newest first.

## Domain terms

- **Serial cost** — a layer booked for one serial unit carries `costLedger.trackedEntityId`. That unit's own
  layer leaves first, then unstamped layers, then another unit's layer. Receipt and job output layers are
  unstamped, so a received serial is FIFO-costed.
- **Layer children** — price variance, revaluation and write-down rows (`appliesToCostLedgerId`) go with their
  parent layer.
- **Scrap and Unscrap** — scrap is a negative adjustment offset to `scrapAccount`; the tracked unit becomes
  Scrapped. Unscrap restores it at its scrapped cost and bin, with the scrap's reason.
- **Correction** — one opposite delta movement, dated as the original, so repeat corrections converge.

### Project stock

A project with `projectStock` owns the stock received for it: `itemLedger.projectId` and `costLedger.projectId`
name the owner, NULL is unassigned stock (`''` in `itemStockQuantities`). A row that creates stock takes the
stripe its source names; a row that draws stock takes the stripe it drew; a reversal copies its row. A job or plan
line of such a project draws that project's stock, then unassigned stock; every other demand draws unassigned
stock only. Another project's stock needs a Transfer or a Borrow (`postProjectStockTransfer`). Sales shipments,
direct invoices, warehouse transfers and maintenance draw unassigned stock. `calculateCOGS` relieves only the
stripe's layers. Valuation reads one row per stripe; tie-out reads sum every stripe. Grouped receipts and
completions: see `apps/erp/app/modules/projects/docs/projects-system.md`.

### Non-nettable storage

Stock in a non-nettable unit (quarantine, MRB) is on hand and valued, but is not supply. A unit is non-nettable
when its own flag, any of its storage types, or its parent says so; a child cannot opt back in. Stock in no unit
is nettable. `storageUnit.effectiveNettable` stores the result; only `util.refresh_storage_unit_nettable`
writes it. `itemStockQuantities.quantityNonNettable` is the non-nettable part, recomputed on a flip. Planning,
MRP and job-creation Consume First read `quantityOnHand - quantityNonNettable`; the Inventory screen, valuation and
GL stay physical. Picking never offers it, and a pick from a source that became non-nettable is refused. Shipments
may name one. A guess never picks one; a named bin or a destination may.

### An untracked draw takes stock from the bins that hold it

An empty bin field never means "no storage unit". Each writer of a negative untracked `itemLedger` row follows
one rule. Ordinary stock: the named bin, else the item's nettable default, then the bins that hold stock, fullest
first, stripe by stripe; never quarantine or lineside. Nonconforming or returned stock (NCR scrap, return to
supplier, return shipments): held units first (`planHeldUntrackedDraw`, `chooseHeldStockBin`). A serial or batch
posts at the bin it holds stock in. A return goes back to the bins its document drew from. A guess reads stock
net of open inspection lots. A new stock-out path names its rule in a comment and has a database test with stock
only in a named bin.

## Never

- Leave a bin empty on a stock-out and let it post to no storage unit.
- Read on-hand from `trackedEntity`, or from the dead `itemInventory` table. Use the ledger reads.
- Change the `itemStockQuantities` key without the `apply_item_stock_quantities` ON CONFLICT in the same release;
  between the two every ledger insert fails.
- Write `storageUnit.effectiveNettable`, or walk the tree per row for a planning read.
- Move stock an open inspection lot holds outside a release (`withInspectionRelease`); see
  `apps/erp/app/modules/quality/docs/inspection-system.md`.
- In `issueJobOperationMaterials` or the `partToOperation` issue, never take the draw lock (`lockUntrackedDraws`)
  before the operation row lock (several in id order), nor lock or read the job material before the draw lock.
- In the `jobOperationSerialComplete` issue, never lock the operation or the unit before the job
  (`lockProductionJob`).
- In a lot draw (`consumeTrackedEntitiesIntoOperation`, `trackedEntitiesToBatch`, the maintenance and service
  draws), never read a lot's quantity or ledger, or lock a job material, before the lots are locked in id order.

## How it connects

- **production** — completion and issue backflushes split draws across bins; strict backflush is in the
  production guide.
- **projects** — stripes, Transfer, Borrow and Payback; see `apps/erp/app/modules/projects/docs/projects-system.md`.
- **quality** — the goods-in hold (`check_inspection_hold`) refuses any move of held stock.
- **planning** — MRP nets nettable on-hand per stripe segment (`packages/planning/docs/mrp-system.md`).
- **kanbans and supersession** — `apps/erp/app/modules/inventory/docs/kanban-system.md`, `apps/erp/app/modules/items/docs/supersession-system.md`.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Inventory module: `apps/erp/app/modules/inventory/AGENTS.md`
- Scrap and unscrap: `.ai/specs/2026-08-06-scrap-unscrap-flow.md`
- Projects: `.ai/specs/2026-10-03-projects.md` (Project stock)
- Inspection hold: `.ai/specs/2026-11-03-goods-in-inspection-hold.md`, `apps/erp/app/modules/quality/docs/inspection-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/inventory-system.md`, which loads for those files and points here.
