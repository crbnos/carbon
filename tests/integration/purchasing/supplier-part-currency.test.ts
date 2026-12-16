// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { type Db, testId } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { updatePurchasedPrices } from "~/modules/purchasing/purchasing.service";
import { invokePosting } from "~/modules/shared/shared.service";

// A USD company buying one part from a supplier on a EUR purchase order at
// 0.8 EUR per USD: 8 EUR a box of 2.
async function createSupplierPart(db: Db) {
  const p = testId();
  const companyId = `${p}-company`;
  const ids = {
    item: `${p}-item`,
    supplier: `${p}-supplier`,
    order: `${p}-po`
  };

  await seedBatch({ db }, async (trx) => {
    await sql`
      INSERT INTO "companyGroup" (id, name, "createdBy") VALUES (${`${p}-group`}, ${p}, 'system');
    `.execute(trx);
    await sql`
      INSERT INTO "company" (id, name, "companyGroupId", "baseCurrencyCode")
      VALUES (${companyId}, ${p}, ${`${p}-group`}, 'USD')
    `.execute(trx);
    await sql`
      INSERT INTO "supplier" (id, name, "readableId", "currencyCode", "companyId", "createdBy")
      VALUES (${ids.supplier}, 'One', 'S1', 'EUR', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
      VALUES ('EA', 'Each', ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "item" (id, "readableId", name, type, "replenishmentSystem", "defaultMethodType",
        "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
      VALUES (${ids.item}, 'P-1', 'Part', 'Part', 'Buy', 'Pull from Inventory', 'Inventory', 'EA',
        ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "supplierInteraction" (id, "companyId", "supplierId")
      VALUES (${`${p}-interaction`}, ${companyId}, ${ids.supplier})
    `.execute(trx);
    await sql`
      INSERT INTO "purchaseOrder" (id, "purchaseOrderId", "supplierId", "supplierInteractionId",
        "currencyCode", "exchangeRate", "companyId", "createdBy")
      VALUES (${ids.order}, 'PO-T', ${ids.supplier}, ${`${p}-interaction`}, 'EUR', 0.8,
        ${companyId}, 'system')
    `.execute(trx);
    await sql`
      INSERT INTO "purchaseOrderLine" ("purchaseOrderId", "purchaseOrderLineType", "itemId",
        "purchaseQuantity", "supplierUnitPrice", "exchangeRate", "conversionFactor",
        "companyId", "createdBy")
      VALUES (${ids.order}, 'Part', ${ids.item}, 5, 8, 0.8, 2, ${companyId}, 'system')
    `.execute(trx);
  });

  return {
    db,
    companyId,
    ids,
    ctx: { db, companyId, userId: "system" },
    supplierPart: () =>
      db
        .selectFrom("supplierPart")
        .select(["currencyCode", "supplierUnitPrice", "conversionFactor"])
        .where("itemId", "=", ids.item)
        .where("supplierId", "=", ids.supplier)
        .executeTakeFirst()
  };
}

test("a new supplier part records the order's price as the supplier charged it", async ({
  db
}) => {
  const supplierPart = await createSupplierPart(db);
  const result = await invokePosting(
    supplierPart.ctx,
    "update-purchased-prices",
    {
      source: "purchaseOrder",
      purchaseOrderId: supplierPart.ids.order
    },
    updatePurchasedPrices
  );
  expect(result.error).toBeNull();

  const part = await supplierPart.supplierPart();
  // Per purchase unit (a box of 2), in EUR — not 10 USD, not 5 per each.
  expect(part?.currencyCode).toBe("EUR");
  expect(Number(part?.supplierUnitPrice)).toBe(8);
  expect(Number(part?.conversionFactor)).toBe(2);
});

test("an existing supplier part keeps its currency and gets the price converted", async ({
  db
}) => {
  const supplierPart = await createSupplierPart(db);
  await supplierPart.db
    .insertInto("supplierPart")
    .values({
      itemId: supplierPart.ids.item,
      supplierId: supplierPart.ids.supplier,
      currencyCode: "USD",
      supplierUnitPrice: 99,
      conversionFactor: 2,
      companyId: supplierPart.companyId,
      createdBy: "system"
    })
    .execute();

  const result = await invokePosting(
    supplierPart.ctx,
    "update-purchased-prices",
    {
      source: "purchaseOrder",
      purchaseOrderId: supplierPart.ids.order
    },
    updatePurchasedPrices
  );
  expect(result.error).toBeNull();

  const part = await supplierPart.supplierPart();
  // 8 EUR at the order's 0.8 EUR per USD.
  expect(part?.currencyCode).toBe("USD");
  expect(Number(part?.supplierUnitPrice)).toBe(10);
});
