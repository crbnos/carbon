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
import {
  closePurchaseOrderAndApprovals,
  reopenPurchaseOrder,
  shortClosePurchaseOrderLine,
  updatePurchaseOrderLine
} from "~/modules/purchasing/purchasing.server";
import { invokeCreate } from "~/modules/shared/shared.service";

/** A released order for 3 of the part, its line holding an Ordered requisition (for 3 unless said). */
async function orderedRequisition(company: Company, quantity = 3) {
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
        quantity,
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

const requisitionOf = (company: Company, id: string) =>
  company.db
    .selectFrom("purchaseRequisition")
    .select(["status", "purchaseOrderLineId"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const statusOf = async (company: Company, id: string) =>
  (await requisitionOf(company, id)).status;

/** Posts a receipt of `quantity` (all that is left when not said) against the order. */
async function receive(
  ctx: Parameters<typeof postReceipt>[0],
  company: Company,
  purchaseOrderId: string,
  quantity?: number
) {
  const receipt = await draftReceipt(company, purchaseOrderId);
  if (quantity !== undefined) {
    unwrap(
      await updateReceiptLines(ctx, {
        ids: [receipt.lineId],
        field: "receivedQuantity",
        value: String(quantity)
      })
    );
  }
  unwrap(await postReceipt(ctx, { receiptId: receipt.receiptId }));
  return receipt;
}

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

test("a requisition smaller than its line is Received once its own quantity is in", async ({
  as,
  company
}) => {
  const { purchaseOrderId, requisitionId } = await orderedRequisition(
    company,
    2
  );

  await receive(as.system(), company, purchaseOrderId, 2);

  expect(await statusOf(company, requisitionId)).toBe("Received");
  expect(receivedMoments(company, requisitionId)).toHaveLength(1);
});

test("lowering a line to what came in makes its requisition Received, and raising it again Ordered", async ({
  as,
  company,
  connect
}) => {
  const { purchaseOrderId, lineId, requisitionId } =
    await orderedRequisition(company);
  await receive(as.system(), company, purchaseOrderId, 2);
  expect(await statusOf(company, requisitionId)).toBe("Ordered");

  // An edit of a purchase order holds one connection for its lock.
  const ctx = as.system({ pg: await connect({ maxConnections: 2 }) });
  const edit = (purchaseQuantity: number) =>
    updatePurchaseOrderLine(ctx, {
      id: lineId,
      purchaseOrderId,
      purchaseOrderLineType: "Part",
      itemId: company.partId,
      purchaseQuantity
    });

  unwrap(await edit(2));
  expect(await statusOf(company, requisitionId)).toBe("Received");
  expect(receivedMoments(company, requisitionId)).toHaveLength(1);

  unwrap(await edit(3));
  expect(await statusOf(company, requisitionId)).toBe("Ordered");
});

test("closing the order makes a partly received requisition Received, and reopening it Ordered", async ({
  as,
  company
}) => {
  const ctx = as.system();
  const { purchaseOrderId, requisitionId } = await orderedRequisition(company);
  await receive(ctx, company, purchaseOrderId, 1);

  unwrap(await closePurchaseOrderAndApprovals(ctx, { purchaseOrderId }));
  expect(await statusOf(company, requisitionId)).toBe("Received");
  expect(receivedMoments(company, requisitionId)).toHaveLength(1);

  unwrap(await reopenPurchaseOrder(ctx, { purchaseOrderId, status: "Draft" }));
  expect(await statusOf(company, requisitionId)).toBe("Ordered");
});

test("closing an order with nothing received puts its requisition back in the buyer queue", async ({
  as,
  company
}) => {
  const { purchaseOrderId, requisitionId } = await orderedRequisition(company);

  unwrap(
    await closePurchaseOrderAndApprovals(as.system(), { purchaseOrderId })
  );

  expect(await requisitionOf(company, requisitionId)).toEqual({
    status: "Open",
    purchaseOrderLineId: null
  });
});
