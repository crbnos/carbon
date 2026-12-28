# Material Tables

The `material` row of a Material item, its property taxonomy (form, substance, dimension, finish, grade, type), and how a material is created, renamed and given sizes.

## The rules are the test titles

```bash
# Property rules, generated IDs, sizes: pure functions
cd apps/erp && pnpm exec vitest list app/modules/items/material-properties
# Create, rename, sizes, shelf life and item group in one transaction
cd tests && pnpm exec vitest list integration/items/item-write-transactions -t "creating a material"
# A generated ID's name; taxonomy writes
cd tests && pnpm exec vitest list integration/items/item-operations -t "a material whose ID is generated"
cd tests && pnpm exec vitest list integration/items/item-quality-document-guards -t "material taxonomy"
# A material's items and sizes; the materials list export
cd apps/erp && pnpm exec vitest list app/modules/items/items.utils app/modules/items/ui/item-list-export
# The materials list search
cd tests && pnpm exec vitest list integration/items/materials-list
```

## Rules no test proves yet

- An update by readable id is refused when the material has several revisions; pass the item id (`resolveTypedItemRevision`).
- New sizes are refused while the material is open in a change notice (`getNewMaterialSizes`).
- Before a Kysely write, an UPDATE through the caller's client proves Edit on `parts.materials` (`requireMaterialUpdatable`).
- A taxonomy update filters by `companyId` and never writes it, so a row cannot move to another company.

## Where to start reading

- Creating a material: `planNewMaterial`, then `insertMaterial`.
- Any change of substance, form, type, finish, grade or dimension: `updateMaterialProperties`.
- The rules it applies: `resolveMaterialProperties`, `checkMaterialProperties`, `generateMaterialIdentity` (`apps/erp/app/modules/items/items.service.ts`).
- Sizes: `newMaterialRevisions`; each new size becomes a revision through `createRevision`.
- The readable id lock: `lockMaterialReadableId`, `lockMaterialReadableIds` (sorted, old and new id).
- The materials list: `getMaterials` searches the view's `searchText`; its Sizes column, CSV export and right-click Sizes menu read the view's revisions through `getMaterialSizes` and `getMaterialItems` (`apps/erp/app/modules/items/items.utils.ts`) and `MATERIAL_LIST_EXPORT_VALUES` (`apps/erp/app/modules/items/ui/item-list-export.ts`).

## Domain terms

- Material row — `material.id` is the item's `readableId`, not its id. There is no `itemId`. One material row serves every revision; join on `readableId` and `companyId`.
- Size — each distinct size is one item revision. No size is the initial revision `0`. A repeated or blank size is dropped.
- Taxonomy row — `materialForm`, `materialSubstance`, `materialDimension` (per form), `materialFinish` and `materialGrade` (per substance), `materialType` (per substance and form). A row with no `companyId` is a seeded global row every company reads.
- No audit columns — `materialDimension`, `materialFinish`, `materialGrade` and `materialType` have none, so their writers stamp only `companyId`. Their seed ids are readable words, not generated ids.
- Generated ID — with `materialGeneratedIds` on, the readable id and name come from the property codes and names once the material has a substance and a form. Until then it keeps its id.
- Left-behind row — no code deletes a material row when its items go. A create of the same id takes the row over: the insert updates on conflict.
- `materials` view — one row per material. Its item columns are one item's: the active one with a size, newest first. `revisions` lists every item; `searchText` holds every item's readable id, name, description, MPN and supplier part numbers, one value per line, so no one search word matches across two. Each word of a search may match a different size.
- Materials list — one row per material. It lists every size and sets the one its other columns describe in bold, exports the bare material ID, and finds the material by any of its sizes.

## Never

- Insert a `material` row without its `item` row, or join them on the item id.
- Write a property change past `updateMaterialProperties`.
- Delete a global taxonomy row.
- Write a material's readable id outside `lockMaterialReadableId`; a create and a rename of one id must queue.
- Trust an old migration for the shape. Read the newest one, or `packages/database/src/types.ts`.

## How it connects

- items — a material is an `item` of type Material; see the items guide.
- revisions — sizes are revisions; see `apps/erp/app/modules/items/docs/revision-system.md`.
- settings — `companySettings.materialGeneratedIds` turns generated IDs on.
- inventory — the create writes the pick method and shelf life in the same transaction.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Revisions: `apps/erp/app/modules/items/docs/revision-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/material-tables.md`, which loads for those files and points here.
