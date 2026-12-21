// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { invokeCreate } from "~/modules/shared/shared.service";

/** A purchase order delivered to the fixture's location, with one batch line
 *  and one serial line that each name `lineLocationId`. */
async function purchaseOrderWithTrackedLines(
  company: Company,
  lineLocationId: string | null
) {
  const purchaseOrderId = `${company.prefix}-po-tracked`;
  const batchItemId = `${company.prefix}-batch`;
  const serialItemId = `${company.prefix}-serial`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        [
          { id: batchItemId, tracking: "Batch" as const },
          { id: serialItemId, tracking: "Serial" as const }
        ].map(({ id, tracking }) => ({
          id,
          readableId: id.toUpperCase(),
          name: `${tracking} part`,
          type: "Part" as const,
          itemTrackingType: tracking,
          replenishmentSystem: "Buy" as const,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-TRACKED",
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
        [batchItemId, serialItemId].map((itemId) => ({
          id: `${itemId}-pol`,
          purchaseOrderId,
          purchaseOrderLineType: "Part" as const,
          itemId,
          purchaseQuantity: 5,
          supplierUnitPrice: 10,
          exchangeRate: 1,
          conversionFactor: 1,
          inventoryUnitOfMeasureCode: "EA",
          locationId: lineLocationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return { purchaseOrderId, batchItemId, serialItemId };
}

async function trackingFlags(company: Company, receiptId: string) {
  const lines = await company.db
    .selectFrom("receiptLine")
    .select(["itemId", "requiresBatchTracking", "requiresSerialTracking"])
    .where("receiptId", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .execute();
  return Object.fromEntries(
    lines.map((line) => [
      line.itemId,
      { batch: line.requiresBatchTracking, serial: line.requiresSerialTracking }
    ])
  );
}

// A receipt line's flags are what make posting write the line's stock: a batch
// or serial line with neither flag posts no item ledger row.
for (const [where, lineLocation] of [
  ["the receipt's location", (company: Company) => company.locationId],
  ["another location", (company: Company) => company.otherLocationId],
  ["no location", () => null]
] as const) {
  test(`a receipt line for a purchase order line at ${where} keeps its batch or serial tracking`, async ({
    company
  }) => {
    const { purchaseOrderId, batchItemId, serialItemId } =
      await purchaseOrderWithTrackedLines(company, lineLocation(company));
    const receipt = unwrap(
      await invokeCreate(handlesOf(company.ctx), {
        type: "receiptFromPurchaseOrder",
        purchaseOrderId,
        locationId: company.locationId
      })
    );

    expect(await trackingFlags(company, receipt.id)).toEqual({
      [batchItemId]: { batch: true, serial: false },
      [serialItemId]: { batch: false, serial: true }
    });
  });
}
