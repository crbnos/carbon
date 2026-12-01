---
description: How a manufacturing method's materials are defined and how sourcing (make vs buy / supplier) is determined, item-level vs per-row.
paths:
  - "apps/erp/app/modules/items/items.service.ts"
  - "apps/erp/app/routes/x+/items+/update.tsx"
  - "apps/erp/app/modules/items/items.server.ts"
  - "apps/erp/app/modules/items/ui/Item/BillOfMaterial.tsx"
  - "packages/database/supabase/migrations/**"
---

# Method Material Sourcing

How a bill of materials line gets its sourcing type and method type: from the component item, never from the line.

This file holds only what the code and the tests cannot say. How the subsystem behaves is in its tests; why a
function does what it does is in its doc comment. If this file and the code disagree, the code is right: fix
this file.

## The rules are the test titles

```bash
# The one-field rule of the item operation
cd apps/erp && pnpm exec vitest list app/modules/items -t setItemSourcing
```

The database tests have none for sourcing. Write a title as the rule ("a Draft method's line follows its
item's sourcing"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its line here.

- A saved method line takes `sourcingType` and `methodType` from its component item; the submitted values are
  ignored (`upsertMethodMaterial`).
- Drop Ship sets the method type to Purchase to Order, Ship from Inventory sets Pull from Inventory, Specified
  leaves it (`deriveItemMethodUpdate`).
- Make or Buy as replenishment sets the method type (Make to Order, Purchase to Order); a concrete method type
  sets the replenishment back (`deriveItemMethodUpdate`).
- A line set to Make to Order points at the component's active make method, or at none
  (`cascadeSourcingAndMethodTypeToMethodMaterials`).
- A Make item is not offered Drop Ship. Only the UI filters it; `setItemSourcing` accepts it.

## Where to start reading

- The interlock of the three item fields: `deriveItemMethodUpdate` (`items.models.ts`).
- The write and the cascade: `setItemSourcing`, then `updateItemMethodAndSourcing`.
- A change notice writes the same fields through `updateItemMethodAndSourcing` (`settings.service.ts`).
- The line save: `upsertMethodMaterial`.
- When the Sourcing control shows: `useIsComponentOfBuyAndMake` (`SourcingTypeProperty.tsx`).

## Domain terms

- **Sourcing** — how a component of a Buy and Make parent is fulfilled: Specified, Drop Ship, Ship from
  Inventory. It is shown on the component only when a parent is Buy and Make, never because the item itself is.
- **Method type** — Purchase to Order, Pull from Inventory, Make to Order. The bill of materials labels it
  "Finish To" for Make to Order and "Pull From" otherwise.
- **Sourcing card** — the bill of materials shows it when the parent is Buy and Make (`showSourcing`). Its select
  writes the component item, so the change reaches every Draft method that uses the item.

## Never

- Treat a method line's `sourcingType` or `methodType` from a form as the truth. Change the item.
- Edit a line on an Active or Archived method to follow a sourcing change. Make a new version.
- Copy the sourcing to method type mapping into another writer. Call `deriveItemMethodUpdate`.

## How it connects

- **items** — the item's `defaultMethodType` and `sourcingType` are the source; see the items guide.
- **production** — a job copies the method lines with their method type.
- **ee (Onshape panel)** — `packages/ee/src/onshape/panel/plan.ts` restates the same rule for its preview.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Method versions: `.claude/rules/revision-system.md`
