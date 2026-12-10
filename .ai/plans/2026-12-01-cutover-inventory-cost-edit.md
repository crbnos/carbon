# Edit the opening cost of FIFO and LIFO items — implementation plan

**Spec / source:** `.ai/specs/implemented/2026-12-01-cutover-inventory-cost-edit.md`
**Branch:** `feat/cutover-inventory-cost-edit`

## Progress
- [x] Task 1: Create the `accountingCutoverItemCost` migration
- [x] Task 2: Register the table in the authz manifest and the access registry
- [x] Task 3: Apply the migration, ship the RLS migration, regenerate types
- [x] Task 4: Read and write the typed cost in `accounting-cutover/inventory.ts`
- [x] Task 5: Unit-test the cost choice
- [x] Task 6: Database-test the write and the enable
- [x] Task 7: Add the validator and the service function
- [x] Task 8: Add the route action
- [x] Task 9: Make FIFO and LIFO rows editable in `InventoryCostTable`
- [x] Task 10: Update the docs, the old spec and this spec
- [x] Task 11: Fill the translations
- [ ] Task 12: Run the gates (all pass except the browser check: the local company already has a cutover)

## Dependencies
Task 2 needs Task 1. Task 3 needs Tasks 1–2. Task 4 needs Task 3. Tasks 5 and 6 need Task 4. Task 7 needs Task 4. Task 8 needs Task 7. Task 9 needs Tasks 4 and 8. Task 10 is independent after Task 9. Task 11 needs Task 9. Task 12 needs every task.

---

## Task 1: Create the `accountingCutoverItemCost` migration

**Depends on:** none
**Files:**
- Create: `packages/database/supabase/migrations/<timestamp>_accounting-cutover-item-cost.sql`
- Copy from (precedent): `packages/database/supabase/migrations/20261013131847_accounting-cutover-ignored-invoice.sql`

**Steps:**
1. Run `pnpm db:migrate:new accounting-cutover-item-cost`. If the timestamp ends in `000000`, rename the file with another HHMMSS.
2. Write this SQL into the new file:

```sql
-- The opening unit cost a user types for a FIFO or LIFO item on the
-- accounting enable wizard's Inventory step. Without a row, the item opens at
-- the value of its cost layers dated before the cutover. Only wizard state:
-- the enable reads it once, and nothing reads it after the cutover.

CREATE TABLE IF NOT EXISTS "accountingCutoverItemCost" (
    "id" TEXT NOT NULL DEFAULT id('acic'),
    "companyId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unitCost" NUMERIC NOT NULL,

    "createdBy" TEXT NOT NULL REFERENCES "user"("id"),
    "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    "updatedBy" TEXT REFERENCES "user"("id"),
    "updatedAt" TIMESTAMP WITH TIME ZONE,

    CONSTRAINT "accountingCutoverItemCost_pkey" PRIMARY KEY ("id", "companyId"),
    CONSTRAINT "accountingCutoverItemCost_companyId_itemId_key"
        UNIQUE ("companyId", "itemId"),
    CONSTRAINT "accountingCutoverItemCost_unitCost_check" CHECK ("unitCost" >= 0),
    CONSTRAINT "accountingCutoverItemCost_companyId_fkey" FOREIGN KEY ("companyId")
        REFERENCES "company"("id") ON DELETE CASCADE,
    CONSTRAINT "accountingCutoverItemCost_itemId_fkey" FOREIGN KEY ("itemId")
        REFERENCES "item"("id") ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_companyId_idx"
    ON "accountingCutoverItemCost" ("companyId");
CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_itemId_idx"
    ON "accountingCutoverItemCost" ("itemId");
CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_createdBy_idx"
    ON "accountingCutoverItemCost" ("createdBy");
CREATE INDEX IF NOT EXISTS "accountingCutoverItemCost_updatedBy_idx"
    ON "accountingCutoverItemCost" ("updatedBy");

ALTER TABLE "accountingCutoverItemCost" ENABLE ROW LEVEL SECURITY;
```

**Verify:**
```bash
ls packages/database/supabase/migrations | grep accounting-cutover-item-cost
# Expected: one file name
```

**Out of scope:** policies (Task 2), any change to `itemCost`.

## Task 2: Register the table in the authz manifest and the access registry

**Depends on:** Task 1
**Files:**
- Modify: `packages/database/src/authz/manifest.ts` — add `accountingCutoverItemCost: company(),` below `accountingCutoverIgnoredInvoice: company(),`.
- Modify: `packages/database/src/access/pages/settings.ts` — in `settings.accounting`, add the table to `tables` and to `alsoWrittenBy` with `["accounting.reporting"]`.
- Modify: `packages/database/src/access/pages/accounting.ts` — in `accounting.reporting`, add the table to `readers`.

**Steps:**
1. Make the three edits above. Keep the existing comments.

**Verify:**
```bash
pnpm --filter @carbon/database typecheck
# Expected: exit 0
```

## Task 3: Apply the migration, ship the RLS migration, regenerate types

**Depends on:** Tasks 1–2
**Steps:**
1. Run `pnpm db:migrate`. It applies the migration, syncs the authz rules locally and regenerates the types.
2. Run `pnpm --filter @carbon/database authz migration accounting-cutover-item-cost-rls`.
3. Run `pnpm --filter @carbon/database authz check`.

If the local database does not run, STOP and report. Do not rebuild the database.

**Verify:**
```bash
grep -c "accountingCutoverItemCost" packages/database/src/types.ts
# Expected: a number above 0
pnpm --filter @carbon/database authz check
# Expected: exit 0
```

## Task 4: Read and write the typed cost in `accounting-cutover/inventory.ts`

**Depends on:** Task 3
**Files:**
- Modify: `packages/database/src/accounting-cutover/inventory.ts`
- Modify: `packages/database/src/accounting-cutover-reads.ts` — export `setCutoverItemCost`.

**Steps:**
1. Add to `CutoverInventoryItem`:
   - `layerUnitCost: number | null` — the cost from the layers for FIFO and LIFO, `null` otherwise.
   - `costOverridden: boolean`.
2. Add the pure, exported function:

```ts
/**
 * The unit cost an item opens at. A FIFO or LIFO item takes the cost typed on
 * the wizard's Inventory step, else its layer value; an Average item its
 * `itemCost.unitCost`; a Standard item its standard cost.
 */
export function openingUnitCost(args: {
  costingMethod: string;
  layerUnitCost: number | null;
  typedUnitCost: number | null;
  unitCost: number;
  standardCost: number;
}): { unitCost: number; costOverridden: boolean } {
  if (args.costingMethod === "Standard") {
    return { unitCost: args.standardCost, costOverridden: false };
  }
  if (args.costingMethod === "FIFO" || args.costingMethod === "LIFO") {
    if (args.typedUnitCost !== null) {
      return { unitCost: args.typedUnitCost, costOverridden: true };
    }
    return { unitCost: args.layerUnitCost ?? 0, costOverridden: false };
  }
  return { unitCost: args.unitCost, costOverridden: false };
}
```

3. In `inventoryRowsFor`, add a third read to the `Promise.all`: `itemId` and `unitCost` of `accountingCutoverItemCost` where `companyId = companyId`. Build a `Map<itemId, number>`.
4. In the row map, compute `layerUnitCost` with `unitCostAtCutover` for FIFO and LIFO only (`null` otherwise), then call `openingUnitCost`. Return `unitCost`, `layerUnitCost` and `costOverridden`.
5. Update the doc comment of `getCutoverInventory` to name the typed cost.
6. Add the write:

```ts
/**
 * Sets the opening unit cost of a FIFO or LIFO item, or clears it with
 * `null`. Returns a refusal for the user, or null when it saved. Refused after
 * the cutover: the enable has used the costs.
 */
export async function setCutoverItemCost(
  db: CutoverDb,
  {
    companyId,
    userId,
    itemId,
    unitCost
  }: { companyId: string; userId: string; itemId: string; unitCost: number | null }
): Promise<string | null> {
  return withTransaction(db, async (trx) => {
    if (await readAccountingCutoverDate(trx, companyId)) {
      return ACCOUNTING_ALREADY_SET_UP;
    }
    const cost = await trx
      .selectFrom("itemCost")
      .select("costingMethod")
      .where("itemId", "=", itemId)
      .where("companyId", "=", companyId)
      .executeTakeFirst();
    if (!cost) return "The item could not be found";
    if (cost.costingMethod !== "FIFO" && cost.costingMethod !== "LIFO") {
      return "Only a FIFO or LIFO item takes a typed opening cost";
    }
    if (unitCost === null) {
      await trx
        .deleteFrom("accountingCutoverItemCost")
        .where("companyId", "=", companyId)
        .where("itemId", "=", itemId)
        .execute();
      return null;
    }
    await trx
      .insertInto("accountingCutoverItemCost")
      .values({ companyId, itemId, unitCost: round(unitCost), createdBy: userId })
      .onConflict((oc) =>
        oc.columns(["companyId", "itemId"]).doUpdateSet({
          unitCost: round(unitCost),
          updatedBy: userId,
          updatedAt: sql`now()`
        })
      )
      .execute();
    return null;
  });
}
```

7. Import `withTransaction` from `../client`, and `readAccountingCutoverDate`, `ACCOUNTING_ALREADY_SET_UP` from where `shared.ts` imports them. If `ACCOUNTING_ALREADY_SET_UP` is not exported there, STOP and report.
8. Export `setCutoverItemCost` and `openingUnitCost` from `accounting-cutover-reads.ts` beside `setCutoverInvoiceIgnored`.

**Verify:**
```bash
pnpm --filter @carbon/database typecheck
# Expected: exit 0
```

**Out of scope:** `planInventoryReset`, `resetAndRecostInventory` (they read `unitCost` and need no change).

## Task 5: Unit-test the cost choice

**Depends on:** Task 4
**Files:**
- Modify: `packages/database/src/accounting-cutover/inventory.test.ts`

**Steps:**
1. Add `layerUnitCost: null, costOverridden: false` to the `item` helper.
2. Add `describe("openingUnitCost")` with 4 cases: FIFO with a typed cost (typed, overridden); LIFO with no typed cost (layer, not overridden); Average with a typed cost (unit cost, not overridden); Standard with a typed cost (standard cost, not overridden).

**Verify:**
```bash
pnpm --filter @carbon/database exec vitest run src/accounting-cutover/inventory.test.ts
# Expected: all tests pass
```

## Task 6: Database-test the write and the enable

**Depends on:** Task 4
**Files:**
- Create: `e2e/database/accounting/activate-accounting/item-cost-override.test.ts`
- Copy from (precedent): `e2e/database/accounting/activate-accounting/ignored-invoices.test.ts` and the setup of `activate-accounting.test.ts`

**Steps:**
1. Test 1, "a typed cost decides a FIFO item's opening value":
   1. `createUnbookedCompany(db)`, `receiveFiveParts` twice (unit prices 8 and 12), `moveBeforeCutover`.
   2. Read `getCutoverInventory`: expect `costOverridden: false` and `layerUnitCost` equal to `unitCost`.
   3. `setCutoverItemCost` with `unitCost: 2.5`: expect `null`.
   4. Read again: expect `unitCost: 2.5`, `costOverridden: true`. `getMigrationClearing` inventory total moves to 25.
   5. `setCutoverItemCost` with `unitCost: null`: the row cost returns to the layer cost.
   6. Set 2.5 again. Save a trial balance that ties (copy the precedent's `saveOpeningTrialBalance` call) and enable with `activateAccounting`.
   7. Expect the opening `costLedger` layer of the part (postingDate the day before the cutover, or the reset layer the precedent reads) to have quantity 10 and cost 25.
   8. Expect `itemCost.unitCost` unchanged (10, the fixture's value).
2. Test 2, "the write refuses an Average item and a company with a cutover": set the part to Average, expect the refusal text. Set it back to FIFO, enable, then expect `ACCOUNTING_ALREADY_SET_UP`.

If the precedent helpers do not exist with these names, STOP and report.

**Verify:**
```bash
pnpm --filter @carbon/e2e database accounting/activate-accounting/item-cost-override.test.ts
# Expected: 2 tests pass
```

## Task 7: Add the validator and the service function

**Depends on:** Task 4
**Files:**
- Modify: `apps/erp/app/modules/accounting/accounting.models.ts` — after `cutoverIgnoredInvoiceValidator`.
- Modify: `apps/erp/app/modules/accounting/accounting.server.ts` — after `enableAccountingCutover`.

**Steps:**
1. Add:

```ts
/** The Inventory step's typed opening cost: an empty unit cost clears it. */
export const cutoverItemCostValidator = z.object({
  itemId: z.string().min(1, { message: "Item is required" }),
  unitCost: zfd.numeric(z.number().min(0).optional())
});
```

2. Add:

```ts
/**
 * Set the opening unit cost of a FIFO or LIFO item.
 *
 * @remarks
 * Wizard state for the enable: the item opens at this cost instead of its
 * layer value. A null unit cost clears it. Refused after the cutover, and for
 * an item that is not FIFO or LIFO. Not published: the activation wizard is
 * its only caller.
 */
export const setCutoverItemCost = defineServiceFn({
  input: z.object({ itemId: z.string(), unitCost: z.number().min(0).nullable() }),
  permission: { anyOf: accountingActivationGate("Edit") },
  async run(ctx, input) {
    const refusal = await setCutoverItemCostBlock(ctx.asSystem.pg, {
      companyId: ctx.company.id,
      userId: ctx.auditUserId,
      itemId: input.itemId,
      unitCost: input.unitCost
    });
    if (refusal) return ctx.error("rule", refusal);
    return { itemId: input.itemId };
  }
});
```

3. Import `setCutoverItemCost as setCutoverItemCostBlock` from `@carbon/database/accounting-cutover-reads`.

**Verify:**
```bash
pnpm --filter @carbon/checks exec vitest run src/run.test.ts
# Expected: no new violation
```

## Task 8: Add the route action

**Depends on:** Task 7
**Files:**
- Modify: `apps/erp/app/routes/x+/accounting+/activation.inventory.tsx`
- Copy from (precedent): the action shape in `.claude/rules/conventions-forms.md` → "3. Route Action"

**Steps:**
1. Add:

```ts
export async function action(args: ActionFunctionArgs) {
  const input = await validator(cutoverItemCostValidator).request(args);
  if ("invalid" in input) return input.invalid;
  const { api } = await authorize(args.request);
  return api.accounting.setCutoverItemCost({
    itemId: input.data.itemId,
    unitCost: input.data.unitCost ?? null
  });
}
```

2. Change the section description to say: the enable resets each item's stock at the unit cost below; FIFO and LIFO costs come from the cost layers unless edited.

**Verify:** covered by Task 12's typecheck.

## Task 9: Make FIFO and LIFO rows editable in `InventoryCostTable`

**Depends on:** Tasks 4, 8
**Files:**
- Modify: `apps/erp/app/modules/accounting/ui/Activation/InventoryCostTable.tsx`
- Copy from (precedent): the Average `NumberField` in the same file (lines 186–208), and `Badge` / `IconButton` from `@carbon/react`.

**Steps:**
1. In `InventoryCostRow`, compute `isLayered = costingMethod === "FIFO" || costingMethod === "LIFO"` and `canEditOpeningCost = permissions.has({ "settings.accounting": "Edit" }) || permissions.has({ "accounting.reporting": "Edit" })`.
2. Add a second `useAction` (`saveOpening`) with the same `onError`.
3. If `isLayered && canEditOpeningCost`, render a `NumberField` like the Average one. Its `onChange` submits `{ itemId, unitCost: String(value) }` with `method: "post"` and no `action` (the route's own action).
4. If `item.costOverridden`, render beside the field an "Edited" `Badge` and an `IconButton` (`LuRotateCcw`, `aria-label` "Use the cost layers") that submits `{ itemId, unitCost: "" }`.
5. The tooltip of a layered row shows "The value of the cost layers dated before the cutover: {layerUnitCost}" with `Money`.
6. Keep the Average branch and the Standard read-only branch as they are.
7. Update the component's doc comment.
8. Disable each field while its fetcher is pending (`isDisabled`), as the Average field does.

**Verify:** covered by Task 12, plus the browser check in Task 12 step 7.

## Task 10: Update the docs, the old spec and this spec

**Depends on:** Task 9
**Files:**
- Modify: `apps/erp/app/modules/accounting/AGENTS.md` — the `activation.inventory.tsx` sentence and enable step 2.
- Modify: `docs/content/docs/reference/accounting.mdx` — lines 136 and 154.
- Modify: `.ai/specs/implemented/2026-10-08-accounting-cutover.md` — the section 3 step 2 table, and a changelog line that points to the new spec.
- Modify: `.ai/specs/implemented/2026-12-01-cutover-inventory-cost-edit.md` — status and changelog.

**Steps:**
1. Say the FIFO / LIFO cost is editable, kept in `accountingCutoverItemCost`, and needs Edit on accounting setup.
2. Keep STE-80.

**Verify:**
```bash
grep -n "accountingCutoverItemCost" apps/erp/app/modules/accounting/AGENTS.md docs/content/docs/reference/accounting.mdx
# Expected: at least one hit in each file
```

## Task 11: Fill the translations

**Depends on:** Task 9
**Steps:**
1. Run `pnpm lingui:extract`.
2. If the `.po` diff holds more than the new strings, keep only the new strings' entries.
3. Fill the empty `msgstr` of the new strings with the `translate` skill.

**Verify:**
```bash
git diff --stat packages/locale/locales
# Expected: only .po files, changes limited to the new strings
```

## Task 12: Run the gates

**Depends on:** every task
**Steps:**
1. `pnpm --filter @carbon/database typecheck` — exit 0.
2. `pnpm exec turbo run typecheck --filter=erp` — exit 0 (main agent only).
3. `pnpm run lint` — no new error.
4. `pnpm exec oxfmt --check` on the changed files — clean.
5. `pnpm --filter @carbon/database exec vitest run src/accounting-cutover` — pass.
6. `pnpm --filter @carbon/e2e database accounting/activate-accounting` — pass.
7. `pnpm --filter @carbon/checks exec vitest run src/run.test.ts` — pass.
8. If the dev stack runs, check acceptance criteria 1–4 in the browser with `/test`. If it does not run, say so in the report.

**Verify:** each command above exits 0.
