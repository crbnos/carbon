// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { cascadePurchaseOrderDateToLines } from "~/modules/purchasing/purchasing.service";

type LineSeed = {
  key: string;
  requiredDate?: string | null;
  receivedDate?: string | null;
  quantityReceived?: number;
  receivedComplete?: boolean;
};

async function purchaseOrder(
  company: Company,
  delivery: { receiptRequestedDate?: string; deliveryDate?: string },
  lines: LineSeed[]
): Promise<string> {
  const purchaseOrderId = `${company.prefix}-po-dates`;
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
        purchaseOrderId: "PO-DATES",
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
        companyId: company.companyId,
        ...delivery
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values(
        lines.map((line) => ({
          id: `${company.prefix}-pol-${line.key}`,
          purchaseOrderId,
          purchaseOrderLineType: "Part" as const,
          itemId: company.partId,
          purchaseQuantity: 10,
          quantityReceived: line.quantityReceived ?? 0,
          receivedComplete: line.receivedComplete ?? false,
          requiredDate: line.requiredDate ?? null,
          receivedDate: line.receivedDate ?? null,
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

async function lineDates(company: Company, purchaseOrderId: string) {
  const rows = await company.db
    .selectFrom("purchaseOrderLine")
    .select(["id", "requiredDate", "receivedDate"])
    .where("purchaseOrderId", "=", purchaseOrderId)
    .where("companyId", "=", company.companyId)
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.id.slice(`${company.prefix}-pol-`.length), row])
  );
}

test("a new requested date moves the lines on the old date or none, and leaves the rest", async ({
  company,
  db
}) => {
  const purchaseOrderId = await purchaseOrder(
    company,
    { receiptRequestedDate: "2026-11-01" },
    [
      { key: "empty" },
      { key: "following", requiredDate: "2026-11-01" },
      { key: "own", requiredDate: "2026-11-15" },
      {
        key: "received",
        requiredDate: "2026-11-01",
        quantityReceived: 10,
        receivedComplete: true
      }
    ]
  );

  await cascadePurchaseOrderDateToLines(db, {
    companyId: company.companyId,
    userId: USER,
    purchaseOrderIds: [purchaseOrderId],
    field: "receiptRequestedDate",
    value: "2026-11-20"
  });

  const lines = await lineDates(company, purchaseOrderId);
  expect(lines.empty?.requiredDate).toBe("2026-11-20");
  expect(lines.following?.requiredDate).toBe("2026-11-20");
  expect(lines.own?.requiredDate).toBe("2026-11-15");
  expect(lines.received?.requiredDate).toBe("2026-11-01");
});

test("an order date that does not change leaves a line with no date empty", async ({
  company,
  db
}) => {
  const purchaseOrderId = await purchaseOrder(
    company,
    { receiptRequestedDate: "2026-11-01" },
    [{ key: "empty" }]
  );

  await cascadePurchaseOrderDateToLines(db, {
    companyId: company.companyId,
    userId: USER,
    purchaseOrderIds: [purchaseOrderId],
    field: "receiptRequestedDate",
    value: "2026-11-01"
  });

  const lines = await lineDates(company, purchaseOrderId);
  expect(lines.empty?.requiredDate).toBeNull();
});

test("the delivery date goes only to lines that have received something", async ({
  company,
  db
}) => {
  const purchaseOrderId = await purchaseOrder(company, {}, [
    { key: "partly", quantityReceived: 4 },
    { key: "nothing" }
  ]);

  await cascadePurchaseOrderDateToLines(db, {
    companyId: company.companyId,
    userId: USER,
    purchaseOrderIds: [purchaseOrderId],
    field: "deliveryDate",
    value: "2026-11-05"
  });

  const lines = await lineDates(company, purchaseOrderId);
  expect(lines.partly?.receivedDate).toBe("2026-11-05");
  expect(lines.nothing?.receivedDate).toBeNull();
});
