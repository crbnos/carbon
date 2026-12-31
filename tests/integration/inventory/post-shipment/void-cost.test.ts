// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import {
  type Company,
  USER,
  journalLinesOf,
  newJournals,
  seedBatch,
  stampCutover,
  unwrap
} from "@tests/helpers/company";
import {
  draftReceiptFromPurchaseOrder,
  draftSalesOrderShipment,
  receiveFromPurchaseOrder
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postReceipt,
  postShipment,
  previewSerialUnitCosts,
  recostSerialUnit
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function sale(
  f: Company,
  key: string,
  quantity: number,
  serials: string[] = []
) {
  const shipmentId = await draftSalesOrderShipment(f, key);
  const line = await f.db
    .updateTable("shipmentLine")
    .set({ shippedQuantity: quantity, orderQuantity: quantity })
    .where("shipmentId", "=", shipmentId)
    .where("companyId", "=", f.companyId)
    .returning(["id", "lineId"])
    .executeTakeFirstOrThrow();
  await f.db
    .updateTable("salesOrderLine")
    .set({ saleQuantity: quantity })
    .where("companyId", "=", f.companyId)
    .where("id", "=", line.lineId!)
    .execute();
  if (serials.length)
    await f.db
      .updateTable("trackedEntity")
      .set({
        attributes: JSON.stringify({
          Shipment: shipmentId,
          "Shipment Line": line.id
        })
      })
      .where("companyId", "=", f.companyId)
      .where("id", "in", serials)
      .execute();
  return shipmentId;
}

async function move(
  f: Company,
  shipmentId: string,
  type: "post" | "void",
  amount: number
) {
  const journals = await newJournals(f, async () => {
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-shipment",
        { type, shipmentId },
        postShipment
      )
    );
  });
  const lines = await journalLinesOf(f, journals);
  expect
    .soft(lines.map(({ accountId, amount }) => ({ accountId, amount })))
    .toEqual([
      { accountId: f.account("cogs"), amount },
      { accountId: f.account("inventory"), amount: -amount }
    ]);
}

test.for(["FIFO", "LIFO"] as const)(
  "voiding a %s shipment keeps each recosted serial's own value",
  async (method, { company: f }) => {
    const { partId: itemId, companyId, db, locationId } = f;
    const [a, b] = [`${f.prefix}-serial-a`, `${f.prefix}-serial-b`] as const;
    await stampCutover(f);
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("item")
        .set({ itemTrackingType: "Serial" })
        .where("companyId", "=", companyId)
        .where("id", "=", itemId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: method, unitCost: 100 })
        .where("companyId", "=", companyId)
        .where("itemId", "=", itemId)
        .execute();
      await trx
        .insertInto("trackedEntity")
        .values(
          [a, b].map((id) => ({
            id,
            readableId: id,
            companyId,
            itemId,
            status: "Available" as const,
            quantity: 1,
            createdBy: USER,
            sourceDocument: "Item" as const,
            sourceDocumentId: itemId
          }))
        )
        .execute();
    });
    await db
      .insertInto("itemLedger")
      .values(
        [a, b].map((trackedEntityId) => ({
          companyId,
          itemId,
          trackedEntityId,
          createdBy: USER,
          quantity: 1,
          locationId,
          postingDate: f.today,
          entryType: "Positive Adjmt." as const
        }))
      )
      .execute();
    await db
      .insertInto("costLedger")
      .values({
        companyId,
        itemId,
        quantity: 2,
        cost: 200,
        remainingQuantity: 2,
        postingDate: f.today,
        itemLedgerType: "Positive Adjmt.",
        costLedgerType: "Direct Cost",
        adjustment: false
      })
      .execute();
    const costs = async () =>
      unwrap(
        await invokePosting(
          handlesOf(f.ctx),
          "preview-serial-unit-costs",
          { itemId, locationId },
          previewSerialUnitCosts
        )
      ).costs;
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "recost-serial-unit",
        {
          trackedEntityId: a,
          unitCost: 500,
          offsetAccountId: f.account("retained-earnings"),
          postingDate: f.today
        },
        recostSerialUnit
      )
    );
    expect(await costs()).toEqual({ [a]: 500, [b]: 100 });
    const both = await sale(f, "both", 2, [a, b]);
    await move(f, both, "post", 600);
    await move(f, both, "void", -600);
    expect.soft(await costs()).toEqual({ [a]: 500, [b]: 100 });
    const restored = await db
      .selectFrom("costLedger")
      .select(["trackedEntityId", "quantity", "cost", "remainingQuantity"])
      .where("companyId", "=", companyId)
      .where("documentType", "=", "Sales Shipment")
      .where("documentId", "=", both)
      .orderBy("cost")
      .execute();
    expect(restored).toEqual([
      { trackedEntityId: a, quantity: -1, cost: -500, remainingQuantity: 0 },
      { trackedEntityId: null, quantity: -1, cost: -100, remainingQuantity: 0 },
      { trackedEntityId: null, quantity: 1, cost: 100, remainingQuantity: 1 },
      { trackedEntityId: a, quantity: 1, cost: 500, remainingQuantity: 1 }
    ]);
    await move(f, await sale(f, "ordinary", 1, [b]), "post", 100);
    expect.soft(await costs()).toEqual({ [a]: 500 });
    await move(f, await sale(f, "recosted", 1, [a]), "post", 500);
    expect(
      await db
        .selectFrom("costLedger")
        .select("id")
        .where("companyId", "=", companyId)
        .where("itemId", "=", itemId)
        .where("remainingQuantity", ">", 0)
        .execute()
    ).toEqual([]);
  }
);

test.for(["FIFO", "LIFO"] as const)(
  "voiding a %s sale that took stock below zero leaves no layer without stock",
  async (method, { company: f }) => {
    const { db, companyId, partId: itemId } = f;
    await stampCutover(f);
    await db
      .updateTable("itemCost")
      .set({ costingMethod: method })
      .where("companyId", "=", companyId)
      .where("itemId", "=", itemId)
      .execute();
    // 10 in stock at 10. The sale takes 15, the last five at the unit cost.
    await receiveFromPurchaseOrder(f, "first", 10);
    const oversold = await sale(f, "oversold", 15);
    await move(f, oversold, "post", 150);
    await receiveFromPurchaseOrder(f, "second", 20);
    await move(f, oversold, "void", -150);
    // 20 are on hand: the 10 received since, and 10 of the 15 returned.
    const open = async () =>
      (
        await db
          .selectFrom("costLedger")
          .select(["cost", "quantity", "remainingQuantity"])
          .where("companyId", "=", companyId)
          .where("itemId", "=", itemId)
          .where("remainingQuantity", ">", 0)
          .orderBy("entryNumber")
          .execute()
      ).map((layer) => ({
        units: layer.remainingQuantity,
        each: round(layer.cost / layer.quantity)
      }));
    expect.soft(await open()).toEqual([
      { units: 10, each: 20 },
      { units: 10, each: 10 }
    ]);
    await move(f, await sale(f, "rest", 20), "post", 300);
    expect(await open()).toEqual([]);
  }
);

test.for([1, 10])(
  "Average retains the value of %i small voids against a large receipt",
  async (count, { company: f }) => {
    const { db, companyId, partId: itemId } = f;
    await stampCutover(f);
    await db
      .updateTable("itemCost")
      .set({ costingMethod: "Average" })
      .where("companyId", "=", companyId)
      .where("itemId", "=", itemId)
      .execute();
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      await receiveFromPurchaseOrder(f, String(i), 0.1);
      const id = await sale(f, String(i), 10);
      await move(f, id, "post", 1);
      ids.push(id);
    }
    const receiptId = await draftReceiptFromPurchaseOrder(f, "large", 0.11);
    await db
      .updateTable("receiptLine")
      .set({ receivedQuantity: 200000 })
      .where("companyId", "=", companyId)
      .where("receiptId", "=", receiptId)
      .execute();
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-receipt",
        { type: "post", receiptId },
        postReceipt
      )
    );
    for (const [i, id] of ids.entries()) {
      await move(f, id, "void", -1);
      const { unitCost } = await db
        .selectFrom("itemCost")
        .select("unitCost")
        .where("companyId", "=", companyId)
        .where("itemId", "=", itemId)
        .executeTakeFirstOrThrow();
      expect
        .soft(round(unitCost! * (200000 + 10 * (i + 1))))
        .toBe(22000 + i + 1);
    }
    await move(
      f,
      await sale(f, "last", 200000 + 10 * count),
      "post",
      22000 + count
    );
    const totals = await db
      .selectFrom("costLedger")
      .where("companyId", "=", companyId)
      .where("itemId", "=", itemId)
      .select([
        sql<number>`sum(cost)`.as("cost"),
        sql<number>`sum(quantity)`.as("quantity")
      ])
      .executeTakeFirstOrThrow();
    expect(totals).toEqual({ cost: 0, quantity: 0 });
  }
);
