# Revision System

Item revisions (sibling `item` rows of one part number) and make method versions (recipes of one item).

## The rules are the test titles

```bash
# Method versions: copy, activation, concurrency
cd tests && pnpm exec vitest list integration/items/make-method-version
# One draft, discard, revert, trials, operation versions
cd tests && pnpm exec vitest list integration/items/method-trials-and-drafts
# A material writes one revision per size
cd tests && pnpm exec vitest list integration/items/item-write-transactions -t "creating a material"
```

## Rules no test proves yet

- A new revision and what it inherits commit together, or nothing is written (`createRevision`).
- A new revision inherits replenishment, each location's reorder policy with its parameters, the item group, and the supplier parts with their price breaks (`copyItemPlanningAndPurchasing`).
- A new revision of an item that is not Buy gets the source's method copied after the commit; a failed copy is logged and the revision stays (`createRevision`).
- A caller without Create on the item type's page gets no revision (`requireCompanyPermission`).
- A refused item delete keeps the inspection plans made from its model (`deleteItems`).
- A change notice's drafts are discarded in one transaction, so a failure leaves every draft (`discardChangeNoticeDrafts`).
- A second non-trial Draft made by a change notice, Save Method, a sync or an import is allowed; only a person's New Version is refused.

## Where to start reading

- A new revision: `createRevision` (`items.service.ts`), called by `revisions.new.tsx`, `updateMaterial` (sizes) and `createChangeNoticeDraftMethod` (an inactive Revision draft).
- What a revision inherits: `copyItemPlanningAndPurchasing`.
- Activating a version: `activateMethodVersion`, then `lockItemMakeMethods` and `releaseLockedMakeMethod` (`shared.service.ts`). In the same transaction `snapshotMakeMethod` writes the version's `methodVersionSnapshot` and `labelReleasedVersion` its label. New Version releasing an only Draft (`createMakeMethodVersion`) writes through the same function (`apps/erp/app/modules/items/docs/method-commits.md`).
- The display id: `getReadableIdWithRevision` (`packages/utils/src/items.ts`).
- May a row of a released revision change: `checkRevisionLock`.

## Domain terms

- Revision — a full `item` row with the same `readableId`, `companyId` and `type`, told apart by `revision`. There is no revision table. Unique on (readableId, revision, companyId, type), so a Part and a Consumable may share a readable id.
- Initial revision — `revision` of `'0'`, empty or NULL. Every reader treats the three alike.
- Type row — `part`, `material`, `tool`, `consumable`, `service`. Its `id` is the item's `readableId`, so one type row serves every revision. Join on `readableId` and `companyId`.
- Shown revision — no flag marks it. A list view row is one type row; it shows the latest item by: active first, a named revision over the initial one, newest `createdAt`, then `id`. A detail page routes by item id.
- Make method version — `makeMethod.version` with status Draft, Active or Archived. Each revision has its own make method. `activeMakeMethods` picks Active first, then the highest version, never Archived. No index enforces one Active version; the activation lock does.
- Version on a job or quote — `jobMakeMethod.version` and `quoteMakeMethod.version` copy the method version at creation, and `sourceSnapshotId` names its snapshot. An upgrade moves both (`apps/erp/app/modules/items/docs/method-commits.md`).
- One draft — an item has one Draft a person started at a time: `createMethodVersion` refuses a second (`newDraftRefusal`, `items.utils.ts`) until the first is released or discarded. A writer that makes a Draft of its own (a change notice, Save Method, a sync, an import) is not held to it.
- Discard — `discardMethodVersion` deletes a Draft or trial; lines of other methods that pull it are pointed at the item's Active version first, since the delete would take them.
- Revert — an Archived version is never made Active again (`makeMethodStatus`): New Version copied from it brings its content back as the draft.
- Trial — a Draft with `makeMethod.trialName`: any number beside the one draft, never released as it is (`releaseLockedMakeMethod`), promoted to the draft with `promoteMethodTrial`. An item needs an Active version to have one, so `activeMakeMethods` never picks a trial.
- Trial job — a job made from a Draft or trial (`createJob` with `methodVersionId`, `trialJobRefusal`): `job.trialName` is the trial's name, or "Draft" (`jobTrialName`). The job copy sets it with the routing and a later Get Method from a release clears it. It has no `sourceSnapshotId`, so a rollout reports `no_base` for it.
- Operation version — `operationVersion` on `methodOperation`, `quoteOperation` and `jobOperation`: how many releases changed the operation. A release numbers its operations from the version it replaces: that version's number plus one for each operation of `changedOperationLineages`, the same number for the rest, 1 for an operation it did not have (`raiseChangedOperationVersions`). Every copy carries it and a job upgrade takes it from the released method. It is not snapshot content (`SNAPSHOT_DROPPED`), so it never counts as a change.

## Never

- Add an `itemId` column to a type table. The link is the readable id.
- Drop the `type` filter from the revisions list of `get_part_details` and its siblings; a same-id item of another type leaks in.
- Go back to a `DISTINCT ON` over all items in a list view. Under RLS it is not inlined and the revisions join grows with the square of the item count.
- Change a version's status, or write into a version because of its status, without `lockItemMakeMethods`.
- Confuse a revision (another item) with a version (another method of one item).

## How it connects

- items — change notices make revisions and versions; see the items guide.
- production and sales — a job or quote copies the active method and records its version.
- purchasing — a revision's supplier parts are copies; a purchase line names one revision's item id.
- ee (Onshape) — a released model maps onto the item of that number and revision.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Method line sourcing: `apps/erp/app/modules/items/docs/method-material-sourcing.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/revision-system.md`, which loads for those files and points here.
