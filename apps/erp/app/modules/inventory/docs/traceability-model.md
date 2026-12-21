# Traceability Model

Serial and batch lineage: tracked entities, the activities that consume and produce them, splits and merges, and the quantity rules every writer of a tracked entity follows.

## The rules are the test titles

```bash
# Split, merge, drain and pick rules: pure functions
cd packages/database && pnpm exec vitest list src/batch-split src/pick-order
cd packages/utils && pnpm exec vitest list src/batch-merge src/entity-drain src/pick-guards
# The lineage graph: clustering, layout, step records
cd apps/erp && pnpm exec vitest list app/modules/inventory/ui/Traceability
# Postings that move tracked stock (picks, issues, scrap, counts, shipments)
cd tests && pnpm exec vitest list integration/inventory
```

- `get_traveler_target` is proven in `tests/integration/sql/traveler-target.test.sql` (it runs in CI with the integration tests (`crbn test --integration`)).
- A lot's stripe: `packages/api/src/stock-stripes.test.ts`.
- Sweeps that return picked lots: `tests/integration/production/cancel-job.test.ts`, `tests/integration/mes/operation-writes.test.ts`.
- An operation's scrap of a used part names its `jobMaterialScrap` row on the Scrap activity (`attributes["Job Material Scrap"]`), which the Production Record reads: `tests/integration/inventory/scrap-job-part-tracked.test.ts`, `tests/integration/production/production-record-scrap.test.ts`.

## Rules no test proves yet

- A serial unit its own job is still building is not consumed ("still being built on its own job", `assertUnitsNotInProduction`).
- A traveler scan locks the job material and refuses a requirement already filled (`assertTravelerRequirementOpen`).
- A merge refuses lots of different stripes (`mergeTrackedEntities` in the `issue` posting).
- A pick, a consumption or a project issue refuses a lot outside the demand's stripes (`assertEntitiesInStripes`); a customer shipment refuses a lot in project stock (`assertEntitiesInCommonStock`).
- The MES Unconsume and Scrap lists leave out a Scrapped component (`getTrackedInputs`).
- A scrapped unit on its own job gets a replacement unit, and the job's Done operations reopen (`applyScrapReplacement`).

## Where to start reading

- Split and merge records: `buildBatchSplitRecords`, `buildMergeRecords` (`packages/database/src/batch-split.ts`, shared with the demo datasets), `buildBatchMergeRecords` (`batch-merge.ts`).
- The quantity rules: `settleQuantity`, `statusAfterQuantityChange` (`entity-drain.ts`), `isFullDraw`, `resolvePick` (`pick-guards.ts`).
- The bin a lot posts at: `resolveTrackedEntityBin`.
- The graph: `fetchLineageSubgraph`, `fetchJobScopedLineage` (`inventory.service.ts`), then `clusterEntities`.
- Batch pick order: one pool, `readPickOrderPool` (`@carbon/database/pick-order-reads`), ranked by `sortLotsByPickMethod` (`@carbon/database/pick-order`). It feeds the issue suggestion `suggestLotsAtLocation` (`packages/lib/src/production/issue-lots.server.ts`) and `issueItemToJob` (production), which fill from it with `greedyFillAllocation`. The MES Issue dialog's list (`getIssueLotsForItem`) and `TrackedEntityPicker` sort with the same ranking.
- The traveler scan: `getTravelerTarget` (`apps/mes/app/services/traveler.server.ts`) calls `get_traveler_target`. A unit consumed into a parent travels with that parent: it walks up the newest unreversed Consume edge while the unit is Consumed, at most 20 steps.

## Domain terms

- Node and edge — a `trackedEntity` is a serial, batch or lot. A `trackedActivity` with its `trackedActivityInput` (consumed) and `trackedActivityOutput` (produced) rows is an edge.
- Strict lineage names read backwards — `get_direct_descendants_of_tracked_entity_strict` returns what the entity was made from; `get_direct_ancestors_of_tracked_entities_strict` (and its single form) returns where it went. Check the joins, not the name. Prefer the strict forms; the others include same-activity siblings.
- Unconsume — its input is the assembly and its outputs the returned components. What an assembly still holds is Consume rows less Unconsume rows (`getTrackedInputs`, `loadSerialBuildNodes`).
- Split — a partial batch draw keeps the source's id and moves a new child with the same `readableId` and `"Split From Entity ID"`. Old rows use `"Split Entity ID"` on the survivor; filters exclude both keys. Serials never split.
- Merge — two operations share the Merge activity: `buildMergeRecords` returns a split child to its parent; `buildBatchMergeRecords` combines same-item Available lots into a new lot with the earliest expiry and the first parent's number.
- Stripe — `trackedEntity` has no `projectId`. A lot's stripe is the stripe of its ledger rows with the most net on-hand (`trackedEntityStripe`). Every split, consumption, scrap, unconsume and convert row carries it. See `apps/erp/app/modules/inventory/docs/inventory-system.md` → Project stock.
- Scrapped — terminal for availability but recoverable by Unscrap. A Scrapped lot stays Scrapped at zero.
- Pick order pool — Available batches of the item at the location, in the demand's stripes, less expired, allocated, lineside and non-nettable stock, one row per batch in its first stripe in draw order. Expiry is judged on the company's day, as the issue posting's expired-batch gate judges it.
- Expired override reason — an expired batch issued with a reason under `BlockWithOverride` writes `"Expired Override Reason"` on the Consume activity.
- Cluster — display only: qty-1 serial siblings with the same edges, item and status show as one node of 3 or more. The lineage walk stops at `MAX_ENTITIES` and must stay complete up to it, or a group splits in two.

### Quantity integrity

- Round at the persist boundary: every writer settles through `settleQuantity`, with the settled figure, not a delta.
- A lot that rounds to zero is Consumed, never an Available husk (`statusAfterQuantityChange`). Rejected is not kept at zero; Scrapped is.
- One split gate: `isFullDraw`. A full draw books the lot's own rounded quantity.
- A pick accumulates under a row lock: `resolvePick` returns the new total or a `PickGuardError` (a 400).
- SQL writers are not seen by the TypeScript check. After changing any tracked-entity writer, run `ci/checks/src/invariants/tracked-entity-zero-available.sql`.
- The database refuses a negative quantity (`trackedEntity_quantity_nonnegative`, not validated on old rows).

## Never

- Compare two stored tracked quantities with `===` or `<`, or set one from unrounded arithmetic. Enforced by the `carbon/no-unrounded-tracked-quantity` lint rule.
- Decrement `pickingListLine.quantityPicked` on a return; book `quantityReturned`, or the list's status drops.
- Sweep the shared lineside bin to return untracked material; return per job material, newest line first.
- Read `itemId` from a lineage RPC; read it from `trackedEntity`.
- Trust the order of `get_available_tracked_entities` through PostgREST or Kysely; sort in the app with `sortLotsByPickMethod` (`@carbon/database/pick-order`). Under FIFO and LIFO a split follows `Split From Entity ID` to the oldest parent present in the pool. Two unrelated lots with the same printed number keep their own ages.

## How it connects

- inventory — receipts, picks, transfers, shipments, counts and adjustments write the edges; see the inventory guide.
- production and mes — issues, scrap, unconsume and the remainder sweeps; the traveler scan.
- projects — stripes on lots; Build from part reads the lineage.
- quality — disposition subdivides a batch (`subdivideBatchEntity`) on the source lot's stripe.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Batch split identity: `.ai/specs/implemented/2026-08-04-batch-split-identity-flip.md`
- Lot merge: `.ai/specs/implemented/2026-09-16-batch-materials-and-output-lots.md`
- Scrap and unscrap: `.ai/specs/implemented/2026-08-06-scrap-unscrap-flow.md`
- Return of picked material: `.ai/specs/implemented/2026-08-04-picked-material-return-timing.md`
- Number scales: `.claude/rules/numeric-precision.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/traceability-model.md`, which loads for those files and points here.
