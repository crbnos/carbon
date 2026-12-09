# One minimum charge for outside processing lines — implementation plan

**Spec:** .ai/specs/2026-12-09-outside-processing-shared-minimum.md
**Research:** .ai/research/outside-processing-shared-minimum.md
**Closest sibling:** the purchase order line price edit (`updatePurchaseOrderLine`); the issue-credit modal of a purchase return order
**Branch:** eng-376-outside-processing-shared-minimum

## Progress

- [ ] Task 1: Add the `staging` set to the purchase order machine
- [ ] Task 2: Write the pricing function and its unit tests
- [ ] Task 3: Write the target rule and the move refusal, with unit tests
- [ ] Task 4: Price release lines with the pricing function and check release targets
- [ ] Task 5: Add Reprice: the preview and the write
- [ ] Task 6: Add Move lines
- [ ] Task 7: Add the route actions and the paths
- [ ] Task 8: Add the dialogs and the menu items
- [ ] Task 9: Update the module guide and the product docs
- [ ] Task 10: Verify in the browser

## Dependencies

- Task 2 and Task 3 need Task 1.
- Task 4 needs Task 2 and Task 3.
- Task 5 and Task 6 need Task 4 (`insertOutsideProcessingPurchaseOrder`, tax helpers).
- Task 7 needs Task 5 and Task 6. Task 8 needs Task 7.
- Task 9 and Task 10 come last.

---

## Task 1: Add the `staging` set to the purchase order machine

**Depends on:** none
**Files:**

- Modify: `packages/database/src/lifecycle/purchaseOrder.ts` — add the set name to the type list and `staging: ["Draft", "Planned"]` to `sets`.

**Steps:**

1. Add `| "staging"` to the set names of `defineMachine`.
2. Add `staging: ["Draft", "Planned"]` to `sets`, with a one-line comment: the statuses before the order goes to the supplier.

**Verify:**

```bash
cd packages/database && pnpm exec vitest run src/lifecycle/lifecycle.test.ts
# Expected: all tests pass
```

**Out of scope:** `planningEditable`, `reopenTo` and every other set.

## Task 2: Write the pricing function and its unit tests

**Depends on:** Task 1
**Files:**

- Modify: `apps/erp/app/modules/purchasing/purchasing.utils.ts` — add `priceOutsideProcessingLines`.
- Modify: `apps/erp/app/modules/purchasing/purchasing.utils.test.ts` — add the cases.
- Copy from (precedent): `allocateSalesHeaderShipping` in `packages/database/src/sales-posting-amounts.ts`.

**Steps:**

1. Write the tests first, one `it` for each acceptance criterion of the spec section "Pricing".
2. Add the function with this signature:

```ts
export type OutsideProcessingPriceLine = {
  quantity: number;
  unitCost: number;
  minimumCost: number;
};
export function priceOutsideProcessingLines(
  lines: OutsideProcessingPriceLine[],
  exchangeRate: number
): {
  baseTotal: number; // supplier currency
  minimum: number; // supplier currency
  total: number; // supplier currency
  lines: { amount: number; supplierUnitPrice: number }[];
};
```

3. Treat a quantity, unit cost or minimum that is not finite or below 0 as 0.
4. Treat an exchange rate that is not finite or not above 0 as 1.
5. Spread with `distributeRoundingResidual` and round with `round` from `@carbon/database/precision`.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/purchasing/purchasing.utils.test.ts
# Expected: all tests pass
```

**Out of scope:** any database read.

## Task 3: Write the target rule and the move refusal, with unit tests

**Depends on:** Task 1
**Files:**

- Modify: `apps/erp/app/modules/purchasing/purchasing.models.ts` — add `outsideProcessingTargetRefusal` and `purchaseOrderLineMoveRefusal`.
- Modify: `apps/erp/app/modules/purchasing/purchasing.models.test.ts` — add the cases.
- Copy from (precedent): `purchaseOrderLineDeleteRefusal` in the same file.

**Steps:**

1. Write the tests first: one for each rule of spec section 5 and each row of section 6.
2. Add `outsideProcessingTargetRefusal(target, { supplierId, currencyCode })`. It returns a message or null. It asks `purchaseOrderStatus.is("staging", status)`.
3. Add `purchaseOrderLineMoveRefusal(line, references)`. `references` holds the count of rows of each table of section 6 that name the line. It returns a message or null.
4. Name the job's readable id in each line message.

**Verify:**

```bash
cd apps/erp && pnpm exec vitest run app/modules/purchasing/purchasing.models.test.ts
# Expected: all tests pass
```

**Out of scope:** database reads.

## Task 4: Price release lines with the pricing function and check release targets

**Depends on:** Task 2, Task 3
**Files:**

- Modify: `apps/erp/app/modules/shared/shared.service.ts` — the `purchaseOrderFromJob` case; add `insertOutsideProcessingPurchaseOrder` and `outsideProcessingTargetsRefusal`.
- Modify: `apps/erp/app/modules/production/production.server.ts` — `releaseCheckedJobs` checks the targets before its loop.
- Modify: `apps/erp/app/modules/production/ui/Jobs/JobHeader.tsx` — the draft order query of `JobStartModal`.
- Create: `tests/integration/purchasing/outside-processing-pricing.test.ts`.

**Steps:**

1. Write the release tests of the spec section "Release" first.
2. Move the order insert of `purchaseOrderFromJob` (interaction, sequence, order, delivery, payment) into `insertOutsideProcessingPurchaseOrder(trx, header)`. Keep it in `shared.service.ts`: `purchasing.service.ts` imports that file, not the reverse.
3. Read the existing order's `exchangeRate`, `status`, `supplierId`, `currencyCode` and `purchaseOrderType`.
4. Refuse an existing order that fails `outsideProcessingTargetRefusal`. Throw `InvalidInputError`.
5. Price each operation with `priceOutsideProcessingLines([one line], rate)`. Use the order's rate.
6. Compute the tax base with `taxableBase(supplierUnitPrice, purchaseQuantity, 0)`.
7. Add `outsideProcessingTargetsRefusal(db, companyId, purchaseOrdersBySupplierId)`. `releaseCheckedJobs` calls it before the first job and returns a `rule` refusal.
8. In `JobStartModal`, filter the draft query to `purchaseOrderType` Outside Processing and the `staging` statuses.

**Verify:**

```bash
crbn test --integration -- integration/purchasing/outside-processing-pricing.test.ts integration/production/release-jobs.test.ts
# Expected: all tests pass
```

**Out of scope:** the supplier process resolution and the job status flow.

## Task 5: Add Reprice: the preview and the write

**Depends on:** Task 4
**Files:**

- Modify: `apps/erp/app/modules/purchasing/purchasing.service.ts` — add `readOutsideProcessingRepricing` and `repriceOutsideProcessingLines`.
- Modify: `apps/erp/app/modules/purchasing/purchasing.server.ts` — add `getOutsideProcessingRepricing` and `repriceOutsideProcessingLines`.
- Modify: `tests/integration/purchasing/outside-processing-pricing.test.ts`.
- Copy from (precedent): `updatePurchaseOrderLine` in `purchasing.server.ts`.

**Steps:**

1. Write the Reprice tests of the spec first.
2. Read the order, its lines with a `jobOperationId`, their job operations, their items and their tax codes in 5 queries or fewer.
3. Group the lines by `processId`. Price each group with `priceOutsideProcessingLines`.
4. For each line with a tax code, restate `supplierTaxAmount` with `decidePurchaseTaxAmount` and `taxableBase(price, quantity, supplierShippingCost)`.
5. Run the write in `amendPurchaseOrder`. Read again under the lock. Refuse a status outside `staging`.
6. Refuse when a computed price differs from the sent price.
7. Write all lines in one `UPDATE … FROM (VALUES …)` with `companyId` and `purchaseOrderId`. Return the ids.

**Verify:**

```bash
crbn test --integration -- integration/purchasing/outside-processing-pricing.test.ts
# Expected: all tests pass
```

**Out of scope:** lines with no `jobOperationId`; finalize.

## Task 6: Add Move lines

**Depends on:** Task 4
**Files:**

- Modify: `apps/erp/app/modules/purchasing/purchasing.service.ts` — add `movePurchaseOrderLines` and `getOutsideProcessingMoveTargets`.
- Modify: `apps/erp/app/modules/purchasing/purchasing.server.ts` — add the 2 service functions.
- Modify: `tests/integration/purchasing/outside-processing-pricing.test.ts`.

**Steps:**

1. Write the Move tests of the spec first, with one two-connection test.
2. Lock the source and the target with `withPurchaseOrderEditLock`.
3. Inside one transaction, read the orders and the lines. Count the references of each section 6 table.
4. Refuse with `outsideProcessingTargetRefusal` and `purchaseOrderLineMoveRefusal`.
5. If there is no target, create it with `insertOutsideProcessingPurchaseOrder` from the source header.
6. Update the lines in one statement: `purchaseOrderId`, `exchangeRate`, `sortOrder`, audit columns.
7. Set `createdFromPlanning` to false on both orders.

**Verify:**

```bash
crbn test --integration -- integration/purchasing/outside-processing-pricing.test.ts
# Expected: all tests pass
```

**Out of scope:** deleting the empty source order.

## Task 7: Add the route actions and the paths

**Depends on:** Task 5, Task 6
**Files:**

- Create: `apps/erp/app/routes/x+/purchase-order+/$orderId.reprice.tsx` — loader (preview) and action (write).
- Create: `apps/erp/app/routes/x+/purchase-order+/$orderId.move-lines.tsx` — loader (targets) and action (move).
- Modify: `apps/erp/app/utils/path.ts` — `purchaseOrderReprice`, `purchaseOrderMoveLines`.
- Copy from (precedent): `apps/erp/app/routes/x+/purchase-order+/$orderId.$lineId.date.tsx`, `apps/erp/app/routes/x+/purchase-return-order+/$id.credit.tsx`.

**Steps:**

1. Validate each action with `validator(...).request(args, { params: ["orderId"] })`.
2. Call the service function from `authorize(args.request)` and return its result.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no errors
```

## Task 8: Add the dialogs and the menu items

**Depends on:** Task 7
**Files:**

- Create: `apps/erp/app/modules/purchasing/ui/PurchaseOrder/RepriceOutsideProcessingModal.tsx`.
- Create: `apps/erp/app/modules/purchasing/ui/PurchaseOrder/MovePurchaseOrderLinesModal.tsx`.
- Modify: `PurchaseOrderHeader.tsx` — 2 menu items and the 2 modals.
- Modify: `PurchaseOrderExplorer.tsx` — Move to purchase order in the line menu.
- Copy from (precedent): `apps/erp/app/modules/purchasing/ui/PurchaseReturnOrders/PurchaseReturnOrderCreditModal.tsx`.

**Steps:**

1. Load the preview with a fetcher on mount. Submit with `useAction`, which toasts the result.
2. Show each menu item only when the order is in `staging` and the user has Edit.
3. Show Move to purchase order only on a line with a `jobOperationId`.

**Verify:**

```bash
pnpm exec turbo run typecheck --filter=erp
# Expected: no errors
```

## Task 9: Update the module guide and the product docs

**Depends on:** Task 8
**Files:**

- Modify: `apps/erp/app/modules/purchasing/AGENTS.md` — "Where to start reading" lines for Reprice and Move lines.
- Modify: the outside processing page under `docs/content/` that describes release to a purchase order.

**Verify:**

```bash
grep -n "repriceOutsideProcessingLines\|movePurchaseOrderLines" apps/erp/app/modules/purchasing/AGENTS.md
# Expected: 2 lines
```

## Task 10: Verify in the browser

**Depends on:** Task 9
**Steps:**

1. Boot the worktree's stack.
2. Release 3 jobs with outside work onto separate Draft orders.
3. Move the lines onto one order. Run Reprice. Check the totals against the spec example.

**Verify:** the order shows 3 lines at 7.50 for quantities 10, 5 and 5, and a total of 150.00 before tax.
