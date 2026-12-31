# Kanban System

Scan cards that replenish an item at a location: a Buy card adds a purchase order line, a Make card makes a job, a Transfer card releases a stock transfer. A Transfer card can also fire by itself below a level.

## The rules are the test titles

```bash
# Scans, keys, replenishment and the level
cd tests && pnpm exec vitest list integration/inventory/kanban
# The level math and the transfer lines
cd packages/database && pnpm exec vitest list src/stock-transfer
# The validator
cd apps/erp && pnpm exec vitest list app/modules/inventory/inventory.models -t kanbanValidator
# The printed card
cd packages/documents && pnpm exec vitest list src/zpl/kanbanLabelZPL
# Start and Complete scans on the shop floor
cd apps/mes && pnpm exec vitest list app/utils/kanban
```

- The projected quantity, the breach set and the two CHECK constraints are proven in `tests/integration/sql/kanban-replenishment-level.test.sql` (it runs in CI with the integration tests (`crbn test --integration`); its header has the command to run it alone).
- MES Start and Complete scans: `tests/integration/mes/operation-writes.test.ts` (titles start "a kanban").

## Rules no test proves yet

- A kanban insert with no number gets the next `kanban` sequence number (`set_kanban_readable_id`); a set number never changes, a NULL one may be filled (`prevent_kanban_readable_id_change`).
- Saving a kanban that names a non-nettable storage unit is refused; an update checks only a unit it sets (`refuseNonNettableKanbanUnits`).
- A Buy or Make kanban saves no From storage unit and no level (`upsertKanban`).
- A job that completes or is cancelled is unlinked from its kanban (`sync_job_complete_or_canceled`).
- A Make kanban prints three cards (Create, Start, Complete); Buy and Transfer print one (`resolveKanbanData`).
- A new kanban prints its cards when the `kanban` print context has Auto-print on (`createKanban`).

## Where to start reading

- What a scan does: `scanKanban` (`inventory.server.ts`).
- Every Transfer replenishment, scan or level: `replenishKanban` (`inventory.service.ts`).
- The level wake-ups: `queue_kanban_level_checks`, `sync_kanban_level_check`, `util.sweep_kanban_levels`, then `kanbanLevelCheckFunction` (`packages/jobs/src/inngest/functions/tasks/kanban-level-check.ts`).
- The card: `kanbanLabelCode` and `getKanbanLabelLayout` (`packages/documents/src/zpl/KanbanLabelZPL.tsx`).

## Domain terms

- Kanban number — `kanban.kanbanId`, the readable `KB` number on the card. `stockTransfer.kanbanId` is the foreign key to `kanban.id`, the same split as `job.jobId`.
- Replenishment system — `kanbanReplenishmentSystem`: Buy, Make, Transfer. It is not the item's replenishment enum, and Transfer never reaches planning.
- Storage units — on a Transfer kanban `fromStorageUnitId` is the source and `storageUnitId` the destination. They must differ.
- Projected quantity — on-hand at the To unit plus the outstanding quantity of every transfer into it that is not Completed, Draft included (`get_kanban_projected_quantities`).
- Level signal — a Transfer kanban with `replenishmentLevel` fires strictly below the level and moves the fewest whole kanban quantities that reach it. A scan always moves one quantity, with no level test.
- Collision — a Make scan while the kanban has a linked job. Remove Job on that page only unlinks it.
- Card — one action per card: Create (`order`), Start, Complete. Never put two codes on one card; an operator would scan the wrong one. Start and Complete are Make only.
- Camera scan — a card's link writes at once only when a Carbon page opened it (`Sec-Fetch-Site` `same-origin` or `same-site`): a scanner typing into the MES. Opened any other way (a phone's camera or lens app, Safari opening an iPhone Camera link, a bookmark, a browser that sends no `Sec-Fetch-Site`, a program with an API key), it writes nothing until the person confirms (`mustConfirmScan`). Replenish reads the card as `scanKanban` does (`getKanbanCard`), so it names the card without View on kanbans, and says what it makes (`kanbanReplenishment`). The Start and Complete cards mark themselves before `authorize` and pass the mark and the kanban ID to the MES (`markedToConfirm`), which shows the ID only when a kanban of the company with that ID is linked to the operation's job (`getJobKanban`). Complete says how much it records (`completeScanQuantity`, `completeScanConfirmation`). The confirm stays in the link, so Back, a reload or the return from sign-in asks again. A program replenishes with `scanKanban`.
- Output setting — `companySettings.kanbanOutput` (label, qrcode, url) and `kanbanLabelSize` decide what the list offers and what a label prints on.

### Labels

- A card is printed per action. A printer whose media holds a card (3" x 2" and up, `canHoldKanbanLabel`) prints ZPL or a one-card PDF; a ZPL printer with smaller media fails the job; a PDF printer with smaller or no media prints at the company's `kanbanLabelSize`.
- The QR code is colored by action: black Create, emerald Start, blue Complete. ZPL is black only and relies on the caption under the code.
- `MIN` prints with no unit: `QTY` is in the purchase unit, the level in the stock unit.
- A new field on the card goes through both paths: the print job (`resolveKanbanData`, `renderKanbanCard`) and the route `apps/erp/app/routes/file+/kanban+/labels.$action[.]pdf.tsx`.

## Never

- Call `replenishKanban` for a scan without the scanner's client and `replenishKanbanPermission`; any employee could then create transfers.
- Write a kanban stock transfer anywhere but `replenishKanban`.
- Evaluate storage rules on a kanban transfer; a scan cannot show the acknowledge dialog.
- Return a scan's flash with `data()`; the root flash middleware clears it on the same request. Redirect.
- Add a `kanban` column without recreating the `kanbans` view; it expands `k.*` at creation.

## How it connects

- production — a Make scan creates and may release a job (`releaseCheckedJobs`); see the production guide.
- purchasing — a Buy scan adds a line to the supplier's Draft or Planned order, in the purchase unit.
- inventory — a Transfer card writes a Released stock transfer, partly pickable; non-nettable units are refused (see `apps/erp/app/modules/inventory/docs/inventory-system.md`).
- printing — the `kanban` print context picks the printer; see `packages/printing/docs/printing-system.md`.
- mes — Start and Complete scans open the job's operation.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Inventory module: `apps/erp/app/modules/inventory/AGENTS.md`
- Printing: `packages/printing/docs/printing-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/kanban-system.md`, which loads for those files and points here.
