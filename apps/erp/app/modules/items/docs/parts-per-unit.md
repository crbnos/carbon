# Parts per Unit

How many parts one unit of a material makes, such as 72 parts from one sheet, on a bill of materials line, and how the line's quantity follows it.

## The rules are the test titles

```bash
# The quantity helpers
(cd packages/utils && pnpm exec vitest list src/items.test.ts -t partsPerUnitQuantity)
(cd packages/ee && pnpm exec vitest list src/paperless-parts -t materialLineFromPartsPerSheet)
# The trigger and the check, in SQL (runs under crbn test)
grep -o "expect('[^']*'" tests/integration/sql/parts-per-unit-quantity.test.sql
# The copies, the quote price and the published operation
(cd tests && pnpm exec vitest list integration/production/parts-per-unit-copy integration/sales/quote-material-parts-per-unit integration/integrations/onshape-bom-parts-per-unit)
# The quote form, in the browser
grep -o 'test("[^"]*"' tests/e2e/sales/quote-material-parts-per-unit.e2e.ts
```

## Rules no test proves yet

None. Each rule of this feature has a test above.

## Where to start reading

- The quantity: `partsPerUnitQuantity` (`@carbon/utils/items`), and its SQL twin, the trigger `util.set_quantity_from_parts_per_unit` on `methodMaterial`, `quoteMaterial` and `jobMaterial`.
- The copies: `keptPartsPerUnit` and `getMethod` (`production.service.ts`).
- The forms: `PartsPerUnit` and `CostPerPart` (`apps/erp/app/components/Form/PartsPerUnit.tsx`); the row chip is `MaterialRowDetails`.
- The Paperless Parts import: `materialLineFromPartsPerSheet`.

## Domain terms

- `partsPerUnit` — a whole number, 1 or more, or null. While it is set, the trigger keeps `quantity` at `1 / partsPerUnit`, unrounded, for every writer. `numeric-precision.md` records why it is not stored at `SCALE`.
- Cost per part — `unitCost / partsPerUnit`, a per-unit cost, so it shows as a rate (`<Money rate>`). The quote and job forms show it; nothing stores it.

## Never

- Set a line's quantity another way (a supersession factor, a configured quantity) while `partsPerUnit` is set. Set it to null in the same write (`keptPartsPerUnit`), or the trigger undoes the change.
- Read `partsPerUnit` as a sheet count for a job. Rounding a job up to whole sheets is a separate rule.

## How it connects

- production — `getMethod` copies the column; a superseded or configured line drops it.
- sales — the quote form shows the cost per part; the reprice reads the derived `quantity`.
- `@carbon/ee` — the Paperless Parts import writes a whole count of parts per sheet as `partsPerUnit`.
- settings — the Onshape push owns a line's quantity, so its writes drop `partsPerUnit` (`claimManualMethodLine`, `pushOnshapeAssembly`).
- datasets — every demo dataset has one line with it.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Supersession: `apps/erp/app/modules/items/docs/supersession-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/parts-per-unit.md`, which loads for those files and points here.
