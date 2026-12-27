# Parts per Unit

How many parts one unit of a material makes, such as 72 parts from one sheet, on a bill of materials line, and how the line's quantity follows it.

## The rules are the test titles

```bash
# The trigger and the check, in SQL (runs under crbn test)
grep -o "expect('[^']*'" tests/integration/sql/parts-per-unit-quantity.test.sql
# The copies between item, quote and job
cd tests && pnpm exec vitest list integration/production/parts-per-unit-copy
```

## Rules no test proves yet

- A material line whose quantity a configuration rule sets is copied with `partsPerUnit` null (`mapMethodMaterialToJobMaterial`, `mapMethodMaterialToQuoteMaterial` in `getMethod`).
- A supersession swap after the copy sets `partsPerUnit` to null on the job line, so the trigger keeps quantity × factor (`swapMadeSubAssembly`, `settleConsumeFirstLines`).
- The Paperless Parts import writes the parts per sheet it reads as `partsPerUnit`, rounded to a whole number; a value below 1 stays a plain quantity (`getOrCreateMaterial`).

## Where to start reading

- The trigger: `util.set_quantity_from_parts_per_unit`, on `methodMaterial`, `quoteMaterial` and `jobMaterial`.
- The operations: `createMethodMaterial`, `createQuoteMaterial` and `createJobMaterial`, with their update twins. Each derives `quantity` before its own math.
- The copies: `getMethod` (`production.service.ts`).

## Domain terms

- `partsPerUnit` — a whole number, 1 or more, or null. While it is set, the trigger keeps `quantity` at `1 / partsPerUnit` at full precision, for every writer.
- Cost per part — `unitCost / partsPerUnit`. The quote and job forms show it; nothing stores it.

## Never

- Set a line's quantity another way (a supersession factor, a configured quantity) while `partsPerUnit` is set. Set it to null in the same write, or the trigger undoes the change.
- Read `partsPerUnit` as a sheet count for a job. Rounding a job up to whole sheets is a separate rule.

## How it connects

- production — `getMethod` copies the column; a superseded line drops it.
- sales — the quote form shows the cost per part; the reprice reads the derived `quantity`.
- `@carbon/ee` — the Paperless Parts import writes it.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Items module: `apps/erp/app/modules/items/AGENTS.md`
- Supersession: `apps/erp/app/modules/items/docs/supersession-system.md`

## Code outside this folder

Listed in the `paths:` of `.claude/rules/feature-guides/parts-per-unit.md`, which loads for those files and points here.
