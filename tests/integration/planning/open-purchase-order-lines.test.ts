// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Planning reads open purchase order lines as incoming supply. Receiving an
// outside-processing line stocks nothing (the job it serves is the supply),
// so counting it too made planning see a job's quantity twice.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";

async function openPurchaseOrder(
  company: Company,
  key: string,
  purchaseOrderType: "Purchase" | "Outside Processing"
) {
  const purchaseOrderId = `${company.prefix}-po-${key}`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: `PO-${key}`,
        purchaseOrderType,
        status: "To Receive",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: company.locationId,
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id: `${company.prefix}-pol-${key}`,
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 10,
        supplierUnitPrice: 5,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return `${company.prefix}-pol-${key}`;
}

test("planning supply leaves out outside-processing purchase order lines", async ({
  company,
  db
}) => {
  const bought = await openPurchaseOrder(company, "bought", "Purchase");
  const outside = await openPurchaseOrder(
    company,
    "outside",
    "Outside Processing"
  );

  const supply = await db
    .selectFrom("openPurchaseOrderLines")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("id", "in", [bought, outside])
    .execute();
  expect(supply.map((line) => line.id)).toEqual([bought]);
});
