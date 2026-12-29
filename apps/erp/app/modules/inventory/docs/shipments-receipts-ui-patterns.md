# Shipments and Receipts

The shipment and receipt documents: their routes, their pages, and the posting each one runs by source document.

## The rules are the test titles

```bash
# Posting, void, create, tracking, guards (run on every pull request)
cd tests && pnpm exec vitest list integration/inventory/post-shipment integration/inventory/post-receipt \
  integration/inventory/shipment integration/inventory/receipt integration/inventory/return-shipment \
  integration/inventory/inventory-document-guards integration/inventory/create-receipt
# Journal builders, serial boxes, shippable statuses
cd apps/erp && pnpm exec vitest list app/modules/inventory/inventory.receipt-posting-lines \
  app/modules/inventory/inventory.shipment-posting-lines app/modules/inventory/inventory.utils \
  app/modules/inventory/inventory.models app/modules/inventory/inventory.receipt-serial-editor
```

- What a browser test can do with a receipt: `tests/e2e/records/inventory/receipt.ts`. Browser tests run in CI only on demand (a `/e2e` comment), not on every pull request.
- Rentals: `tests/integration/sales/create-rental-agreement.test.ts`. Inspection on receipt: `tests/integration/quality/inspection-hold-edges.test.ts`.
- A post against draft edits in flight, a failed serial save's cleanup and a split against an edit: `tests/integration/inventory/receipt-serial-entry.test.ts`.

## Draft writes and the post

- These draft writes take the receipt `FOR SHARE`, then the line `FOR UPDATE`, and check under that lock that the receipt is still Draft: a received quantity edit (`updateReceiptLines`), a serial save (`saveReceiptSerialBox`, `saveReceiptSerialProperties`, both through `holdReceiptLine`), a split and a line delete (`deleteDraftReceiptLine`). A line that a write waited for and that is gone reads as not found.
- Batch saves (`setReceiptLineBatch`), return-unit assignment (`assignReceiptReturnEntity`, `removeReceiptReturnEntity`) and fixed-asset line edits (`updateReceiptFixedAssetLine`) check the status without that lock. A post can claim the receipt between their check and their write.
- A post checks the draft without a lock, then claims it (`claimReceiptForPosting`). Under the receipt's `FOR UPDATE` it reads the receipt, all its lines, its fixed asset lines and their order lines again (`readReceiptPostingState`, the same read the checks used), and refuses, writing nothing, when any of them changed. A line missing a serial refuses and keeps every serial on the draft.
- Each claim marks the receipt with a new `updatedAt` and returns it (`claim`). The posting refuses, under the receipt's lock, unless the receipt is still Pending under that mark (`refuseLostReceiptClaim`). A second post of the receipt takes it over, so the first refuses. A failed post returns the receipt to Draft only while its own mark is still the receipt's (`releaseReceiptClaim`), so it never reopens a receipt another post holds. A receipt a stopped post left Pending is taken over by the next post.
- Serial units past a line's quantity stay on the draft until the post commits. The claim names them (`surplusIds`); the posting moves none of them and releases them in its own transaction (`surplusSerialIds`), so a post refused after the claim keeps them.
- A purchase order receipt posts only while its order lines are as both the over-receipt check (`checkedPurchaseOrderLines`) and the posting read them. Under the order lines' lock (`refuseUncheckedPurchaseOrderLines`), each line the receipt receives must still hold the fields the posting built its writes from and the quantities the check saw, including a line the posting's read left out of its writes. Another receipt, or an order edit after the check (even one changed back), refuses this one.
- A warning is accepted only with the `acknowledgement` the post returned with it; the post modal sends it back with `acknowledged`. `acknowledged` alone, or a value for a different draft or different warnings, gets the current warnings again. A value sent when the draft no longer raises a warning is refused as a changed draft.
- A serial save that fails (a duplicate saved by another line meanwhile) rolls back to a savepoint and empties the box in the same transaction (`failed`). A later save to that box waits for it and is not undone.
- Each serial keeps its own expiration date. The serial editor sends a date only as that unit's own (`expiryDateScope: "unit"`); a save without a date keeps the saved one. A date sent without the scope came from a page that showed one date for the line, and is refused for a unit whose own date differs while the line's units carry different dates (`planSerialExpiryWrite`).
- The receipt's tracking is read whole, in id order past the API's row cap (`getReceiptTracking`). A failed read stops the page and the post dialog; it is never shown as a receipt without units.
- The lines' editor shows the server's units with the person's unconfirmed edits on top (`serialBoxesOf`), and counts its saves in flight and their failures (`createReceiptSaveTracker`, `useReceiptSaves`), so a whole-draft action waits for them.
- A Draft purchase order receipt imports supplier serials from a CSV (`ReceiptSerialImportModal`, `$receiptId.import-serials.tsx`). Preview and Apply require View and Create on receipts. Apply also requires Edit when the received quantity changes. The browser matches columns locally (`matchReceiptSerialImportHeaders`). Preview waits for the editor's saves and stops on any failure. The wizard stays open until the receipt shows the applied quantities, serials and dates.

## Rules no test proves yet

- Two saves of one receipt line's serial boxes run one after the other (`saveReceiptSerialBox`).
- Two voids of one receipt at once reverse it once (`lockPostedReceipt`).
- A shipment post warns for each untracked line whose bin holds less than it ships, naming the bins that hold the item (`shipmentStockWarnings`).
- A void copies the posting's journal line dimensions onto the reversing lines, by position.
- Lowering a Draft receipt line's received quantity releases its extra serials in the same transaction (`releaseReceiptSerialEntities`).

## Where to start reading

- Every route calls one operation in `inventory.server.ts` (`createShipment`, `updateReceipt`, `postShipment`, `voidReceipt`, ...). The route only parses the form.
- Create and re-source: the `create` posting, `createDocument` (`shared.service.ts`), through `invokeCreate`.
- Post and void: `postShipment`, `postReceipt` (`inventory.service.ts`), which branch on `sourceDocument`.
- Journal lines: `buildPurchaseReceiptJournalLines`, `buildSalesShipmentJournal`, `buildReturnShipmentJournal`.
- Contract deliveries: `postContractShipment` (`apps/erp/app/modules/inventory/inventory.service.ts`).
- Which tracked units a line may take: `shippableEntityStatuses` (`inventory.utils.ts`).

## Domain terms

- Pending — a transient posting state, not a stage. The operation sets it before the posting and back to Draft on failure.
- Posted is a record — a posted document's location, source and lines are locked; delete is refused once `postingDate` is set.
- Create, not upsert — a new document runs the `create` posting, which numbers it and copies the source's lines. A header save re-runs `create` when the source or location changed.
- One Draft — Receive on an order opens its oldest Draft receipt. A rental agreement and a customer contract each allow one Draft shipment (partial unique indexes).
- Source kept — a rental or contract document keeps its source; both source fields are read-only.
- Tag — a tracked unit's `Shipment` and `Shipment Line` attributes. A tag must name a live line of its shipment; every delete or rebuild of lines clears them (`clearShipmentTags`).
- Serial box — a receipt serial is keyed by its line and index, not by the number. The server, not the page, decides a duplicate; the page saves on blur only.
- Tracked source bin — a serial or batch ships from the bin it holds stock in, not the line's bin. An untracked return line takes held units first (see `apps/erp/app/modules/inventory/docs/inventory-system.md`).
- Shipped on — the day a sales order shipment left, chosen in the post modal (today by default). Its stock, cost of goods, journal and packing slip take it; a past day must be in an open period on or after the accounting cutover (`pastShipmentDate`). A rental or contract shipment asks the day it was delivered instead.
- Contract delivery — a `Customer Contract` shipment of part CLINs. It moves no stock and writes no journal; a Fixed Price delivery moves billing. Its packing slip prints as a Receiving Report.
- Invoiced receipt — a receipt a purchase invoice created for its lines on no purchase order. It posts with the invoice, whose posting then holds the stock rows under the invoice's id. With a serial or batch part it stays Draft, and `postInvoicedReceipt` posts it under the receipt's own id: stock in, Dr inventory / Cr work in process, no cost layer (the invoice wrote it). `voidInvoicedReceipts` takes it back inside the invoice's void.
- Only some sources post — the source enums list more values than the postings handle. A receipt from another source is refused; a shipment from one posts nothing.

## Never

- Write a shipment or receipt from a route. Call the operation; it is the permission gate, because the postings run as the service role.
- Evaluate item or storage rules on a line edit; rules run at post.
- Let the post modals, the line inputs and `lines.tracking` disagree on a unit's status. All three read `shippableEntityStatuses`.
- Hardcode a document URL; use `path.to`.
- Show a posting refusal as a plain `Error`; throw a refusal from `@carbon/errors` (`ValidationError`) so the dialog shows its words.

## How it connects

- purchasing — a receipt advances the order line and status, and may update lead times and prices (`updatePurchasedPrices`).
- sales — a shipment advances the sales order; rentals and contracts post through their own branches.
- quality — an inspected line goes On Hold and opens an inspection lot (`apps/erp/app/modules/quality/docs/inspection-system.md`).
- service — a Return for Service line opens a service job (`apps/erp/app/modules/service/docs/service-jobs.md`).
- accounting — the journals are Provisional before the accounting cutover; the cutover backfill calls the same journal builders.
- production — an outside processing receipt completes its operation and costs the job.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Inventory module: `apps/erp/app/modules/inventory/AGENTS.md`
- Rentals and contracts: `apps/erp/app/modules/sales/AGENTS.md`
- Tracked units: `apps/erp/app/modules/inventory/docs/traceability-model.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/shipments-receipts-ui-patterns.md`, which loads for those files and points here.
