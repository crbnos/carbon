// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { getOpenPurchaseOrderTotal } from "~/modules/purchasing/purchasing.service";

async function purchaseOrder(
  company: Company,
  key: string,
  order: {
    status: "Draft" | "To Receive" | "Completed";
    exchangeRate: number;
    supplierShippingCost: number;
  }
) {
  const id = `${company.prefix}-po-total-${key}`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id,
        purchaseOrderId: `PO-TOTAL-${key}`,
        status: order.status,
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: order.exchangeRate,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id,
        locationId: company.locationId,
        supplierShippingCost: order.supplierShippingCost,
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        id: `${id}-line`,
        purchaseOrderId: id,
        purchaseOrderLineType: "Part" as const,
        itemId: company.partId,
        purchaseQuantity: 10,
        supplierUnitPrice: 10,
        exchangeRate: order.exchangeRate,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

test("adds up the open purchase orders in the base currency, leaving out closed ones", async ({
  company
}) => {
  // 10 × 10 = 100
  await purchaseOrder(company, "draft", {
    status: "Draft",
    exchangeRate: 1,
    supplierShippingCost: 0
  });
  // At 2 supplier units per base unit: lines 100 / 2 = 50, shipping 20 / 2 = 10.
  await purchaseOrder(company, "receive", {
    status: "To Receive",
    exchangeRate: 2,
    supplierShippingCost: 20
  });
  await purchaseOrder(company, "done", {
    status: "Completed",
    exchangeRate: 1,
    supplierShippingCost: 0
  });

  expect(await getOpenPurchaseOrderTotal(company.db, company.companyId)).toBe(
    160
  );
});
