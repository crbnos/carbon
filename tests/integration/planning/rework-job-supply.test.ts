// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A rework job returns units it took from stock, so planning never counts it
// as supply. Its units stay on hand until the job is released.

import { seedBatch, USER } from "@tests/helpers/company";
import { insertReworkJob, reworkStock } from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

test("a rework job is not supply in MRP or in the inventory quantities", async ({
  company: f,
  db
}) => {
  const stock = await reworkStock(f);
  const rework = await insertReworkJob(f, stock.serialItemId, "a", 2);
  const making = `${f.prefix}-job-make`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("job")
      .values({
        id: making,
        jobId: "J-make",
        itemId: stock.serialItemId,
        quantity: 3,
        status: "Planned",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

  const supply = await db
    .selectFrom("openProductionOrders")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("id", "in", [rework, making])
    .execute();
  expect(supply.map((row) => row.id)).toEqual([making]);

  const { rows } = await sql<{
    quantityOnHand: number;
    quantityOnProductionOrder: number;
  }>`SELECT "quantityOnHand", "quantityOnProductionOrder"
     FROM get_inventory_quantities(${f.companyId}, ${f.locationId}, ${stock.serialItemId})`.execute(
    db
  );
  expect(
    rows.map((row) => [
      Number(row.quantityOnHand),
      Number(row.quantityOnProductionOrder)
    ])
  ).toEqual([[2, 3]]);
});
