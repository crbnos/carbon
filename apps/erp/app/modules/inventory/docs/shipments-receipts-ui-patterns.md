# Shipments and Receipts

The shipment and receipt documents: their routes, their pages, and the posting each one runs by source
document.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# Posting, void, create, tracking, guards (run on every pull request)
cd e2e && pnpm exec vitest list database/inventory/post-shipment database/inventory/post-receipt \
  database/inventory/shipment database/inventory/receipt database/inventory/return-shipment \
  database/inventory/inventory-document-guards database/inventory/create-receipt
# Journal builders, serial boxes, shippable statuses
cd apps/erp && pnpm exec vitest list app/modules/inventory/inventory.receipt-posting-lines \
  app/modules/inventory/inventory.shipment-posting-lines app/modules/inventory/inventory.utils \
  app/modules/inventory/inventory.models
```

- What a browser test can do with a receipt: `e2e/ui/records/inventory/receipt.ts`. Browser tests are run by
  hand, not in CI.
- Rentals: `e2e/database/sales/create-rental-agreement.test.ts`. Inspection on receipt:
  `e2e/database/quality/inspection-hold-edges.test.ts`.

Write a title as the rule ("deleting a shipment clears its units' tags"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- Two saves of one receipt line's serial boxes run one after the other; a failed write empties the box
  (`saveReceiptSerialBox`, `clearReceiptSerialBox`).
- Two voids of one receipt at once reverse it once (`lockPostedReceipt`).
- A shipment post warns for each untracked line whose bin holds less than it ships, naming the bins that hold
  the item (`shipmentStockWarnings`).
- A void copies the posting's journal line dimensions onto the reversing lines, by position.
- Lowering a Draft receipt line's received quantity releases its extra serials in the same transaction
  (`releaseReceiptSerialEntities`).

## Where to start reading

- Every route calls one operation in `inventory.server.ts` (`createShipment`, `updateReceipt`,
  `postShipment`, `voidReceipt`, ...). The route only parses the form.
- Create and re-source: the `create` posting, `createDocument` (`shared.service.ts`), through `invokeCreate`.
- Post and void: `postShipment`, `postReceipt` (`inventory.service.ts`), which branch on `sourceDocument`.
- Journal lines: `buildPurchaseReceiptJournalLines`, `buildSalesShipmentJournal`, `buildReturnShipmentJournal`.
- Contract deliveries: `postContractShipment` (`apps/erp/app/modules/inventory/shipment-customer-contract.ts`).
- Which tracked units a line may take: `shippableEntityStatuses` (`inventory.utils.ts`).

## Domain terms

- **Pending** — a transient posting state, not a stage. The operation sets it before the posting and back to
  Draft on failure.
- **Posted is a record** — a posted document's location, source and lines are locked; delete is refused once
  `postingDate` is set.
- **Create, not upsert** — a new document runs the `create` posting, which numbers it and copies the source's
  lines. A header save re-runs `create` when the source or location changed.
- **One Draft** — Receive on an order opens its oldest Draft receipt. A rental agreement and a customer contract
  each allow one Draft shipment (partial unique indexes).
- **Source kept** — a rental or contract document keeps its source; both source fields are read-only.
- **Tag** — a tracked unit's `Shipment` and `Shipment Line` attributes. A tag must name a live line of its
  shipment; every delete or rebuild of lines clears them (`clearShipmentTags`).
- **Serial box** — a receipt serial is keyed by its line and index, not by the number. The server, not the page,
  decides a duplicate; the page saves on blur only.
- **Tracked source bin** — a serial or batch ships from the bin it holds stock in, not the line's bin. An
  untracked return line takes held units first (see `apps/erp/app/modules/inventory/docs/inventory-system.md`).
- **Contract delivery** — a `Customer Contract` shipment of part CLINs. It moves no stock and writes no journal;
  a Fixed Price delivery moves billing. Its packing slip prints as a Receiving Report.
- **Only some sources post** — the source enums list more values than the postings handle; others post nothing.

## Never

- Write a shipment or receipt from a route. Call the operation; it is the permission gate, because the postings
  run as the service role.
- Evaluate item or storage rules on a line edit; rules run at post.
- Let the post modals, the line inputs and `lines.tracking` disagree on a unit's status. All three read
  `shippableEntityStatuses`.
- Hardcode a document URL; use `path.to`.
- Show a posting refusal as a plain `Error`; throw `InvalidInputError` so the dialog shows its words.

## How it connects

- **purchasing** — a receipt advances the order line and status, and may update lead times and prices
  (`updatePurchasedPrices`).
- **sales** — a shipment advances the sales order; rentals and contracts post through their own branches.
- **quality** — an inspected line goes On Hold and opens an inspection lot (`apps/erp/app/modules/quality/docs/inspection-system.md`).
- **service** — a Return for Service line opens a service job (`apps/erp/app/modules/service/docs/service-jobs.md`).
- **accounting** — the journals are Provisional before the accounting cutover; the cutover backfill calls the
  same journal builders.
- **production** — an outside processing receipt completes its operation and costs the job.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Inventory module: `apps/erp/app/modules/inventory/AGENTS.md`
- Rentals and contracts: `apps/erp/app/modules/sales/AGENTS.md`
- Contract deliveries: `.ai/specs/2026-10-21-project-contracts.md`
- Tracked units: `apps/erp/app/modules/inventory/docs/traceability-model.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/shipment+/**`
- `apps/erp/app/routes/x+/receipt+/**`
- `apps/erp/app/modules/shared/shared.service.ts`
