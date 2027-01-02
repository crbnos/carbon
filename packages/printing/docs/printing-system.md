# Printing system

Labels and documents printed from a queue of `printJob` rows: generated and delivered by two Inngest functions, rendered by `@carbon/documents` (or a BinderyPress template), sent to a printer through ProxyBox.

## The rules are the test titles

```bash
# When a unit's label and a picking list's travelers print, and the claim
cd tests && pnpm exec vitest list integration/production/traveler-print-claim
cd packages/database && pnpm exec vitest list src/travelers
# Printer routes: API key, media size, delete
cd apps/erp && pnpm exec vitest list app/modules/settings/settings.printer-route
cd tests && pnpm exec vitest list integration/settings/settings-operations
# ZPL renderers; label sizes and dpi
cd packages/documents && pnpm exec vitest list src/zpl
cd packages/utils && pnpm exec vitest list src/labels
# A partial ID tag: what the generate function resolves, and the deliver
# function's tag check and print record
cd tests && pnpm exec vitest list integration/mes/partial-id-tag-print
# The pick label: its layout, its PDF, when a line has one, its read, who picked, and the MES downloads
cd packages/documents && pnpm exec vitest list src/labels src/pdf/PickLabelPDF
cd packages/database && pnpm exec vitest list src/pick-labels
cd tests && pnpm exec vitest list integration/inventory/pick-label
# The page a user needs to print a document
cd packages/printing && pnpm exec vitest list
```

The generate function for every other document, the deliver function for every other document, the printer cache and routing have no tests.

## Rules no test proves yet

- All of a run's job writes, the 30-second dedupe and the printer lookup sit in one step, `create-print-jobs`. A write outside it runs again on each later step, and then only a document's first label prints.
- A delivery timeout is not retried: the label may already have printed.
- A deliver event runs once per print job id, and only the delivery that moves a job from queued to printing sends it.
- A built-in label is drawn at the printer route's dpi; a BinderyPress template and an interactive download are drawn at 203 (`withLabelDpi`).
- `reprintPrintJob` refuses a ZPL job for a printer at another dpi: the row keeps only the finished content (`canResendToPrinter`).
- A long QR value shrinks its module until it fits the label (`fitQrModule`).
- A label type with no built-in renderer and no template fails the job, naming the label type and media size that need a template.
- The ProxyBox API key never leaves the server: it is read with the service role (`getPrinterApiKey`) only by delivery and `testPrinterRoute`. It is not stored on the job: delivery finds the route by the job's `printerUrl`, so a changed key applies to the next delivery.
- Both shells read printer routes as the system through `getPrinterChoices`, which returns no `printerUrl`, so printing a label needs only View on the source document's page, which `apps/mes/app/routes/x+/print.tsx` checks. Settings › Printing only manages printers.

## Where to start reading

- Generate: `packages/jobs/src/inngest/functions/tasks/print-job/index.tsx`, then `printers.tsx`: one printer per document type (`documentTypePrinters`) reads the source (`resolvers.ts`) and returns each document with its description, its template data and its built-in render. A new document type is one entry there.
- Deliver: `packages/jobs/src/inngest/functions/tasks/print-job-deliver.ts`.
- Which printer: `getPrinterContextForSource`, `resolveContextAssignment`, `getCachedPrinterConfig` (`packages/printing/`).
- Should a completed unit print a label: `shouldPrintOperationLabel` (`@carbon/database/travelers`), called by `printOperationLabel` (`@carbon/lib/production/operation-label`), which the MES's `autoPrintOperationLabel` and the ERP's `completeTrackedOperation` bind to their print queue.
- Travelers: `claimTravelerPrint`, `releaseTravelerPrintClaim`, `printTravelersOnStart` (ERP `inventory.service.ts`, MES `services/printing.server.ts`).
- A partial ID tag's label, for the print task and the MES downloads: `loadPartialIdTagLabels` (`packages/lib/src/partial-id-tag-label.server.ts`), read by `resolvePartialIdTagData`, which answers a void or deleted tag with a refusal, not a read failure. Who printed a tag: `recordPartialIdTagPrints` (`packages/lib/src/partial-id-tag-print.server.ts`), called by delivery (`recordDeliveredTagPrint`, in a step after the `deliver` step) once the printer takes a tag's job, the print task's and a reprint's (`reprintPrintJob`) alike, and by the MES downloads once the file is made. The record names the job's `createdBy` (the operator, or the Print Manager's user), the printer route at the job's `printerUrl`, and the job. Delivery first reads the tag again and fails the job of a void or deleted tag without sending it.
- A picked line's label: `getPickLabel` and the rule `pickLabelRefusalOf` (`packages/database/src/pick-labels.ts`), read with the company's formats by `loadPickLabelDocument` (`@carbon/lib/pick-label-document.server`), drawn by `generatePickLabelZPL` and `PickLabelPDF` from one layout, `getPickLabelLayout` (`packages/documents/src/labels/`).

## Domain terms

- Source document → document types — `documentTypeRegistry`: a source (Receipt, Shipment, Kanban, StorageUnit, PickingList, PickingListLine, PartialIdTag, …) maps to `productLabel`, `pickLabel`, `kanbanCard`, `storageUnitLabel` or `partialIdTag`, each with a default format. A `partialIdTag` is always a 4x6 tag, whatever the printer's media size: `renderPartialIdTagLabels` (`packages/lib/src/partial-id-tag-render.server.ts`) renders it for the print task and the MES downloads alike.
- Label template — a company's BinderyPress template id per label type and media size (`labelTemplate`). A `productLabel` is a serial or a batch label by the item's tracking type (`getLabelTemplateType`). A template is used only when `BINDERY_PRESS_API_KEY` is set.
- Traveler — a picking list prints one label per live unit of each job's top-level make method, in serial order (`getPickingListTravelerEntities`).
- Traveler claim — `pickingList.travelersPrintedAt`, set by one conditional update when the list leaves Draft. Only the call that sets it prints.
- Operation label — printed at the first operation of a make method unless a printed traveler already carries it, and at the last operation of the top-level make method when the item's serial sequence asks for it.
- Kanban card in ZPL — needs media of at least 3" x 2" (`canHoldKanbanLabel`); a PDF printer with smaller media prints the company's `kanbanLabelSize`.
- Pick label — one label per picked picking list line (`pickLabel`, source `PickingListLine`, the inventory context), for every tracking type: the job, its customer and part, the item, the quantity picked (`SHORT: picked of to pick` on a Short line) and the operation it goes to, with the due date and quantities in the company's formats and who made the pick. Its QR code opens the operation in the MES. A line has none when nothing is picked on it, when it or its list is Cancelled, or when its job or item cannot be read; the read names which (`PickLabelRefusal`), a download answers 404 with it and a print records it as a failed job. Printed by hand only, and it has no label template slot. In ZPL it needs media of at least 3" x 2" (`canHoldPickLabel`). A PDF, printed or downloaded, is one page at the media size, or 4" x 2" when the media cannot hold one (`pickLabelPdfPageSize`). Printing it needs Inventory → Picking Lists (`inventory.pickingLists`, View), the page that owns the line. The MES downloads need that page and the MES Picking screen (`mes.picking`, View), and then read the line as the service role, like the print job: a download is the printed label, customer and picker included.
- Unsent job — a completed job with an empty `printerUrl` was never sent: no printer was found (no location on the request, or no route assigned). Its content waits for a reprint (`processDocumentType`).
- Job retention — the daily cleanup (`packages/jobs/src/inngest/functions/scheduled/cleanup.ts`) deletes completed jobs after 30 days and failed jobs after 90. A job still generating, queued or printing is never deleted.

## Never

- Write a print job outside the `create-print-jobs` step, or give either print function retries.
- Let a print failure throw out of the business operation that queued it: wrap the auto-print in a try/catch.
- Add a path that completes a serial or batch unit without calling `printOperationLabel`: it mints serials with no label.
- Print travelers without `claimTravelerPrint`, or keep a claim whose enqueue failed (give it back with `releaseTravelerPrintClaim`).
- Change a printer route or assignment without `invalidatePrinterCache`.

## How it connects

- inventory — receipt post, shipment post, kanban create, stock-transfer splits and picking lists queue automatic prints through `autoPrint` (`inventory.service.ts`).
- MES — completion paths call `autoPrintOperationLabel`; the ERP's `production_completeOperation` calls `printOperationLabel` for a tracked item; the picking list header has a Print travelers `PrintButton`, which ignores the claim, and each picked line a Print label `PrintButton`. The tag route queues one print job per partial ID tag it saves (`savePartialIdTags`): `apps/mes/app/components/JobOperation/docs/partial-id-tags.md`.
- settings — `savePrinterRoute`, `removePrinterRoute`, `assignPrinter`, `testPrinterRoute` (`settings.server.ts`); assignments live in `companySettings.printing`.
- documents — the PDF and ZPL renderers; the `trackingLabel` template drives product labels (`packages/documents/docs/document-template-customizer.md`).
- file routes — `apps/erp/app/routes/file+/*/…labels[.]{pdf,zpl}.tsx` and the MES's `apps/mes/app/routes/file+` download labels when no printer is set up.
- Labelary — the print jobs table (`apps/erp/app/modules/settings/ui/Printing/PrintJobsTable.tsx`) previews a ZPL job by posting its content from the browser to the public Labelary API.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/printing
pnpm exec turbo run typecheck --filter=@carbon/jobs
```

## Design records

- The package: `packages/printing/AGENTS.md`
- Kanban labels: `apps/erp/app/modules/inventory/docs/kanban-system.md` (Labels)

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/printing-system.md`, which loads for those files and points here.
