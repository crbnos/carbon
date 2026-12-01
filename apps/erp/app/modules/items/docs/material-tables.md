# Material Tables

The `material` row of a Material item, its property taxonomy (form, substance, dimension, finish, grade, type),
and how a material is created, renamed and given sizes.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# Property rules, generated IDs, sizes: pure functions
cd apps/erp && pnpm exec vitest list app/modules/items/material-properties
# Create, rename, sizes, shelf life and item group in one transaction
cd e2e && pnpm exec vitest list database/items/item-write-transactions -t "creating a material"
# A generated ID's name; taxonomy writes
cd e2e && pnpm exec vitest list database/items/item-operations -t "a material whose ID is generated"
cd e2e && pnpm exec vitest list database/items/item-quality-document-guards -t "material taxonomy"
```

Write a title as the rule ("a new substance clears finish, grade and type, not dimension"), never as the
mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- An update by readable id is refused when the material has several revisions; pass the item id
  (`resolveTypedItemRevision`).
- New sizes are refused while the material is open in a change notice (`getNewMaterialSizes`).
- Before a Kysely write, an UPDATE through the caller's client proves Edit on `parts.materials`
  (`requireMaterialUpdatable`).
- A taxonomy update filters by `companyId` and never writes it, so a row cannot move to another company.

## Where to start reading

- Creating a material: `planNewMaterial`, then `insertMaterial`.
- Any change of substance, form, type, finish, grade or dimension: `updateMaterialProperties`.
- The rules it applies: `resolveMaterialProperties`, `checkMaterialProperties`, `generateMaterialIdentity`
  (`apps/erp/app/modules/items/material-properties.ts`).
- Sizes: `newMaterialRevisions`; each new size becomes a revision through `createRevision`.
- The readable id lock: `lockMaterialReadableId`, `lockMaterialReadableIds` (sorted, old and new id).

## Domain terms

- **Material row** — `material.id` is the item's `readableId`, not its id. There is no `itemId`. One material
  row serves every revision; join on `readableId` and `companyId`.
- **Size** — each distinct size is one item revision. No size is the initial revision `0`. A repeated or blank
  size is dropped.
- **Taxonomy row** — `materialForm`, `materialSubstance`, `materialDimension` (per form), `materialFinish` and
  `materialGrade` (per substance), `materialType` (per substance and form). A row with no `companyId` is a
  seeded global row every company reads.
- **No audit columns** — `materialDimension`, `materialFinish`, `materialGrade` and `materialType` have none,
  so their writers stamp only `companyId`. Their seed ids are readable words, not generated ids.
- **Generated ID** — with `materialGeneratedIds` on, the readable id and name come from the property codes and
  names once the material has a substance and a form. Until then it keeps its id.
- **Left-behind row** — no code deletes a material row when its items go. A create of the same id takes the
  row over: the insert updates on conflict.
- **`materials` view** — one row per material with its latest item, the property names and its revisions.

## Never

- Insert a `material` row without its `item` row, or join them on the item id.
- Write a property change past `updateMaterialProperties`.
- Delete a global taxonomy row.
- Write a material's readable id outside `lockMaterialReadableId`; a create and a rename of one id must queue.
- Trust an old migration for the shape. Read the newest one, or `packages/database/src/types.ts`.

## How it connects

- **items** — a material is an `item` of type Material; see the items guide.
- **revisions** — sizes are revisions; see `apps/erp/app/modules/items/docs/revision-system.md`.
- **settings** — `companySettings.materialGeneratedIds` turns generated IDs on.
- **inventory** — the create writes the pick method and shelf life in the same transaction.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Revisions: `apps/erp/app/modules/items/docs/revision-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/material-tables.md`, which loads for those files and points here.
