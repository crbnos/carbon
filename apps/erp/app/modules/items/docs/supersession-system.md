# Item Supersession

"This part is being phased out; use its successor." How MRP, job creation, picking and consumption each move
demand from a predecessor to its successor.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# The redirect map, Consume First lines, hops, whole assemblies, consumption budgets, MRP netting
cd packages/database && pnpm exec vitest list src/supersession-pick src/picked-consumption src/mrp-engine
# The pick rule and the Consume First pick split
cd apps/erp && pnpm exec vitest list app/modules/inventory/supersession-pick
# Planned orders and actuals moved to a successor
cd packages/planning && pnpm exec vitest list src/mrp
# Adding a predecessor
cd e2e && pnpm exec vitest list database/items/item-operations -t "adding a predecessor"
```

A cancelled job's picks: `e2e/database/production/cancel-job.test.ts`. Write a title as the rule ("drops a
two-item cycle instead of redirecting to self"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- After a job's rows are inserted, Consume First lines are settled, only the rows that flow just inserted and
  never a row with issued quantity (`settleConsumeFirstLines`).
- A Make to Order line on a stocked Consume First predecessor becomes a Pull from Inventory line; with no stock it
  swaps to the successor's method (`swapMadeSubAssembly`).
- A picking list never stages a Make to Order line (`generatePickingList`, `get_picking_schedule`).
- Inside one picking list the predecessor's stock test is the running balance of the list, never a fresh stock
  read (`generatePickingList`, `getWarehouseOnHand`).
- `discontinuationDate` only stops new purchase suggestions for the predecessor; it never stops picking or
  production.

## Where to start reading

- The rules, pure: `buildSupersessionRedirectMap`, `buildConsumeFirstHops`, `settleConsumeFirstLine`,
  `resolveMadeLinePull`, `consumableInWholeAssemblies` (`packages/database/src/supersession-pick.ts`).
- Job creation: `loadSupersessionRedirect`, then `settleConsumeFirstLines` (`production.service.ts`).
- Picking: `resolvePickRule`, `splitConsumeFirstPick` (`apps/erp/app/modules/inventory/supersession-pick.ts`),
  then `generatePickingList`.
- Consumption: `getPickedBudgets`, `allocateAcrossBudgets` (`packages/database/src/picked-consumption.ts`).
- MRP: `netConsumeFirstContributors` (`packages/database/src/mrp-engine.ts`).

## Domain terms

- **Supersession row** — one `itemSupersession` row per item, keyed by `itemId` alone: mode, successor,
  effectivity date, discontinuation date and `conversionFactor` (1 old = N new). It lives on the predecessor.
  Add Predecessor on the successor's Planning tab writes the row on the old item.
- **Modes** — Consume First, Prefer New and Stock Only redirect; No Stock never does. Stock Only keeps the
  predecessor as a service reserve, so production demand still moves.
- **Three consumers, three questions** — MRP (what to replenish, live each run), job creation (what the job
  consumes, frozen in `jobMaterial`), picking (what to pull, live at pick time). A job can be picked differently
  tomorrow than it was created. That split is intended.
- **As-of date** — MRP uses today in the company time zone; job creation uses the job's build date
  (`jobBuildDate`). A date-effective rule can apply to one and not the other.
- **Whole assemblies** — a unit that needs N of a part gets N of the same part. Consume First rounds the
  predecessor's usable on-hand down to whole assemblies; the odd part stays on the shelf.
- **Consume First hops** — Prefer New and Stock Only collapse a chain (A→B→C is A→C). Consume First moves
  one hop at a time, so B's own stock is used before C.
- **Provenance** — `jobMaterial.substitutedFromItemId` and `substitutionFactor`. On a line swapped at creation
  the column holds the predecessor; on a line pulled back onto the predecessor it holds the successor.
  `methodMaterial` has none, so Save Method writes a swapped item into the master BOM untraceably.
- **Usable stock** — nettable, non-lineside on-hand. Quarantined predecessor stock never keeps a line on it.

### Lineside credit

Before picking, material already at the operation's lineside bin is credited: the material's own live picks
there less what the job consumed, plus on-hand no live job's pick claims. Only Planned, Ready, In Progress and
Paused jobs hold claims. One definition serves the generator and the schedule: `linesideCredit` in TypeScript,
`get_lineside_credit` in SQL. A Consume First line takes the credit in whole assemblies across predecessor and
successor. Consumption shares only the unclaimed pool between materials of one operation; a material's own pick
stays its own (`recordSharedTakes`, `splitTakeByBin`).

## Never

- Build a job material row and then patch the item onto it. Resolve the swap first, so every derived field
  follows the item. `itemScrapPercentage` is NOT NULL and `recalculate` never re-derives it, so a scrap rate left
  on the predecessor is permanent.
- Seed No Stock or a two-row loop to test a swap; nothing swaps and the test proves nothing.
- Read only part of `itemSupersession`, or swallow a failed read; an empty map looks like "no rules" and builds
  a job from retired parts. MRP and job creation both read every rule.
- Type `supersessionMode` as `string`; use the database enum.
- "Fix" a job that picks differently from its creation snapshot.

## How it connects

- **items** — the form and `upsertItemSupersession`; a loop is refused. See the items guide.
- **production** — job creation in four flows (`itemToJob`, `itemToJobMakeMethod`, `quoteLineToJob`,
  `jobToJob`); only the first two swap made sub-assemblies.
- **inventory** — picking lists, the lineside credit, and the job materials Order Status
  (`getJobMaterialShortfallByItem`).
- **planning** — MRP nets Consume First stock per contributor and moves actual demand rows with it.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- MRP: `packages/planning/docs/mrp-system.md`
- Picked material returns: `apps/erp/app/modules/inventory/docs/traceability-model.md`

## Code outside this folder

Nothing loads this guide for these files.

- `packages/database/src/supersession-pick.ts`
- `apps/erp/app/modules/production/production.service.ts`
- `packages/planning/src/mrp/**`
- `apps/erp/app/modules/inventory/supersession-pick.ts`
