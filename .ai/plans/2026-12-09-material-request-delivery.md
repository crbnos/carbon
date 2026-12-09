# Material request delivery — implementation plan

**Origin:** user request (2026-12-09). No spec. This plan extends spec S9 of `.ai/specs/2026-11-12-serial-traveler-line-flow.md`.
**Closest siblings:**
- Line feed `transferToStation` + `TransferButton`, for the board and the move.
- `TrackedEntityPicker` + `useKeyboardWedge`, for scanning.
- The `partToOperation` and `scrapJobPart` cases of `issueMaterial`, for the posting.

**Branch:** `dane/peaceful-shannon-hcwirm`

## Decisions (user, 2026-12-09)

1. **The card shows four things:**
   - Who asked: the requester.
   - The station: the work center.
   - The quantity.
   - Every bin holding the item, with its on-hand quantity.
2. **Resolving an item request delivers it.**
   - The feeder picks a bin. A scan picks one too. With only one bin, it is selected automatically.
   - For a tracked item, the feeder picks the serial or batch.
   - The posting issues the stock from that bin to the requesting job operation, then resolves the request.
   - A request with no item (note only) still resolves with no stock.
3. **The stock is issued straight from the source bin.** There is no transfer to the station bin first: that would be two ledger entries for one physical trip.
4. **Closing the scrap loop.** An untracked scrap with replacement "Water Spider" stops drawing from the shelf at scrap time. It relieves WIP to scrap and lowers `jobMaterial.quantityIssued`, as a tracked scrap already does (`scrapConsumedEntity`). The replacement is consumed once, when the request resolves. The "Shelf" replacement is unchanged.
5. **A plain "Need material" request issues to the operation.** It goes against its `jobMaterial` line when it has one. Otherwise it creates an unplanned line, as `partToOperation` does with no `materialId`.

## Design

### Schema: `materialRequest` (one migration, forward only)

**New columns.** All are nullable, so existing rows stay valid.

| Column | Purpose |
|---|---|
| `quantity NUMERIC CHECK (> 0)` | How much was asked for. Scrap fills it with the scrapped quantity. The "Need material" form gets a field. |
| `jobMaterialId TEXT` | The line to issue to. FK `("jobMaterialId","companyId")` → `jobMaterial` `ON DELETE SET NULL ("jobMaterialId")`. Scrap sets it to the scrapped material. The form sets it when the operator picks one of the job's own materials. |
| `storageUnitId`, `trackedEntityId`, `deliveredQuantity` | What was delivered, set at resolve. They record the trip on the request itself, so nobody has to join the ledger to trace it. |

**No new trigger and no RLS change.** The `broadcast_table_changes` event trigger stays.

**Index.** The board's bin read groups `itemLedger` by `(itemId, storageUnitId)` for one location. First confirm that an index leads with `("companyId","locationId","itemId")`, or with `itemId`. Add one only if `EXPLAIN` shows a seq scan.

### Read: the bins for the open requests (one round trip)

A new SQL function, `get_material_request_bins(p_company_id, p_location_id)`:
- Reads only. `STABLE`, `SECURITY INVOKER`.
- Returns `(itemId, storageUnitId, storageUnitName, quantity)` for the items of the open requests at that location.
- Covers active storage units with `quantity > 0`. It leaves out station (lineside) bins, the ones with a `workCenterId`.
- Ordered by quantity, highest first.

The board loader calls it once next to `getOpenMaterialRequests` (`Promise.all`). It groups the result by item into a `Map` in the service. No query runs per card.

### Write: a new MES posting `issue` / `resolveMaterialRequest`

**Input:** `{ materialRequestId, storageUnitId?, trackedEntityId?, quantity? }`
- Item requests require `quantity`.
- Note-only requests send none of the optional fields.

It runs in one `db.transaction()` in `issueMaterial`.

1. Lock the request row: `SELECT … FOR UPDATE` on `materialRequest` by `(id, companyId)`.
   - If it is already `Resolved`, return success with `alreadyResolved: true` and post nothing. This is what makes a retry or a double tap safe; no idempotency key is needed, because the status column is the key.
2. With no `itemId`, go to step 4.
3. Issue to the request's `jobOperationId`, under the locks `partToOperation` already takes (operation, then untracked draws, then material):
   - **Untracked item:** the `partToOperation` core, with `materialId = request.jobMaterialId` and an explicit `storageUnitId`. The core comes out of the switch case as a named function, `issuePartToOperation(trx, args)`, and both callers use it. It is a mediator, not a copy. A bin that would go negative is refused (`drawUntrackedAtBin` already does this under its stripe lock).
   - **Tracked item:** the `trackedEntitiesToOperation` core with that serial or batch, extracted the same way.
4. Update the request (still holding the lock, so it cannot race):
   - `status = 'Resolved'`
   - `resolvedBy`, `resolvedAt`
   - `storageUnitId`, `trackedEntityId`, `deliveredQuantity`

**Isolation.** Read committed plus row locks, the same as the issue cases today.
- Two feeders resolving the same request serialize on the row lock. The second sees `Resolved`.
- Two requests drawing the same bin serialize on the untracked stripe lock, or on the `trackedEntity` row lock.

### Scrap change: `scrapJobPart`, untracked line, `replacement === "Water Spider"`

- **What it does now:** it calls `drawUntrackedAtBin` and posts a scrap journal.
- **What it will do:**
  - Lower `jobMaterial.quantityIssued` by the quantity, floored at 0, under the material lock it already holds.
  - Relieve WIP to scrap with `relieveConsumedToScrap`, the same path a tracked scrap takes.
  - Create the request with `quantity` and `jobMaterialId` set.
- The `Shelf` path is unchanged.
- **Retries:** the posting is already idempotent through `jobMaterialScrap.idempotencyKey`, so a retry does not lower the issued quantity twice.

### MES

**`material-requests.tsx` card**

| Area | Content |
|---|---|
| Header | Requester (avatar + name) and age. |
| Second line | The station, in bold. |
| Item row | Thumbnail, part number and name, plus the quantity (`× 4`). |
| Bin chips | The first three bins as `A-03 · 12`, then `+N more`. A red "No stock at this location" when there are none. |
| Footer | The job and operation, truncated last. |

The line feed board uses the same card component for requests.

**Deliver drawer** (it replaces the inline Resolve button for item requests)
- **Bin list:** radio rows of bin name and on-hand, from the loader data. With one row, it is selected automatically.
- **Bin scan:** `useKeyboardWedge` matches a scanned bin name or id against this request's bins only. Anything else shows "That bin doesn't hold this part".
- **Tracked item:** `TrackedEntityPicker` limited to the chosen bin. It loads one item's lots when the drawer opens.
- **Quantity:** prefilled with the request's quantity and capped at the bin's on-hand. The server checks again.
- **Submit:** posts to `line-feed.$materialRequestId.resolve.tsx`, which validates with zod and calls `erpPosting("issue", { type: "resolveMaterialRequest", … })`.
  - **Permission:** delivering requires `inventory.pickingLists: Update`. A note-only request keeps today's rule (the requester or an inventory editor).
- No `useEffect`: the drawer state is local, and the selection is derived.

**`NeedMaterialModal`**
- Adds a quantity field.
- Sends `jobMaterialId` when the operator picks one of the job's materials.

### Out of scope
- A "Cancelled" status.
- Partial delivery: one resolve closes the request.
- Bin scanning in picking.

## Tasks

Phase A — database
- [ ] 1. Migration: the new `materialRequest` columns and FK, plus `get_material_request_bins`. Run `pnpm db:migrate`, `pnpm run generate:types`, the `@carbon/database` typecheck, and `pnpm db:check:datasets` / `db:check:backups`.
- [ ] 2. `createMaterialRequest` takes `quantity` and `jobMaterialId`. Extend `material-request.test.ts`.

Phase B — ERP posting
- [ ] 3. Extract `issuePartToOperation` and the tracked-to-operation core from `issueMaterial` with no change in behavior. The existing issue tests stay green.
- [ ] 4. Add the `resolveMaterialRequest` input to `postings.ts` and `MES_POSTINGS.issue`, and its case. Tests:
  - It issues from the chosen bin and resolves.
  - A second call posts nothing.
  - A note-only request resolves with no ledger entry.
  - A bin short of stock is refused, and the request stays open.
- [ ] 5. The "Water Spider" untracked scrap reopens the requirement instead of drawing from the shelf. Tests:
  - `quantityIssued` goes down.
  - There is no shelf ledger row.
  - The request carries `quantity` and `jobMaterialId`.
- [ ] 6. `pnpm run generate:mcp`.

Phase C — MES
- [ ] 7. The loader reads the bins alongside the requests and returns a `Map` by item.
- [ ] 8. The `MaterialRequestCard` component, used by both boards.
- [ ] 9. The Deliver drawer: bin list, scan, lot picker and quantity. The resolve route posts through `erpPosting`.
- [ ] 10. The quantity field in `NeedMaterialModal`. Lingui strings, then `/translate`.

Phase D — verify
- [ ] 11. The `erp` typecheck (main agent), the `mes` typecheck, oxlint, and the unit tests.
- [ ] 12. Browser check with the `auth` and `test` skills, with the user's permission. Delete this plan before the PR is ready.
