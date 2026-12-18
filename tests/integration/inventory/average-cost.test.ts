// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Average item's unit cost against the live database: a purchase receipt
// averages its cost into the stock on hand, and voiding it takes it out again.

import { type Company, unwrap, seedBatch } from "@tests/helpers/company";
import { receiveFromPurchaseOrder, stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function useAverageCost(company: Company, unitCost: number) {
  await seedBatch(company, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
}

async function unitCostOf(company: Company): Promise<number> {
  const row = await company.db
    .selectFrom("itemCost")
    .select("unitCost")
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return Number(row.unitCost);
}

test("a purchase receipt averages an Average item's cost into the stock on hand, and its void takes it out", async ({
  company
}) => {
  await useAverageCost(company, 10);
  await stockPart(company, 10);

  // 10 on hand at 10, 10 received at 20.
  const receiptId = await receiveFromPurchaseOrder(company, "1", 20);
  expect(await unitCostOf(company)).toBe(15);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "void", receiptId },
      postReceipt
    )
  );
  expect(await unitCostOf(company)).toBe(10);
});
