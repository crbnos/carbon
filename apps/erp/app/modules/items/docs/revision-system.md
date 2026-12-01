# Revision System

Item revisions (sibling `item` rows of one part number) and make method versions (recipes of one item).

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# Method versions: copy, activation, concurrency
cd e2e && pnpm exec vitest list database/items/make-method-version
# A material writes one revision per size
cd e2e && pnpm exec vitest list database/items/item-write-transactions -t "creating a material"
```

Write a title as the rule ("two activations at once leave one version Active"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- A new revision and what it inherits commit together, or nothing is written (`createRevision`).
- A new revision inherits replenishment, each location's reorder policy with its parameters, the item group,
  and the supplier parts with their price breaks (`copyItemPlanningAndPurchasing`).
- A new revision of an item that is not Buy gets the source's method copied after the commit; a failed copy is
  logged and the revision stays (`createRevision`).
- A caller without Create on the item type's page gets no revision (`requireCompanyPermission`).
- A refused item delete keeps the inspection plans made from its model (`deleteItems`).
- A change notice's drafts are discarded in one transaction, so a failure leaves every draft
  (`discardChangeNoticeDrafts`).

## Where to start reading

- A new revision: `createRevision` (`items.service.ts`), called by `revisions.new.tsx`, `updateMaterial` (sizes)
  and `createChangeNoticeDraftMethod` (an inactive Revision draft).
- What a revision inherits: `copyItemPlanningAndPurchasing`.
- Activating a version: `activateMethodVersion`, then `lockItemMakeMethods` (`shared.service.ts`).
- The display id: `getReadableIdWithRevision` (`packages/utils/src/items.ts`).
- May a row of a released revision change: `checkRevisionLock`.

## Domain terms

- **Revision** — a full `item` row with the same `readableId`, `companyId` and `type`, told apart by
  `revision`. There is no revision table. Unique on (readableId, revision, companyId, type), so a Part and a
  Consumable may share a readable id.
- **Initial revision** — `revision` of `'0'`, empty or NULL. Every reader treats the three alike.
- **Type row** — `part`, `material`, `tool`, `consumable`, `service`. Its `id` is the item's `readableId`, so one
  type row serves every revision. Join on `readableId` and `companyId`.
- **Shown revision** — no flag marks it. A list view row is one type row; it shows the latest item by: active
  first, a named revision over the initial one, newest `createdAt`, then `id`. A detail page routes by item id.
- **Make method version** — `makeMethod.version` with status Draft, Active or Archived. Each revision has its
  own make method. `activeMakeMethods` picks Active first, then the highest version, never Archived. No index
  enforces one Active version; the activation lock does.
- **Version on a job or quote** — `jobMakeMethod.version` and `quoteMakeMethod.version` copy the method version
  at creation.

## Never

- Add an `itemId` column to a type table. The link is the readable id.
- Drop the `type` filter from the revisions list of `get_part_details` and its siblings; a same-id item of
  another type leaks in.
- Go back to a `DISTINCT ON` over all items in a list view. Under RLS it is not inlined and the revisions join
  grows with the square of the item count.
- Change a version's status, or write into a version because of its status, without `lockItemMakeMethods`.
- Confuse a revision (another item) with a version (another method of one item).

## How it connects

- **items** — change notices make revisions and versions; see the items guide.
- **production and sales** — a job or quote copies the active method and records its version.
- **purchasing** — a revision's supplier parts are copies; a purchase line names one revision's item id.
- **ee (Onshape)** — a released model maps onto the item of that number and revision.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Method line sourcing: `apps/erp/app/modules/items/docs/method-material-sourcing.md`

## Code outside this folder

Nothing loads this guide for these files.

- `apps/erp/app/routes/x+/items+/revisions.new.tsx`
- `packages/database/supabase/migrations/*revisions*.sql`
- `packages/database/supabase/migrations/*make-method-version*.sql`
