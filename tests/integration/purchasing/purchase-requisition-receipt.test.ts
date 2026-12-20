// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A requisition ordered onto a PO line follows that line's receiving: Received
// once the line is, back to Ordered when a void takes the receipt back.

import { type Company, USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import {
  postReceipt,
  updateReceiptLines,
  voidReceipt
} from "~/modules/inventory/inventory.server";
import { shortClosePurchaseOrderLine } from "~/modules/purchasing/purchasing.server";
import { invokeCreate } from "~/modules/shared/shared.service";

/** A released order for 3 of the part, its line holding an Ordered requisition. */
async function orderedRequisition(company: Company) {
  const purchaseOrderId = `${company.prefix}-po`;
  const lineId = `${company.prefix}-pol`;
  const requisitionId = `${company.prefix}-preq`;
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
        purchaseOrderId: "PO-REQ",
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
        id: lineId,
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 3,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseRequisition")
      .values({
        id: requisitionId,
        companyId: company.companyId,
        locationId: company.locationId,
        itemId: company.partId,
        quantity: 3,
        neededBy: "2093-02-01",
        supplierId: company.supplierId,
        status: "Ordered",
        purchaseOrderLineId: lineId,
        createdBy: USER
      })
      .execute();
  });
  return { purchaseOrderId, lineId, requisitionId };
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

const statusOf = async (company: Company, id: string) =>
  (
    await company.db
      .selectFrom("purchaseRequisition")
      .select("status")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).status;

const receivedMoments = (company: Company, requisitionId: string) =>
  receivedEvents({
    moment: "purchasing.requisitionReceived",
    companyId: company.companyId
  }).filter(
    (event) =>
      (event.data.outputs as { purchaseRequisition: { id: string } })
        .purchaseRequisition.id === requisitionId
  );

test("a requisition is Received once its line is, and a void puts it back to Ordered", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const { purchaseOrderId, requisitionId } = await orderedRequisition(company);

  const first = await draftReceipt(company, purchaseOrderId);
  unwrap(
    await updateReceiptLines(ctx, {
      ids: [first.lineId],
      field: "receivedQuantity",
      value: "2"
    })
  );
  unwrap(await postReceipt(ctx, { receiptId: first.receiptId }));
  expect(await statusOf(company, requisitionId)).toBe("Ordered");
  expect(receivedMoments(company, requisitionId)).toEqual([]);

  const second = await draftReceipt(company, purchaseOrderId);
  unwrap(await postReceipt(ctx, { receiptId: second.receiptId }));
  expect(await statusOf(company, requisitionId)).toBe("Received");
  expect(receivedMoments(company, requisitionId)).toEqual([
    expect.objectContaining({
      data: expect.objectContaining({
        outputs: {
          purchaseRequisition: { id: requisitionId },
          purchaseOrder: { id: purchaseOrderId },
          receivedBy: { id: USER }
        }
      })
    })
  ]);

  unwrap(await voidReceipt(ctx, { receiptId: second.receiptId }));
  expect(await statusOf(company, requisitionId)).toBe("Ordered");
});

test("closing a partly received line short makes its requisition Received, and reopening it Ordered", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const { purchaseOrderId, lineId, requisitionId } =
    await orderedRequisition(company);
  const receipt = await draftReceipt(company, purchaseOrderId);
  unwrap(
    await updateReceiptLines(ctx, {
      ids: [receipt.lineId],
      field: "receivedQuantity",
      value: "1"
    })
  );
  unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));

  unwrap(
    await shortClosePurchaseOrderLine(ctx, {
      lineId,
      purchaseOrderId,
      intent: "close"
    })
  );
  expect(await statusOf(company, requisitionId)).toBe("Received");
  expect(receivedMoments(company, requisitionId)).toHaveLength(1);

  unwrap(
    await shortClosePurchaseOrderLine(ctx, {
      lineId,
      purchaseOrderId,
      intent: "reopen"
    })
  );
  expect(await statusOf(company, requisitionId)).toBe("Ordered");
});
