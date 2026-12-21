# Items Module

Item master data: parts, materials, tools, consumables and services; make methods (bill of materials and bill of process); units of measure, material properties, item planning, supplier parts, configuration, supersession, and change notices.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/items
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/items
```

- Browser flows: `tests/e2e/items/`; what a test can make and do: `tests/e2e/records/items/`. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- A tracking type change is tested in `tests/integration/sql/item-tracking-type-change.test.sql`; who may write an item's child rows in `tests/integration/sql/item-child-write-policies.test.sql`.

## Rules no test proves yet

- A release activates each affected item's Draft by its change type, New Part items first, and a second run skips what is released (`applyChangeNotice`, `releaseAffectedItem`).
- From Implementation on, a notice's affected items, drafts and narrative are frozen; its action tasks and header fields are not (`requireChangeNoticeEditable`, `canEditChangeNoticeEngineering`).
- Changing an affected item's change type discards its draft and makes a new one; a New Part cannot change type (`updateChangeNoticeAffectedItemChangeType`).
- A sales order line, a purchase order line and a job refuse an item an unreleased change notice made (`getUnreleasedChangeOrderIssue`, `getUnreleasedChangeOrderItems`). Only the activation is tested.
- A sourcing change on an item reaches its lines on Draft methods only (`updateItemMethodAndSourcing`).
- A successor that would close a loop is refused (`setItemSupersession`).
- Each is never turned off (`updateUnitsOfMeasureActive`), and a unit of measure in use is not deleted (`prevent_unit_of_measure_deletion_when_in_use`).

## Where to start reading

- Creating an item: `insertTypedItem`; a material: `planNewMaterial`, then `insertMaterial` (`items.service.ts`).
- Any change of a material's substance, form, grade or size: `updateMaterialProperties` (`items.service.ts`).
- A new method version: `createMakeMethodVersion` (`items.service.ts`).
- May this bill of materials or process row change: `checkRevisionLock` (`items.service.ts`).
- Change notice stages and release: `setChangeNoticeStatus` (`items.server.ts`), then `applyChangeNotice` (`items.service.ts`).
- What a change notice changes: `diffMethod` (`items.utils.ts`).
- A change to any method row: `commitMethodChange` (`items.service.ts`); see `docs/method-commits.md`.
- Editing a method in the app: `ui/MethodEditor/Workspace.tsx` on `/x/method/{make|quote|job}/{id}`, with its state in `ui/MethodEditor/state/`; see `docs/method-commits.md`. The Flow view draws the routing: `MethodFlow.tsx` over `flow-input.ts`, `flow-layout.ts` and `flow-warnings.ts`. The Materials tab (`MaterialsView.tsx` over `materials-list.ts`) and the part panel say how each part is consumed with `materialConsumption` (`@carbon/lib/production/consumption`); its words live in `useConsumptionLabel.ts`.
- Approvals: a version's release (`requestMethodRelease`), a job method change (`submitMethodChange`); see `docs/method-commits.md`.

## Domain terms

- Item and type row — every item is an `item` row. Its type row (`part`, `material`, `tool`, `consumable`, `service`) is keyed by the item's `readableId`, not its id. One type row serves every revision.
- Revision or version — a revision is another `item` row with the same `readableId`. A version is another `makeMethod` of one item. They are different things.
- Make method — the bill of materials (`methodMaterial`) and bill of process (`methodOperation`) of one item. Draft, Active or Archived. An Active method is never edited: a change is a new version.
- Sourcing on a method line — `sourcingType` and `methodType` on a `methodMaterial` mirror the component item. Change them on the item.
- Global property row — a material substance, form, grade or finish with no `companyId` is seeded and shared by every company.
- Change request — a `methodChangeRequest`: a change to a job's method that waits on an approver. Not a change notice, and not a project change request.
- Change notice — the name in the UI and in function names. Its tables are `changeOrder*`. It lives in this module's own three files.
- Change type — Version (same item, new method version), Revision (new revision of the part number), Replacement Part (new part number that supersedes the old one), New Part (no predecessor, no supersession).
- Draft a notice owns — a Draft `makeMethod` whose `changeOrderId` is set. Release clears it. `item.changeOrderId` is never cleared: it is a record of origin, so the notice's status decides if an item is released.
- Stages — `changeNoticeStatusTransitions`. The first entry of each list is the stage the header button moves to. Done has no way back.
- Active on a unit of measure — only hides it from pickers. Every company holds the whole catalog.
- Loose kit — `item.looseKit`: a part that holds loose parts, such as a tote. It is the only test of a kit: the line feed shows it as one (`get_line_feed_lanes`) and Scrap parts lists what is inside it (`getScrappableParts`), whatever its shelf. A kit rack (`storageUnit.kitRack`) only says where built kits wait. Not `jobMaterial.kit` or `methodMaterial.kit`: those mark a Make to Order line whose parts are issued into the same job.

## Never

- Insert a `material` row without its `item` row, or join them on the item id.
- Delete a global property row.
- Write `changeOrder.status` or activate a notice's Draft yourself. Use `setChangeNoticeStatus`.
- Insert a `changeOrderAffectedItem` row yourself. Use `addChangeNoticeAffectedItem`: it makes the Draft the release needs.
- Write `itemTrackingType` past the database's check (`sync_item_tracking_type_change`).
- Write a method table outside the commit engine (`method-writes-through-commit`).
- Read `methodOperation` or `methodMaterial` by `makeMethodId` without `methodCorrectionId IS NULL`: correction rows share those tables and their Op Nos.

## How it connects

- production — a job copies the item's method; job creation refuses an unreleased change notice item. A save of item planning or manufacturing re-plans the item (`replanAfterItemChange`).
- inventory — the tracking type decides how receipts, picks and counts track the item. A delete of an item with ledger history is refused by the database: deactivate it.
- purchasing — supplier parts and their price breaks live here; a purchase order line reads them.
- sales — sales lines read the item's sale price and rental rates.
- accounting — the item group on the item's cost row maps it to accounts.
- quality — the item's inspection document assignments decide what is inspected at receipt.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Materials: `apps/erp/app/modules/items/docs/material-tables.md`
- Method line sourcing: `apps/erp/app/modules/items/docs/method-material-sourcing.md`
- Revisions and method versions: `apps/erp/app/modules/items/docs/revision-system.md`
- Method commits, history and job upgrades: `apps/erp/app/modules/items/docs/method-commits.md`
- Supersession: `apps/erp/app/modules/items/docs/supersession-system.md`
- Onshape sync: `packages/ee/src/onshape/AGENTS.md`
- Change notices: `.ai/specs/implemented/2026-07-19-change-order-new-part-and-consolidation.md`, `.ai/specs/implemented/2026-10-08-change-notice-history-download-and-approvals.md`

## Feature guides

- `apps/erp/app/modules/items/docs/material-tables.md`: Material Tables
- `apps/erp/app/modules/items/docs/method-commits.md`: Method Commits
- `apps/erp/app/modules/items/docs/method-material-sourcing.md`: Method Material Sourcing
- `apps/erp/app/modules/items/docs/revision-system.md`: Revision System
- `apps/erp/app/modules/items/docs/supersession-system.md`: Item Supersession
