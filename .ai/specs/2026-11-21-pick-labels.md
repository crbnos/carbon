# Pick labels: a label for each picked line

> Status: in-progress (built, with unit and integration tests; not merged, and not yet printed on a Zebra)
> Author: Snehil Sundriyal
> Date: 2026-11-21

## TLDR

A picker can print a label for a picked picking list line. The label names the
job, the customer, the part, the picked item and the quantity picked. It also
names where the material goes: the operation and its work center. A QR code
opens the operation in the MES. The label works for every tracking type, untracked
included. It is a new document type, `pickLabel`, with the source document
`PickingListLine`. It prints through the existing print queue and printer
routing, and it downloads as ZPL or PDF when no printer is set up. This spec
adds the manual print only. An automatic print on Pick is a follow-up that
needs a company setting.

## Overview diagram

```mermaid
flowchart LR
    A["MES picking list line<br/>Pick / Short"] --> B["Print label<br/>PrintButton per line"]:::new
    B -->|printer set up| C["POST /x/print<br/>sourceDocument PickingListLine"]
    B -->|no printer| D["file+/picking-list-line+/$id.label.zpl|pdf"]:::new
    C --> E["print-job task<br/>pickLabel resolver + renderer"]:::new
    E --> F["ProxyBox → Zebra"]
    D --> G["getPickLabel<br/>@carbon/database/pick-labels"]:::new
    E --> G
    classDef new stroke-dasharray:4 3
```

## Problem Statement

A shop kits material per job. Example: a person in the hardware room counts
20,000 self-clinching nuts for job J000123, bags them, and takes the bag to the hardware
insertion station. A picking list fits this flow. The picker works the job's
list in the MES, and the pick moves the stock to the station's lineside bin.

The bag has no label. The picker writes the job number and the count on a
sticky note.

The picking list's **Print travelers** button does not help. It prints the
serial or batch units of the jobs on the list (`getPickingListTravelerEntities`),
not the picked material. A job whose part is untracked prints nothing ("No
travelers found").

Batch tracking on the hardware is not a fix. A batch label shows the item, the
quantity and the batch number, but not the job. Batch tracking also adds a
batch number at each receipt and an explicit issue at each operation, because
Carbon does not backflush tracked materials.

## Proposed Solution

1. Add the document type `pickLabel` (display name "Pick Label") to
   `documentTypeRegistry`, with the source document `PickingListLine`. It has a
   built-in ZPL renderer and a default format of ZPL.
2. Map the `PickingListLine` source to the `inventory` printer context, the same
   as `PickingList`.
3. Add one read, `getPickLabel(client, { pickingListLineId, companyId })`, in
   `@carbon/database/pick-labels`. The print task and the MES download routes
   both use it.
4. Add the renderers `generatePickLabelZPL` and `PickLabelPDF` in
   `@carbon/documents`. They share one layout function, as the kanban card does.
5. Add the MES download routes `file+/picking-list-line+/$id.label[.]{zpl,pdf}.tsx`.
6. Add a **Print label** `PrintButton` to each MES picking list line that has a
   quantity picked. The button is a printer icon whose accessible name is
   "Print label".

### What the label prints

| Field | Source |
|---|---|
| Job | `jobs.jobId` (the `jobs` view) |
| Customer | `customer.name` of the job (`jobs` → `customer`) |
| Part | `jobs.itemReadableIdWithRevision` |
| Item and name | `item.readableId`, `item.name` of the line |
| Quantity | `pickingListLine.quantityPicked` and the unit; a Short line prints `SHORT: {picked} of {to pick}`. Too long for one line, it breaks onto two: `SHORT: 18000` / `of 20000 EA`, or `QTY: 1234567890` / `CARTON` when the quantity and the unit do not fit. A half still longer than the column is cut, which takes a very long number or unit |
| Deliver to | `To: {work center name}` (else the lineside storage unit name), then `Op {jobOperation.order} {process.name}` on its own line. With neither a work center nor a lineside storage unit, the operation takes the `To:` line |
| Due | `jobs.dueDate`, in the company's date format |
| Picked by | who made the line's newest pick: the `createdBy` of its Pick `trackedActivity` for a serial or batch item, or, for an untracked item, of the item ledger leg the pick wrote into its lineside bin |
| Picking list | `pickingList.pickingListId`, small |
| QR code | `{MES URL}/x/operation/{jobOperationId}`; no code when the line has no operation |

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Unit of print | One label per picking list line | A line is one bag of one item for one job. The source document id is the line id, so a print job reads one row. |
| New document type, not `productLabel` | `pickLabel` | `productLabel` is a label for a tracked entity. Its data shape (`ProductLabelItem`) has no job, customer or destination. Its template slots are `serialLabel` and `batchLabel`. |
| Label template slot | None in this change | `labelTemplate.labelType` has a CHECK constraint. A new slot needs a migration. The built-in layout covers the need. A slot can follow. |
| Smallest media | 3" x 2" (`canHoldPickLabel`), the same rule as the kanban card (`isAtLeast3x2`, shared) | The label has up to 10 lines (9, and a second quantity line when it wraps) and a QR code. A 2" x 1" label cannot hold them. A ZPL print on smaller media fails with a message that names the media size. A PDF on smaller media prints at 4" x 2" (`pickLabelPageSize`). |
| Automatic print on Pick | Not in this change | Every company would get a new print on every pick. That changes behavior. It needs a company setting (a `companySettings` column). It is the follow-up below. |
| Due date and quantity format | The company's formats (`getCompanyFormats`): `formatDocumentDate` for the due date, `formatDocumentQuantity` for the quantities | A label is read beside the company's other documents, which print in those formats. The print task runs on a server with no user locale, so the company setting decides. A calendar date needs no time zone. |
| Print permission | Inventory → Picking Lists (`inventory.pickingLists`, View), the registry's `viewPermission` | Printing checks the page that owns the source document, as the packing slip and the sales invoice do. The print task reads as the service role. The MES downloads check the MES Picking screen (`mes.picking`, View); their reads also need `inventory.pickingLists` through row-level security. |
| No job or item, no label | `getPickLabel` answers no label when the line's job or item cannot be read | A label without them names nothing to deliver; an empty job or item id would print a blank line. |
| Picked by | The `createdBy` of the newest row the pick inserted: for a serial or batch item, a Pick `trackedActivity` naming the line; for an untracked item, the positive item ledger leg into the line's lineside bin (`documentLineId` = the line) | Nothing edits those rows after the pick. `pickingListLine.updatedBy` is also written by a return of leftover material, an unpick, a cancel and a Short. The MES writes `createdBy` with the effective user (the Console Mode operator). No migration: the line has no `pickedBy` column. |

## Data Model Changes

None. `printJob.sourceDocument` is `TEXT`, so `PickingListLine` needs no
migration.

## API / Service Changes

- `packages/database/src/pick-labels.ts` (new, exported as
  `@carbon/database/pick-labels`): `getPickLabel`.
- `packages/printing/src/registry.ts`: the `pickLabel` entry, and its test
  `src/registry.test.ts`. `@carbon/printing` gains a test runner for it: a
  `test` script, a `vitest.config.ts`, and `vitest` from the catalog.
- `packages/printing/src/assignments.ts`: `PickingListLine` → `inventory`.
- `packages/jobs/src/inngest/functions/tasks/print-job/`: `resolvePickLabelData`
  (`resolvers.ts`), the `pickLabel` case (`index.tsx`), and `renderPickLabel`
  (`renderers.tsx`).
- `packages/documents/src/zpl/PickLabelZPL.ts` (new) and
  `packages/documents/src/pdf/PickLabelPDF.tsx` (new). `pickLabelPageSize` in
  `PickLabelZPL.ts` chooses the PDF page. `requireZplLabelMedia`
  (`renderers.tsx`) checks the media of a ZPL print, for the kanban card too.
- `packages/documents/src/zpl/label-fit.ts` (new): the text fitting and the
  3" x 2" rule, shared with the kanban card.
- MES: two file routes, two `path.to.file` entries, and the line button.

## Closest Sibling

The kanban card. It is a hand-built label with a fixed layout. Its ZPL and PDF
renderers read one layout function (`getKanbanLabelLayout`). It has a minimum
media size (`canHoldKanbanLabel`) and one QR code that opens a page. Files
copied:

- `packages/documents/src/zpl/KanbanLabelZPL.tsx` → `PickLabelZPL.ts`
- `packages/documents/src/pdf/KanbanLabelPDF.tsx` (thermal branch) → `PickLabelPDF.tsx`
- `packages/documents/src/zpl/kanbanLabelZPL.test.ts` → `pickLabelZPL.test.ts`
- `resolveKanbanData` / `renderKanbanCard` in the print task → `resolvePickLabelData` / `renderPickLabel`

The MES download routes copy `file+/picking-list+/$id.travelers[.]{zpl,pdf}.tsx`.
Deviations: the pick label has no letter-sheet layout. A PDF prints one label per
page at the media size, or at 4" x 2" when the media is smaller. The PDF route
renders a PDF at every size. The travelers PDF route sends a size with ZPL to
its ZPL route, so the download modal's PDF button downloads ZPL. The ZPL route
sends a size with no ZPL to the PDF route; the download modal never asks for
one.

## UI Changes

MES picking list (`x+/picking.$pickingListId.tsx`, `PickLineItem`): a
**Print label** `PrintButton` (`context="inventory"`, `size="lg"`) next to the
line's actions. It shows when the line has `quantityPicked > 0` and neither
the line nor its list is Cancelled, also after the list is Completed. With no
printer set up, the button opens the existing download modal with the new file
routes.

## Acceptance Criteria

- [ ] An untracked picked line prints a label with the job, the customer, the part, the item, the quantity picked and the operation.
- [ ] A Short line prints `SHORT: {picked} of {to pick}`.
- [ ] The QR code opens `/x/operation/{jobOperationId}` in the MES.
- [ ] The label fits 3" x 2" and 4" x 2" media; a ZPL print on 2" x 1" media fails with a clear message.
- [ ] User text with `^`, `~` or `_` is escaped in the ZPL.
- [ ] With no printer, the button downloads the ZPL or the PDF.
- [ ] A line, or a line on a list, that is Cancelled has no label: the button hides, and the downloads answer 404.
- [ ] No behavior changes for existing picking lists, travelers or labels.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| No row names the picker | Low | An untracked pick written before the item ledger named the line has none: the label prints no "By", never a guess. After a return of leftover material the label still names the picker. After a partial unpick it names who made the newest pick; a line with nothing left picked has no label. |
| An MES download reads as the person | Low | Row-level security hides the item ledger from a person who holds neither Inventory → Quantities (View) nor Accounting → Reporting (View): their download of an untracked line's label prints no "By". The print job reads as the service role and prints it. |
| The customer is hidden from the person downloading | Low | The job's customer is read through the `jobs` view as the caller: row-level security hides it from a person without Sales → Customers (View), and their MES download prints no customer line. The print job reads as the service role and prints it. |
| The item's tracking type changed after the pick | Low | "By" reads the kind of row the item's current tracking type writes, so it finds none and prints no "By"; never a wrong name. |
| A long customer or item name | Low | Each field is cut to the text column by its count of characters, as on the kanban card. The PDF also holds each line to its column by measured width and ends it with "…". The ZPL does not: a run of wide letters, such as "WWWW", can reach the code. |
| The MES and the print task on different versions during a deploy | Low | An older MES print route has no pick label permission and can queue a pick label without the Picking Lists check. A newer MES can answer "Print job queued" to an older task, which has no pick label and records nothing. The print task does not check the permission again. |
| A printed label's copy in the Print Manager | Low | The rendered job keeps the customer and the picker. Printing permissions decide who sees or reprints it, not Picking Lists access. Removing a person's access or cancelling the line leaves the copy. |
| A printer route with no media size | Low | The print task reads it as 2" x 1" (`DEFAULT_MEDIA_SIZE_ID`). A ZPL print fails and names `label2x1`. A PDF prints at 4" x 2". The kanban card does the same. |
| A print of a line that has no label when the task runs | Low | `/x/print` answers "Print job queued" before the task runs. The task then finds no label and queues no job, so the Print Manager shows nothing. |
| Avery 5163 in the download dialog | Low | It gives one 4" x 2" page, not a sheet of labels. |

## Follow-ups (not in this change)

- **Automatic print on Pick and Short.** A company setting (for example
  `companySettings.pickLabelOnPick`). If it is on and the location's inventory
  printer has auto-print on, the MES and ERP pick paths queue `print-job` for
  the line. They queue it after the pick, in a try/catch. It copies
  `printTravelersOnStart`. The 30 s auto-print dedupe keys on the line id, so a
  pick right after an unpick of the same line can skip a print.
- **A `pickLabel` template slot** for BinderyPress templates.
- **ERP picking list line action** for the same label.
- **Tell the picker when a print cannot fit the media.** A ZPL print on media
  smaller than 3" x 2" fails in the Print Manager, as the kanban card does. The
  failure names the media. The button does not tell the picker.
- **Offer only sizes that hold a pick label in the download dialog.** It
  offers sizes below 3" x 2"; the ZPL download of one answers 400.
- **Central European letters on the kanban card's PDF.** It prints in the
  built-in Helvetica, which prints other characters for "ł" and "ś".
- **A built-in font first in `getSafeFontFamily`'s stack.** react-pdf falls
  back only from a font that lacks a glyph. The built-in fonts claim "ś", so
  a document set to Helvetica, Times-Roman or Courier never falls back.

## Open Questions

- The printing maintainers have not yet signed off on three choices:
  `packages/printing/AGENTS.md` asks first. The choices are the registry entry,
  the `PickingListLine` → `inventory` assignment, and the print permission.
- Should the print task check the permission again, so that a version
  difference between the MES and the task cannot skip it?
- Do rendered jobs in the Print Manager need their own access rule? They keep
  the customer and the picker.
- The follow-ups need a maintainer decision.

## Changelog

- 2026-11-21: Created.
- 2026-11-21: Implemented. `getPickLabel` reads the line, then the job from the `jobs` view: one select that embeds both is past the client's type inference (TS5114). The download routes default to `label4x2`.
- 2026-12-18: Updated for main after scan to pick (#2580) and printer dpi (#2316). The print task draws the label at the printer route's dpi, like the kanban card. The ZPL code is sized by `fitQrModule` and `qrModuleCount` (`ProductLabelZPL.tsx`), not a third copy of the QR capacity table. The MES routes call `authorize`. The rule `.claude/rules/printing-system.md` became the guide `packages/printing/docs/printing-system.md`, which now names the pick label. Scan to pick writes `updatedBy` too, so "Picked by" holds for both pick paths (superseded on 2026-12-19: "Picked by" no longer reads `updatedBy`).
- 2026-12-19: Review fixes, rebased onto main after the MES picking permission (#2618). A Short quantity too long for the column breaks onto two lines instead of being cut. The PDF download renders a PDF at every size, on the page `pickLabelPageSize` chooses, which the print job uses too. Both downloads need the MES Picking screen (`mes.picking`, View). The due date and the quantities print in the company's formats. "Picked by" reads the rows the pick inserted, not `updatedBy`, which a return of leftover material overwrites. The text fitting and the 3" x 2" rule are shared with the kanban card (`label-fit.ts`). `PickLabel` (`@carbon/database/pick-labels`) is the one type of a label's fields.
- 2026-12-19: Second review pass. Printing a pick label needs the MES Picking screen, as downloading does (`viewPermission`; superseded by the third pass: printing checks `inventory.pickingLists`). The MES downloads log a warning on each size they refuse. A line whose job or item cannot be read has no label. The print task branches on the format once, and the 3" x 2" message is one helper with the kanban card's. Test fixtures use made-up ids.
- 2026-12-19: Third review pass. Printing a pick label checks `inventory.pickingLists`, the page that owns the source document. The MES downloads still check the MES Picking screen. A line on a Cancelled list has no label, and its button hides. `requireZplLabelMedia` reads the media itself and names an unknown media size. `PickLabelZPL.tsx` became `PickLabelZPL.ts`, so the test-weight check can mutate it. New download tests cover the 404, the ZPL-to-PDF redirect and the 4" x 2" page.
- 2026-12-19: Bot review fixes. The PDF prints in Inter through `getSafeFontFamily`, so "ł" and "ś" print; the built-in Helvetica printed other characters. Each PDF line stays inside its column by measured width and ends in "…". Each layout line names its column width.
