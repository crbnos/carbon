// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expectRefusal, valueIn } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import * as purchasing from "~/modules/purchasing/purchasing.server";
import { shortClosePurchaseOrderLine } from "~/modules/purchasing/purchasing.service";

type Status = "Draft" | "Needs Approval" | "To Receive";

async function purchaseOrder(
  company: Company,
  status: Status,
  line: { quantityReceived?: number; receivedComplete?: boolean } = {}
) {
  const purchaseOrderId = `${company.prefix}-po-short-close`;
  const lineId = `${company.prefix}-pol-short-close`;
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
        purchaseOrderId: "PO-SHORT-CLOSE",
        status,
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
        id: lineId,
        purchaseOrderId,
        purchaseOrderLineType: "Part" as const,
        itemId: company.partId,
        purchaseQuantity: 10,
        quantityReceived: line.quantityReceived ?? 0,
        receivedComplete: line.receivedComplete ?? false,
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
  return { purchaseOrderId, lineId };
}

async function state(
  company: Company,
  purchaseOrderId: string,
  lineId: string
) {
  const order = await company.db
    .selectFrom("purchaseOrder")
    .select("status")
    .where("id", "=", purchaseOrderId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const line = await company.db
    .selectFrom("purchaseOrderLine")
    .select(["receivedComplete", "invoicedComplete"])
    .where("id", "=", lineId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return { status: order.status, ...line };
}

// The bypass TCK-31 reported: with every line short-closed the header
// recomputes to Completed, so an unreleased order was released with no
// approval. Called through the operation, the path MCP and the HTTP API take.
const refusals = [
  { status: "Draft", intent: "close", receivedComplete: false },
  { status: "Needs Approval", intent: "close", receivedComplete: false },
  { status: "Draft", intent: "reopen", receivedComplete: true }
] as const;

for (const { status, intent, receivedComplete } of refusals) {
  test(`${intent === "close" ? "stopping" : "resuming"} receiving on a ${status} order is refused and changes nothing`, async ({
    company
  }) => {
    const { purchaseOrderId, lineId } = await purchaseOrder(company, status, {
      receivedComplete
    });

    const result = await purchasing.shortClosePurchaseOrderLine(
      company.service,
      { lineId, purchaseOrderId, intent }
    );

    expect(valueIn(result)).toBeNull();
    expect(expectRefusal(result)).toMatchObject({
      category: "rule",
      message:
        "Receiving can only be closed or reopened on a released purchase order"
    });
    expect(await state(company, purchaseOrderId, lineId)).toEqual({
      status,
      receivedComplete,
      invoicedComplete: false
    });
  });
}

test("stopping receiving on a released order closes the line and recomputes the header", async ({
  company,
  db
}) => {
  const { purchaseOrderId, lineId } = await purchaseOrder(
    company,
    "To Receive",
    {
      quantityReceived: 4
    }
  );

  const closed = await shortClosePurchaseOrderLine(db, {
    lineId,
    purchaseOrderId,
    companyId: company.companyId,
    userId: USER,
    intent: "close"
  });
  // 4 received and none invoiced: the remainder is written off, the
  // received part is still to bill.
  expect(closed).toEqual({ found: true, refusal: null, status: "To Invoice" });
  expect(await state(company, purchaseOrderId, lineId)).toEqual({
    status: "To Invoice",
    receivedComplete: true,
    invoicedComplete: false
  });

  const again = await shortClosePurchaseOrderLine(db, {
    lineId,
    purchaseOrderId,
    companyId: company.companyId,
    userId: USER,
    intent: "close"
  });
  expect(again.refusal).toBe("Receiving is already closed for this line");

  const reopened = await shortClosePurchaseOrderLine(db, {
    lineId,
    purchaseOrderId,
    companyId: company.companyId,
    userId: USER,
    intent: "reopen"
  });
  expect(reopened).toEqual({
    found: true,
    refusal: null,
    status: "To Receive and Invoice"
  });
});

test("a line of another company is not found", async ({ company, db }) => {
  const { purchaseOrderId, lineId } = await purchaseOrder(
    company,
    "To Receive"
  );
  const result = await shortClosePurchaseOrderLine(db, {
    lineId,
    purchaseOrderId,
    companyId: "not-this-company",
    userId: USER,
    intent: "close"
  });
  expect(result).toEqual({ found: false, refusal: null, status: null });
  expect((await state(company, purchaseOrderId, lineId)).status).toBe(
    "To Receive"
  );
});
