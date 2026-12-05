// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { errorIn } from "@carbon/testing/result";
import { type Company, seed, USER, unwrap } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { updateReceiptLines } from "~/modules/inventory/inventory.server";
import { invokeCreate } from "~/modules/shared/shared.service";

/** A purchase order with one batch line and one serial line. */
async function purchaseOrder(company: Company) {
  const purchaseOrderId = `${company.prefix}-po-batches`;
  const batchItemId = `${company.prefix}-batch`;
  const serialItemId = `${company.prefix}-serial`;
  await seed(company, async (trx) => {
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
        purchaseOrderId: "PO-BATCHES",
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
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return { purchaseOrderId, batchItemId };
}

async function receive(
  company: Company,
  purchaseOrderId: string,
  receiptId?: string
) {
  return unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: company.locationId,
      receiptId
    })
  ).id;
}

async function batchesOf(company: Company, receiptId: string) {
  return company.db
    .selectFrom("trackedEntity")
    .select(["itemId", "readableId", "status", "quantity"])
    .where(sql<boolean>`attributes ->> 'Receipt' = ${receiptId}`)
    .where("companyId", "=", company.companyId)
    .execute();
}

test("a purchase order receipt numbers its batch from the purchase order and the day, -2 for a second delivery", async ({
  company
}) => {
  const { purchaseOrderId, batchItemId } = await purchaseOrder(company);

  const first = await receive(company, purchaseOrderId);
  const [batch, ...rest] = await batchesOf(company, first);
  expect(rest).toEqual([]);
  expect(batch).toMatchObject({ itemId: batchItemId, status: "On Hold" });
  expect(Number(batch!.quantity)).toBe(5);
  expect(batch!.readableId).toMatch(/^PO-BATCHES-\d{8}$/);

  const second = await receive(company, purchaseOrderId);
  expect((await batchesOf(company, second)).map((b) => b.readableId)).toEqual([
    `${batch!.readableId}-2`
  ]);

  // Rebuilding a draft replaces its batch rather than stacking a -3.
  await receive(company, purchaseOrderId, second);
  expect((await batchesOf(company, second)).map((b) => b.readableId)).toEqual([
    `${batch!.readableId}-2`
  ]);
});

test("with the setting off, a purchase order receipt leaves batch numbers to the receiver", async ({
  company,
  db
}) => {
  await db
    .updateTable("companySettings")
    .set({ receiptBatchNumbersFromPurchaseOrder: false })
    .where("id", "=", company.companyId)
    .execute();
  const { purchaseOrderId } = await purchaseOrder(company);

  expect(
    await batchesOf(company, await receive(company, purchaseOrderId))
  ).toEqual([]);
});

test("a generated batch follows its line's received quantity while the receipt is a draft", async ({
  company,
  db
}) => {
  await db
    .updateTable("companySettings")
    .set({ receiptQuantitiesStartAtZero: true })
    .where("id", "=", company.companyId)
    .execute();
  const { purchaseOrderId, batchItemId } = await purchaseOrder(company);
  const receiptId = await receive(company, purchaseOrderId);

  const [atZero] = await batchesOf(company, receiptId);
  expect(atZero).toMatchObject({ status: "Consumed" });
  expect(Number(atZero!.quantity)).toBe(0);

  const line = await db
    .selectFrom("receiptLine")
    .select("id")
    .where("receiptId", "=", receiptId)
    .where("itemId", "=", batchItemId)
    .executeTakeFirstOrThrow();
  const client = getTestServiceRoleClient();
  const ctx = createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client,
    system: () => client,
    pg: () => db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });
  const updated = await updateReceiptLines(ctx, {
    ids: [line.id],
    field: "receivedQuantity",
    value: "3"
  });
  expect(errorIn(updated)).toBeFalsy();

  const [received] = await batchesOf(company, receiptId);
  expect(received).toMatchObject({ status: "On Hold" });
  expect(Number(received!.quantity)).toBe(3);
});
