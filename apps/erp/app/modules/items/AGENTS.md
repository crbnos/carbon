# Items Module

## Rules no test proves yet

- A release activates each affected item's Draft by its change type, New Part items first, and a second run skips what is released (`applyChangeNotice`, `releaseAffectedItem`).
- From Implementation on, a notice's affected items, drafts and narrative are frozen; its action tasks and header fields are not (`requireChangeNoticeEditable`, `canEditChangeNoticeEngineering`).
- A sales order line, a purchase order line and a job refuse an item an unreleased change notice made (`getUnreleasedChangeOrderIssue`, `getUnreleasedChangeOrderItems`). Only the activation is tested.

## Domain terms

- Item and type row — every item is an `item` row. Its type row (`part`, `material`, `tool`, `consumable`, `service`) is keyed by the item's `readableId`, not its id. One type row serves every revision.
- Revision or version — a revision is another `item` row with the same `readableId`. A version is another `makeMethod` of one item. They are different things.
- Sourcing on a method line — `sourcingType` and `methodType` on a `methodMaterial` mirror the component item. Change them on the item.
- Global property row — a material substance, form, grade or finish with no `companyId` is seeded and shared by every company.
- Change notice — the name in the UI and in function names. Its tables are `changeOrder*`. It lives in this module's own three files.
- Draft a notice owns — a Draft `makeMethod` whose `changeOrderId` is set. Release clears it. `item.changeOrderId` is never cleared: it is a record of origin, so the notice's status decides if an item is released.
- Active on a unit of measure — only hides it from pickers. Every company holds the whole catalog.
- Loose kit — `item.looseKit`: a part that holds loose parts, such as a tote. It is the only test of a kit: the line feed shows it as one (`get_line_feed_lanes`) and Scrap parts lists what is inside it (`getScrappableParts`), whatever its shelf. A kit rack (`storageUnit.kitRack`) only says where built kits wait. Not `jobMaterial.kit` or `methodMaterial.kit`: those mark a Make to Order line whose parts are issued into the same job.

## Never

- Insert a `material` row without its `item` row, or join them on the item id.
- Delete a global property row.
- Insert a `changeOrderAffectedItem` row yourself. Use `addChangeNoticeAffectedItem`: it makes the Draft the release needs.
- Read `methodOperation` or `methodMaterial` by `makeMethodId` without `methodCorrectionId IS NULL`: correction rows share those tables and their Op Nos.

## How it connects

- production — a job copies the item's method; job creation refuses an unreleased change notice item. A save of item planning or manufacturing re-plans the item (`replanAfterItemChange`).

## Feature guides

- `apps/erp/app/modules/items/docs/material-tables.md`: Material Tables
- `apps/erp/app/modules/items/docs/method-material-sourcing.md`: Method Material Sourcing
- `apps/erp/app/modules/items/docs/revision-system.md`: Revision System
- `apps/erp/app/modules/items/docs/supersession-system.md`: Item Supersession
