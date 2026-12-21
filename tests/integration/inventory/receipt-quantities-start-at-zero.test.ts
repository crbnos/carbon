// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

async function purchaseOrderWithTwoLines(company: Company): Promise<string> {
  const purchaseOrderId = `${company.prefix}-po-blind`;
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
        purchaseOrderId: "PO-BLIND",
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
      .values(
        ["line-1", "line-2"].map((key) => ({
          id: `${company.prefix}-pol-${key}`,
          purchaseOrderId,
          purchaseOrderLineType: "Part" as const,
          itemId: company.partId,
          purchaseQuantity: 10,
          supplierUnitPrice: 10,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return purchaseOrderId;
}

async function setStartAtZero(company: Company, value: boolean) {
  await company.db
    .updateTable("companySettings")
    .set({ receiptQuantitiesStartAtZero: value })
    .where("id", "=", company.companyId)
    .execute();
}

async function receiptLines(company: Company, receiptId: string) {
  return company.db
    .selectFrom("receiptLine")
    .select(["id", "lineId", "receivedQuantity", "outstandingQuantity"])
    .where("receiptId", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .orderBy("lineId")
    .execute();
}

test("a receipt starts each line at the quantity to receive when the setting is off", async ({
  company
}) => {
  const purchaseOrderId = await purchaseOrderWithTwoLines(company);
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );

  const lines = await receiptLines(company, receipt.id);
  expect(lines.map((l) => Number(l.receivedQuantity))).toEqual([10, 10]);
});

test("with the setting on, a receipt starts at 0 and posts only the lines that were received", async ({
  company,
  db
}) => {
  await setStartAtZero(company, true);
  const purchaseOrderId = await purchaseOrderWithTwoLines(company);
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );

  const lines = await receiptLines(company, receipt.id);
  expect(
    lines.map((l) => [
      Number(l.receivedQuantity),
      Number(l.outstandingQuantity)
    ])
  ).toEqual([
    [0, 10],
    [0, 10]
  ]);

  await db
    .updateTable("receiptLine")
    .set({ receivedQuantity: 4 })
    .where("id", "=", lines[0]!.id)
    .where("companyId", "=", company.companyId)
    .execute();

  // A batch entered on the second line before its quantity went back to 0.
  const leftOnZeroLine = await db
    .insertInto("trackedEntity")
    .values({
      quantity: 10,
      status: "On Hold",
      sourceDocument: "Item",
      sourceDocumentId: company.partId,
      attributes: {
        Receipt: receipt.id,
        "Receipt Line": lines[1]!.id,
        "Batch Number": `${company.prefix}-LOT`
      },
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );

  const ledger = await db
    .selectFrom("itemLedger")
    .select("quantity")
    .where("documentId", "=", receipt.id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(ledger.map((row) => Number(row.quantity))).toEqual([4]);

  const purchaseOrderLines = await db
    .selectFrom("purchaseOrderLine")
    .select(["id", "quantityReceived", "receivedComplete", "receivedDate"])
    .where("purchaseOrderId", "=", purchaseOrderId)
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();
  expect(
    purchaseOrderLines.map((l) => [
      Number(l.quantityReceived),
      l.receivedComplete,
      l.receivedDate !== null
    ])
  ).toEqual([
    [4, false, true],
    [0, false, false]
  ]);

  const entity = await db
    .selectFrom("trackedEntity")
    .select(["status", "quantity"])
    .where("id", "=", leftOnZeroLine.id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect([entity.status, Number(entity.quantity)]).toEqual(["On Hold", 10]);
});

test("with the setting on, transfer and sales return receipts start at 0", async ({
  company
}) => {
  await setStartAtZero(company, true);
  const warehouseTransferId = `${company.prefix}-transfer-blind`;
  const salesReturnOrderId = `${company.prefix}-rma-blind`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("warehouseTransfer")
      .values({
        id: warehouseTransferId,
        transferId: "WT-BLIND",
        fromLocationId: company.otherLocationId,
        toLocationId: company.locationId,
        status: "To Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("warehouseTransferLine")
      .values({
        transferId: warehouseTransferId,
        itemId: company.partId,
        quantity: 5,
        shippedQuantity: 5,
        fromLocationId: company.otherLocationId,
        toLocationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesReturnOrder")
      .values({
        id: salesReturnOrderId,
        salesReturnOrderId: "RMA-BLIND",
        customerId: company.customerId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status: "To Receive",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesReturnOrderLine")
      .values({
        salesReturnOrderId,
        itemId: company.partId,
        quantity: 2,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const transferReceipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromInboundTransfer",
      warehouseTransferId
    })
  );
  const returnReceipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromSalesReturnOrder",
      salesReturnOrderId,
      locationId: company.locationId
    })
  );

  for (const [receiptId, outstanding] of [
    [transferReceipt.id, 5],
    [returnReceipt.id, 2]
  ] as const) {
    const lines = await receiptLines(company, receiptId);
    expect(
      lines.map((l) => [
        Number(l.receivedQuantity),
        Number(l.outstandingQuantity)
      ])
    ).toEqual([[0, outstanding]]);
  }
});

test("with the setting on, a purchase order's fixed-asset line starts unticked", async ({
  company,
  db
}) => {
  await setStartAtZero(company, true);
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

  const assetLines = await db
    .selectFrom("receiptFixedAssetLine")
    .select("received")
    .where("receiptId", "=", receipt.id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(assetLines.map((l) => l.received)).toEqual([false]);
});
