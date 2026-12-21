// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Changing a Draft receipt's location rebuilds it from the purchase order; the
// rebuild must keep the location the user chose, not fall back to the order's.

import { type Company, USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { invokeCreate } from "~/modules/shared/shared.service";

async function purchaseOrderAt(
  company: Company,
  storageUnitId?: string
): Promise<string> {
  const purchaseOrderId = `${company.prefix}-po-location`;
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
        purchaseOrderId: "PO-LOCATION",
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
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        storageUnitId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return purchaseOrderId;
}

async function receiptLocation(company: Company, receiptId: string) {
  const row = await company.db
    .selectFrom("receipt")
    .select("locationId")
    .where("id", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return row.locationId;
}

test("a new receipt takes the purchase order's location, not the caller's default", async ({
  company
}) => {
  const purchaseOrderId = await purchaseOrderAt(company);
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.otherLocationId
    })
  );
  expect(await receiptLocation(company, receipt.id)).toBe(company.locationId);
});

test("a Draft receipt moved to another location keeps that location", async ({
  company
}) => {
  const purchaseOrderId = await purchaseOrderAt(company);
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );

  unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.otherLocationId,
      receiptId: receipt.id
    })
  );
  expect(await receiptLocation(company, receipt.id)).toBe(
    company.otherLocationId
  );
});

test("a receipt moved to another location does not keep a bin of the old one", async ({
  company,
  db
}) => {
  const binAtOldLocation = `${company.prefix}-bin-a`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("storageUnit")
      .values({
        id: binAtOldLocation,
        name: "Old location bin",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const purchaseOrderId = await purchaseOrderAt(company, binAtOldLocation);
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  const lineBin = () =>
    db
      .selectFrom("receiptLine")
      .select(["locationId", "storageUnitId"])
      .where("receiptId", "=", receipt.id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
  expect(await lineBin()).toEqual({
    locationId: company.locationId,
    storageUnitId: binAtOldLocation
  });

  unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.otherLocationId,
      receiptId: receipt.id
    })
  );
  expect(await lineBin()).toEqual({
    locationId: company.otherLocationId,
    storageUnitId: null
  });
});
