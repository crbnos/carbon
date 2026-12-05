// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER, unwrap } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  postReceipt,
  updateReceiptLines,
  voidReceipt
} from "~/modules/inventory/inventory.server";
import { invokeCreate } from "~/modules/shared/shared.service";

/** A released purchase order for `quantity` of the part, nothing received. */
async function purchaseOrder(company: Company, quantity: number) {
  const purchaseOrderId = `${company.prefix}-po`;
  await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-VOID",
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
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: quantity,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return purchaseOrderId;
}

/** A draft receipt of what the order still has to receive, and its line. */
async function draftReceipt(company: Company, purchaseOrderId: string) {
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId
    })
  );
  const line = await company.db
    .selectFrom("receiptLine")
    .select("id")
    .where("receiptId", "=", receipt.id)
    .executeTakeFirstOrThrow();
  return { receiptId: receipt.id, lineId: line.id };
}

async function received(company: Company, purchaseOrderId: string) {
  const [order, line, stock] = await Promise.all([
    company.db
      .selectFrom("purchaseOrder")
      .select("status")
      .where("id", "=", purchaseOrderId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("purchaseOrderLine")
      .select(["quantityReceived", "quantityToReceive", "receivedComplete"])
      .where("purchaseOrderId", "=", purchaseOrderId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("itemLedger")
      .select((eb) => eb.fn.sum("quantity").as("onHand"))
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ]);
  return {
    status: order.status,
    received: Number(line.quantityReceived),
    toReceive: Number(line.quantityToReceive),
    complete: line.receivedComplete,
    onHand: Number(stock.onHand)
  };
}

test("voiding each of an order's two receipts takes back only what that one received", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const orderId = await purchaseOrder(company, 3);

  const first = await draftReceipt(company, orderId);
  unwrap(
    await updateReceiptLines(ctx, {
      ids: [first.lineId],
      field: "receivedQuantity",
      value: "2"
    })
  );
  unwrap(await postReceipt(ctx, { receiptId: first.receiptId }));
  const partlyReceived = {
    status: "To Receive and Invoice",
    received: 2,
    toReceive: 1,
    complete: false,
    onHand: 2
  };
  expect(await received(company, orderId)).toEqual(partlyReceived);

  const second = await draftReceipt(company, orderId);
  unwrap(await postReceipt(ctx, { receiptId: second.receiptId }));
  expect(await received(company, orderId)).toEqual({
    status: "To Invoice",
    received: 3,
    toReceive: 0,
    complete: true,
    onHand: 3
  });

  unwrap(await voidReceipt(ctx, { receiptId: second.receiptId }));
  expect(await received(company, orderId)).toEqual(partlyReceived);

  unwrap(await voidReceipt(ctx, { receiptId: first.receiptId }));
  expect(await received(company, orderId)).toEqual({
    status: "To Receive and Invoice",
    received: 0,
    toReceive: 3,
    complete: false,
    onHand: 0
  });
});

test("a voided receipt is not voided again", async ({ as, company }) => {
  const ctx = as.system();
  const orderId = await purchaseOrder(company, 3);
  const { receiptId } = await draftReceipt(company, orderId);
  unwrap(await postReceipt(ctx, { receiptId }));
  unwrap(await voidReceipt(ctx, { receiptId }));

  const again = await voidReceipt(ctx, { receiptId });

  expect(expectRefusal(again).category).toBe("rule");
  expect(await received(company, orderId)).toMatchObject({
    received: 0,
    onHand: 0
  });
});
