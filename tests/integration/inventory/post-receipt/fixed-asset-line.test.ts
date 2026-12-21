// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Posting a purchase order receipt of a fixed asset through the operation:
// the asset's order line has no receipt line, only a fixed asset line, and
// the post's checks must count it as read.

import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.server";
import { invokeCreate } from "~/modules/shared/shared.service";

test("a receipt of a fixed asset on an approved order posts and receives its order line", async ({
  as,
  company,
  db
}) => {
  const purchaseOrderId = `${company.prefix}-po-asset`;
  await seedBatch(company, async (trx) => {
    const filler = company.account("filler");
    const assetClass = await trx
      .insertInto("fixedAssetClass")
      .values({
        name: `${company.prefix} machinery`,
        assetAccountId: filler,
        accumulatedDepreciationAccountId: filler,
        depreciationExpenseAccountId: filler,
        writeOffAccountId: filler,
        writeDownAccountId: filler,
        lossOnDisposalAccountId: filler,
        gainOnDisposalAccountId: filler,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const asset = await trx
      .insertInto("fixedAsset")
      .values({
        fixedAssetId: `${company.prefix}-FA`,
        name: "CNC machining center",
        fixedAssetClassId: assetClass.id,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-ASSET",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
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
        purchaseOrderLineType: "Fixed Asset",
        assetId: asset.id,
        purchaseQuantity: 1,
        supplierUnitPrice: 1000,
        exchangeRate: 1,
        conversionFactor: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  await db
    .updateTable("receiptFixedAssetLine")
    .set({ received: true })
    .where("receiptId", "=", receipt.id)
    .where("companyId", "=", company.companyId)
    .execute();

  unwrap(await postReceipt(as.system(), { receiptId: receipt.id }));

  const line = await db
    .selectFrom("purchaseOrderLine")
    .select(["quantityReceived", "receivedComplete"])
    .where("purchaseOrderId", "=", purchaseOrderId)
    .executeTakeFirstOrThrow();
  expect([Number(line.quantityReceived), line.receivedComplete]).toEqual([
    1,
    true
  ]);
  // On the books at cost, and not in service: it does not depreciate yet.
  expect(
    await db
      .selectFrom("fixedAsset")
      .select(["status", "depreciationStartDate"])
      .where("fixedAssetId", "=", `${company.prefix}-FA`)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Active", depreciationStartDate: null });
});
