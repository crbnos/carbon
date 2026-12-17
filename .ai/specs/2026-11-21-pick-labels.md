# Pick labels: a label for each picked line

> Status: in-progress (built and unit-tested; not merged, and not yet printed on a Zebra)
> Author: Eric Vallieres (Sound Manufacturing)
> Date: 2026-11-21

## TLDR

A picker can print a label for a picked picking list line. The label names the
job, the customer, the part, the picked item and the quantity picked, and where
the material goes: the operation and its work center. A QR code opens the
operation in the MES. The label works for every tracking type, untracked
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
20,000 PEM nuts for job J000123, bags them, and takes the bag to the hardware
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
tracked materials are not backflushed.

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
   quantity picked.

### What the label prints

| Field | Source |
|---|---|
| Job | `jobs.jobId` (the `jobs` view) |
| Customer | `customer.name` of the job (`jobs` → `customer`) |
| Part | `jobs.itemReadableIdWithRevision` |
| Item and name | `item.readableId`, `item.name` of the line |
| Quantity | `pickingListLine.quantityPicked` and the unit; a Short line prints `SHORT: {picked} of {to pick}` |
| Deliver to | `To: {work center name}` (else the lineside storage unit name), then `Op {jobOperation.order} {process.name}` on its own line |
| Due | `jobs.dueDate` (ISO date, as stored) |
| Picked by | the user in `pickingListLine.updatedBy` |
| Picking list | `pickingList.pickingListId`, small |
| QR code | `{MES URL}/x/operation/{jobOperationId}`; no code when the line has no operation |

### Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Unit of print | One label per picking list line | A line is one bag of one item for one job. The source document id is the line id, so a print job reads one row. |
| New document type, not `productLabel` | `pickLabel` | `productLabel` is a label for a tracked entity. Its data shape (`ProductLabelItem`) has no job, customer or destination. Its template slots are `serialLabel` and `batchLabel`. |
| Label template slot | None in this change | `labelTemplate.labelType` has a CHECK constraint. A new slot needs a migration. The built-in layout covers the need. A slot can follow. |
| Smallest media | 3" x 2" (`canHoldPickLabel`), the same rule as the kanban card | The label has 8 lines and a QR code. A 2" x 1" label cannot hold them. A ZPL print on smaller media fails with a message that names the media size. |
| Automatic print on Pick | Not in this change | Every company would get a new print on every pick. That changes behavior. It needs a company setting (a `companySettings` column). It is the follow-up below. |
| Due date format | The ISO date as stored | The print task runs on a server. It has no user locale or time zone. A calendar date needs no time zone. |
| Picked by | `pickingListLine.updatedBy` | The MES pick writes it with the effective user (the Console Mode operator). The table has no `pickedBy` column. |

## Data Model Changes

None. `printJob.sourceDocument` is `TEXT`, so `PickingListLine` needs no
migration.

## API / Service Changes

- `packages/database/src/pick-labels.ts` (new, exported as
  `@carbon/database/pick-labels`): `getPickLabel`.
- `packages/printing/src/registry.ts`: the `pickLabel` entry.
- `packages/printing/src/assignments.ts`: `PickingListLine` → `inventory`.
- `packages/jobs/src/inngest/functions/tasks/print-job/`: `resolvePickLabelData`
  (`resolvers.ts`), the `pickLabel` case (`index.tsx`), and `renderPickLabel`
  (`renderers.tsx`).
- `packages/documents/src/zpl/PickLabelZPL.tsx` (new) and
  `packages/documents/src/pdf/PickLabelPDF.tsx` (new).
- MES: two file routes, two `path.to.file` entries, and the line button.

## Closest Sibling

The kanban card. It is a hand-built label with a fixed layout, a ZPL and a PDF
renderer that read one layout function (`getKanbanLabelLayout`), a minimum
media size (`canHoldKanbanLabel`), and one QR code that opens a page. Files
copied:

- `packages/documents/src/zpl/KanbanLabelZPL.tsx` → `PickLabelZPL.tsx`
- `packages/documents/src/pdf/KanbanLabelPDF.tsx` (thermal branch) → `PickLabelPDF.tsx`
- `packages/documents/src/zpl/kanbanLabelZPL.test.ts` → `pickLabelZPL.test.ts`
- `resolveKanbanData` / `renderKanbanCard` in the print task → `resolvePickLabelData` / `renderPickLabel`

The MES download routes copy `file+/picking-list+/$id.travelers[.]{zpl,pdf}.tsx`.
Deviation: the pick label has no letter-sheet layout. A PDF prints one label per
page at the media size, or at 4" x 2" when the media is smaller.

## UI Changes

MES picking list (`x+/picking.$pickingListId.tsx`, `PickLineItem`): a
**Print label** `PrintButton` (`context="inventory"`, `size="lg"`) next to the
line's actions. It shows when the line has `quantityPicked > 0` and is not
Cancelled, also after the list is Completed. With no printer set up, the button
opens the existing download modal with the new file routes.

## Acceptance Criteria

- [ ] An untracked picked line prints a label with the job, the customer, the part, the item, the quantity picked and the operation.
- [ ] A Short line prints `SHORT: {picked} of {to pick}`.
- [ ] The QR code opens `/x/operation/{jobOperationId}` in the MES.
- [ ] The label fits 3" x 2" and 4" x 2" media; a ZPL print on 2" x 1" media fails with a clear message.
- [ ] User text with `^`, `~` or `_` is escaped in the ZPL.
- [ ] With no printer, the button downloads the ZPL or the PDF.
- [ ] No behavior changes for existing picking lists, travelers or labels.

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| `updatedBy` is not the picker after a later edit of the line | Low | A later pick or unpick is by a picker too. The label says "Picked by" the last person to pick. |
| A long customer or item name | Low | Each field is cut to the text column, as on the kanban card. |

## Follow-ups (not in this change)

- **Automatic print on Pick and Short.** A company setting (for example
  `companySettings.pickLabelOnPick`). When it is on and the location's
  inventory printer has auto-print on, the MES and ERP pick paths queue
  `print-job` for the line after the pick, in a try/catch. It copies
  `printTravelersOnStart`. The 30 s auto-print dedupe keys on the line id, so a
  pick right after an unpick of the same line can skip a print.
- **A `pickLabel` template slot** for BinderyPress templates.
- **ERP picking list line action** for the same label.

## Open Questions

None for this change. The follow-ups need a maintainer decision.

## Changelog

- 2026-11-21: Created
- 2026-11-21: Implemented. `getPickLabel` reads the line, then the job from the `jobs` view: one select that embeds both is past the client's type inference (TS5114). The download routes default to `label4x2`.
- 2026-12-18: Ported onto main after scan to pick (#2580) and printer dpi (#2316). The print task draws the label at the printer route's dpi, like the kanban card. The ZPL code is sized by `fitQrModule` and `qrModuleCount` (`ProductLabelZPL.tsx`), not a third copy of the QR capacity table. The MES routes call `authorize`. The rule `.claude/rules/printing-system.md` became the guide `packages/printing/docs/printing-system.md`, which now names the pick label. Scan to pick writes `updatedBy` too, so "Picked by" holds for both pick paths.
