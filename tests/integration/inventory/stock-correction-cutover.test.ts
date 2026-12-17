// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// // A stock correction refuses a movement dated before the cutover: its value
// sits in the opening balance.

import {
  moveBeforeCutover,
  receiveFiveParts,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { postStockMovementCorrection } from "~/modules/inventory/inventory.service";
import {
  STOCK_CORRECTION_BEFORE_CUTOVER_ERROR,
  invokePosting
} from "~/modules/shared/shared.service";

test("a stock correction of a movement dated before the cutover is refused", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await moveBeforeCutover(company);
  // The company has a cutover; the receipt is dated the day before it.
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: company.cutoverDate })
      .where("id", "=", company.companyId)
      .execute();
  });
  const movement = await db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.partId)
    .where("quantity", ">", 0)
    .executeTakeFirstOrThrow();

  const result = await invokePosting(
    { db: db, companyId: company.companyId, userId: USER },
    "correct-stock-movement",
    { itemLedgerId: movement.id, correctedQuantity: 4 },
    postStockMovementCorrection
  );

  expect(result.error?.message).toBe(STOCK_CORRECTION_BEFORE_CUTOVER_ERROR);
  // Nothing was written: the movement has no correction.
  const corrections = await db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("correctionOfItemLedgerId", "=", movement.id)
    .execute();
  expect(corrections).toEqual([]);
});
