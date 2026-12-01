# Items Module

Item master data: parts, materials, tools, consumables and services; make
methods (bill of materials and bill of process); units of measure, material
properties, item planning, supplier parts, configuration, supersession, and
change notices.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/items
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/items
```

- Browser flows: `e2e/ui/items/`. They are run by hand, not in CI, so a rule
  proven only there can break unseen.
- What a test can make and do (`part.setCost()`): `e2e/ui/records/items/`.
  These are the module's verbs.
- A tracking type change is tested in
  `e2e/database/sql/item-tracking-type-change.test.sql`; who may write an
  item's child rows in `e2e/database/sql/item-child-write-policies.test.sql`.

Write a title as the rule ("a details save leaves an inactive item
inactive"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A release activates each affected item's Draft by its change type, New Part
  items first, and a second run skips what is released (`applyChangeNotice`,
  `releaseAffectedItem`).
- From Implementation on, a notice's affected items, drafts and narrative are
  frozen; its action tasks and header fields are not
  (`requireChangeNoticeEditable`, `canEditChangeNoticeEngineering`).
- Changing an affected item's change type discards its draft and makes a new
  one; a New Part cannot change type
  (`updateChangeNoticeAffectedItemChangeType`).
- A sales order line, a purchase order line and a job refuse an item an
  unreleased change notice made (`getUnreleasedChangeOrderIssue`,
  `getUnreleasedChangeOrderItems`). Only the activation is tested.
- A sourcing change on an item reaches its lines on Draft methods only
  (`updateItemMethodAndSourcing`).
- A successor that would close a loop is refused (`setItemSupersession`).
- A step, slide or step link changes only on a Draft method
  (`methodStepRefusal`).
- Each is never turned off (`updateUnitsOfMeasureActive`), and a unit of
  measure in use is not deleted
  (`prevent_unit_of_measure_deletion_when_in_use`).

## Where to start reading

- Creating an item: `insertTypedItem`; a material: `planNewMaterial`, then
  `insertMaterial`.
- Any change of a material's substance, form, grade or size:
  `updateMaterialProperties`.
- A new method version: `createMakeMethodVersion`.
- May this bill of materials or process row change: `checkRevisionLock`.
- Change notice stages and release: `setChangeNoticeStatus`, then
  `applyChangeNotice`.
- What a change notice changes: `diffMethod`.

## Domain terms

- **Item and type row** — every item is an `item` row. Its type row (`part`,
  `material`, `tool`, `consumable`, `service`) is keyed by the item's
  `readableId`, not its id. One type row serves every revision.
- **Revision or version** — a revision is another `item` row with the same
  `readableId`. A version is another `makeMethod` of one item. They are
  different things.
- **Make method** — the bill of materials (`methodMaterial`) and bill of
  process (`methodOperation`) of one item. Draft, Active or Archived. An
  Active method is never edited: a change is a new version.
- **Sourcing on a method line** — `sourcingType` and `methodType` on a
  `methodMaterial` mirror the component item. Change them on the item.
- **Global property row** — a material substance, form, grade or finish
  with no `companyId` is seeded and shared by every company.
- **Change notice** — the name in the UI and in function names. Its tables
  are `changeOrder*`. It lives in this module's own three files.
- **Change type** — Version (same item, new method version), Revision (new
  revision of the part number), Replacement Part (new part number that
  supersedes the old one), New Part (no predecessor, no supersession).
- **Draft a notice owns** — a Draft `makeMethod` whose `changeOrderId` is
  set. Release clears it. `item.changeOrderId` is never cleared: it is a
  record of origin, so the notice's status decides if an item is released.
- **Stages** — `changeNoticeStatusTransitions`. The first entry of each
  list is the stage the header button moves to. Done has no way back.
- **Active on a unit of measure** — only hides it from pickers. Every
  company holds the whole catalog.

## Never

- Insert a `material` row without its `item` row, or join them on the item
  id.
- Delete a global property row.
- Write `changeOrder.status` or activate a notice's Draft yourself. Use
  `setChangeNoticeStatus`.
- Insert a `changeOrderAffectedItem` row yourself. Use
  `addChangeNoticeAffectedItem`: it makes the Draft the release needs.
- Write `itemTrackingType` past the database's check
  (`sync_item_tracking_type_change`).
- Read `methodOperation` or `methodMaterial` by `makeMethodId` without `methodCorrectionId IS NULL`: correction rows
  share those tables and their Op Nos.

## How it connects

- **production** — a job copies the item's method; job creation refuses an
  unreleased change notice item. A save of item planning or manufacturing
  re-plans the item (`replanAfterItemChange`).
- **inventory** — the tracking type decides how receipts, picks and counts
  track the item. A delete of an item with ledger history is refused by the
  database: deactivate it.
- **purchasing** — supplier parts and their price breaks live here; a
  purchase order line reads them.
- **sales** — sales lines read the item's sale price and rental rates.
- **accounting** — the item group on the item's cost row maps it to
  accounts.
- **quality** — the item's inspection document assignments decide what is
  inspected at receipt.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Materials: `apps/erp/app/modules/items/docs/material-tables.md`
- Method line sourcing: `apps/erp/app/modules/items/docs/method-material-sourcing.md`
- Revisions and method versions: `apps/erp/app/modules/items/docs/revision-system.md`
- Supersession: `apps/erp/app/modules/items/docs/supersession-system.md`
- Onshape sync: `packages/ee/src/onshape/AGENTS.md`
- Change notices:
  `.ai/specs/2026-07-19-change-order-new-part-and-consolidation.md`,
  `.ai/specs/2026-10-08-change-notice-history-download-and-approvals.md`

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `apps/erp/app/modules/items/docs/material-tables.md`: Material Tables
- `apps/erp/app/modules/items/docs/method-material-sourcing.md`: Method Material Sourcing
- `apps/erp/app/modules/items/docs/revision-system.md`: Revision System
- `apps/erp/app/modules/items/docs/supersession-system.md`: Item Supersession
