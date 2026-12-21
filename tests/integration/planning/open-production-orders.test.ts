// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Planning reads an open job as incoming supply. Its scrap allowance is
// expected to be lost, so only its good units count: MRP, available-to-promise,
// the buildable check and the item planning chart all read this one column.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

async function openJob(
  company: Company,
  key: string,
  quantities: {
    quantity: number;
    scrapQuantity: number;
    quantityReceivedToInventory: number;
  }
) {
  const id = `${company.prefix}-job-${key}`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("job")
      .values({
        id,
        jobId: `J-${key}`,
        itemId: company.assemblyId,
        status: "Ready",
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER,
        ...quantities
      })
      .execute()
  );
  return id;
}

test("an open job's supply is its good units less what it received", async ({
  company,
  db
}) => {
  const fresh = await openJob(company, "fresh", {
    quantity: 100,
    scrapQuantity: 5,
    quantityReceivedToInventory: 0
  });
  const partly = await openJob(company, "partly", {
    quantity: 10,
    scrapQuantity: 1,
    quantityReceivedToInventory: 4
  });
  // Made more than asked: the extra good units owe no further supply.
  const over = await openJob(company, "over", {
    quantity: 10,
    scrapQuantity: 2,
    quantityReceivedToInventory: 11
  });

  const supply = await db
    .selectFrom("openProductionOrders")
    .select(["id", "quantityToReceive"])
    .where("companyId", "=", company.companyId)
    .execute();
  const byId = Object.fromEntries(
    supply.map((row) => [row.id, Number(row.quantityToReceive)])
  );
  expect(byId).toEqual({ [fresh]: 100, [partly]: 6, [over]: 0 });
});
