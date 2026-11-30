// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Shipping a serviced unit back on its RMA posts no value, counts the unit
// shipped and puts its asset back In Service. A sales order line that
// replaces a Return for Warranty line ships to Warranty Expense.

import { scrapServiceReturnLine } from "~/modules/sales/sales.service";
import { seed } from "../../../helpers/company";
import { PROJECT_TEST_USER } from "../../../helpers/project";
import {
  type ReturnsCompany,
  createReturnsCompany
} from "../../../helpers/service-return";
import { expect, test } from "../../../helpers/test";

async function completeJob(f: ReturnsCompany, lineId: string) {
  await f.db
    .updateTable("serviceJob")
    .set({ status: "Completed", repairable: true })
    .where("salesReturnOrderLineId", "=", lineId)
    .where("companyId", "=", f.companyId)
    .execute();
}

test("shipping a repaired unit back writes no journal, counts it shipped, consumes its serial, puts its asset In Service and completes the RMA; a void undoes it", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const serialId = await company.addSerial();
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.serialItemId, returnType: "Return for Service" }
  ]);
  const [lineId] = lineIds as [string];
  const received = await company.receive(rmaId, { [lineId]: serialId });
  expect(received.posted.error).toBeNull();
  const serialAtDepot = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(serialAtDepot.status).toBe("Available");

  // The job is still open: there is nothing to ship back yet.
  await expect(company.shipBack(rmaId)).rejects.toThrow(
    "have a completed service job"
  );

  await completeJob(company, lineId);
  const { shipmentId, posted } = await company.shipBack(rmaId, {
    [lineId]: serialId
  });
  expect(posted.error).toBeNull();

  expect(await company.documentJournalLines(shipmentId)).toEqual([]);
  const ledger = await db
    .selectFrom("itemLedger")
    .select("id")
    .where("documentId", "=", shipmentId)
    .execute();
  expect(ledger).toEqual([]);
  expect(await company.returnLines(rmaId)).toEqual([
    { id: lineId, quantityReceived: 1, quantityShipped: 1 }
  ]);
  const asset = await db
    .selectFrom("customerAsset")
    .select(["status", "shipmentId"])
    .where("trackedEntityId", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(asset).toEqual({ status: "In Service", shipmentId });
  const serial = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(serial.status).toBe("Consumed");
  expect(await company.rmaStatus(rmaId)).toBe("Completed");

  const voided = await company.postShipment("void", shipmentId);
  expect(voided.error).toBeNull();
  expect(await company.returnLines(rmaId)).toEqual([
    { id: lineId, quantityReceived: 1, quantityShipped: 0 }
  ]);
  const assetAfter = await db
    .selectFrom("customerAsset")
    .select("status")
    .where("trackedEntityId", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(assetAfter.status).toBe("At Depot");
  const serialAfter = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(serialAfter.status).toBe("Available");
  expect(await company.rmaStatus(rmaId)).toBe("In Progress");
});

test("a replacement sales order line that names a Warranty RMA line posts Dr Warranty Expense / Cr Inventory", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.unitItemId, returnType: "Return for Warranty" }
  ]);
  const [warrantyLineId] = lineIds as [string];
  const received = await company.receive(rmaId);
  expect(received.posted.error).toBeNull();

  const id = (name: string) => `${company.prefix}-${name}`;
  await seed({ db }, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: id("so"),
        salesOrderId: id("SO"),
        customerId: company.customerId,
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: id("so"), companyId: company.companyId })
      .onConflict((oc) => oc.column("id").doNothing())
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        id: id("sol"),
        salesOrderId: id("so"),
        salesOrderLineType: "Part",
        itemId: company.stockItemId,
        saleQuantity: 1,
        unitPrice: 0,
        locationId: company.locationId,
        salesReturnOrderLineId: warrantyLineId,
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("shipment")
      .values({
        id: id("shipment"),
        shipmentId: id("SHP"),
        sourceDocument: "Sales Order",
        sourceDocumentId: id("so"),
        locationId: company.locationId,
        customerId: company.customerId,
        status: "Pending",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("shipmentLine")
      .values({
        id: id("shl"),
        shipmentId: id("shipment"),
        lineId: id("sol"),
        itemId: company.stockItemId,
        orderQuantity: 1,
        outstandingQuantity: 1,
        shippedQuantity: 1,
        locationId: company.locationId,
        unitOfMeasure: "EA",
        unitPrice: 0,
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
  });

  const posted = await company.postShipment("post", id("shipment"));
  expect(posted.error).toBeNull();
  expect(await company.documentJournalLines(id("shipment"))).toEqual([
    [company.account("warranty"), 25],
    [company.account("inventory"), -25]
  ]);
  const debit = await db
    .selectFrom("journalLine")
    .select("description")
    .where("documentId", "=", id("shipment"))
    .where("accountId", "=", company.account("warranty"))
    .executeTakeFirstOrThrow();
  expect(debit.description).toBe("Warranty Expense");

  // The void reverses the same accounts.
  const voided = await company.postShipment("void", id("shipment"));
  expect(voided.error).toBeNull();
  const lines = await company.documentJournalLines(id("shipment"));
  expect(lines).toHaveLength(4);
  const byAccount = new Map<string, number>();
  for (const [account, amount] of lines as [string, number][]) {
    byAccount.set(account, (byAccount.get(account) ?? 0) + amount);
  }
  expect(Object.fromEntries(byAccount)).toEqual({
    [company.account("warranty")]: 0,
    [company.account("inventory")]: 0
  });
});

test("a unit whose job was cancelled ships back unrepaired, or is scrapped", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const serialId = await company.addSerial();
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.serialItemId, returnType: "Return for Service" },
    { itemId: company.unitItemId, returnType: "Return for Warranty" }
  ]);
  const [shipLineId, scrapLineId] = lineIds as [string, string];
  const received = await company.receive(rmaId, { [shipLineId]: serialId });
  expect(received.posted.error).toBeNull();
  await db
    .updateTable("serviceJob")
    .set({ status: "Cancelled" })
    .where("salesReturnOrderLineId", "in", lineIds)
    .where("companyId", "=", company.companyId)
    .execute();

  await scrapServiceReturnLine(db, {
    salesReturnOrderId: rmaId,
    lineId: scrapLineId,
    companyId: company.companyId,
    userId: PROJECT_TEST_USER
  });
  const scrapped = await db
    .selectFrom("salesReturnOrderLine")
    .select("disposition")
    .where("id", "=", scrapLineId)
    .executeTakeFirstOrThrow();
  expect(scrapped.disposition).toBe("Scrap");

  const { posted } = await company.shipBack(rmaId, { [shipLineId]: serialId });
  expect(posted.error).toBeNull();
  expect(await company.returnLines(rmaId)).toEqual([
    { id: shipLineId, quantityReceived: 1, quantityShipped: 1 },
    { id: scrapLineId, quantityReceived: 1, quantityShipped: 0 }
  ]);
  const asset = await db
    .selectFrom("customerAsset")
    .select("status")
    .where("trackedEntityId", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(asset.status).toBe("In Service");
  expect(await company.rmaStatus(rmaId)).toBe("Completed");
});
