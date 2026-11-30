// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Receiving a Return for Service or Return for Warranty line: no stock, no
// value, one Open Depot service job per line. A Return to Stock line on the
// same receipt keeps its valued receipt. Voiding the receipt cancels a job
// with no work on it, and refuses one with work.

import { textToRichTextDoc } from "@carbon/utils/tiptap";
import { invokeCreate } from "~/modules/shared/shared.service";
import { handlesOf } from "../../../helpers/handles";
import { createReturnsCompany } from "../../../helpers/service-return";
import { expect, test } from "../../../helpers/test";

test("a Return for Service line receives at no value and opens a Billable Depot job; the stock line keeps its value", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.stockItemId, returnType: "Return to Stock" },
    {
      itemId: company.unitItemId,
      returnType: "Return for Service",
      problem: "Leaks at the seal"
    }
  ]);
  const [stockLineId, serviceLineId] = lineIds as [string, string];

  const { receiptId, posted } = await company.receive(rmaId);
  expect(posted.error).toBeNull();

  const ledger = await db
    .selectFrom("itemLedger")
    .select(["itemId", "quantity", "entryType"])
    .where("documentId", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(ledger).toEqual([
    { itemId: company.stockItemId, quantity: 1, entryType: "Positive Adjmt." }
  ]);
  const layers = await db
    .selectFrom("costLedger")
    .select(["itemId", "quantity", "cost"])
    .where("documentId", "=", receiptId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(layers).toEqual([
    { itemId: company.stockItemId, quantity: 1, cost: 25 }
  ]);
  expect(await company.documentJournalLines(receiptId)).toEqual([
    [company.account("inventory"), 25],
    [company.account("misc"), -25]
  ]);

  expect(await company.jobsOf(stockLineId)).toEqual([]);
  const jobs = await company.jobsOf(serviceLineId);
  expect(jobs).toHaveLength(1);
  expect(jobs[0]).toMatchObject({
    status: "Open",
    coverage: "Billable",
    workSite: "Depot",
    locationId: company.locationId,
    customerId: company.customerId,
    itemId: company.unitItemId,
    trackedEntityId: null,
    customerAssetId: null,
    // The RMA line's text, as the rich text the job holds.
    problem: textToRichTextDoc("Leaks at the seal")
  });

  expect(await company.returnLines(rmaId)).toEqual([
    { id: stockLineId, quantityReceived: 1, quantityShipped: 0 },
    { id: serviceLineId, quantityReceived: 1, quantityShipped: 0 }
  ]);
  expect(await company.rmaStatus(rmaId)).toBe("In Progress");
});

test("a Return for Warranty serial opens a Warranty job, its asset goes At Depot, and the serial goes from Consumed to Available", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const serialId = await company.addSerial();
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.serialItemId, returnType: "Return for Warranty" }
  ]);
  const [lineId] = lineIds as [string];

  const { receiptId, posted } = await company.receive(rmaId, {
    [lineId]: serialId
  });
  expect(posted.error).toBeNull();

  const [job] = await company.jobsOf(lineId);
  expect(job).toMatchObject({
    status: "Open",
    coverage: "Warranty",
    workSite: "Depot",
    trackedEntityId: serialId
  });
  const asset = await db
    .selectFrom("customerAsset")
    .select(["id", "status", "customerId", "source"])
    .where("trackedEntityId", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(asset).toMatchObject({
    status: "At Depot",
    customerId: company.customerId,
    source: "Manual"
  });
  expect(job?.customerAssetId).toBe(asset.id);

  const serial = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(serial.status).toBe("Available");
  const activity = await db
    .selectFrom("trackedActivity")
    .innerJoin(
      "trackedActivityOutput",
      "trackedActivityOutput.trackedActivityId",
      "trackedActivity.id"
    )
    .select([
      "trackedActivity.type",
      "trackedActivity.attributes",
      "trackedActivityOutput.trackedEntityId"
    ])
    .where("trackedActivity.sourceDocumentId", "=", receiptId)
    .execute();
  expect(activity).toHaveLength(1);
  expect(activity[0]).toMatchObject({
    type: "Return Receipt",
    trackedEntityId: serialId,
    attributes: { "At Depot": true, "Service Job": job?.id }
  });

  const ledger = await db
    .selectFrom("itemLedger")
    .select("id")
    .where("documentId", "=", receiptId)
    .execute();
  expect(ledger).toEqual([]);
  expect(await company.documentJournalLines(receiptId)).toEqual([]);
});

test("voiding the receipt before any work cancels the job, sets the serial back to Consumed and returns the RMA to To Receive", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const serialId = await company.addSerial();
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.serialItemId, returnType: "Return for Service" }
  ]);
  const [lineId] = lineIds as [string];
  const { receiptId, posted } = await company.receive(rmaId, {
    [lineId]: serialId
  });
  expect(posted.error).toBeNull();

  const voided = await company.postReceipt("void", receiptId);
  expect(voided.error).toBeNull();

  const jobs = await company.jobsOf(lineId);
  expect(jobs.map((job) => job.status)).toEqual(["Cancelled"]);
  const asset = await db
    .selectFrom("customerAsset")
    .select("status")
    .where("trackedEntityId", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(asset.status).toBe("In Service");
  const serial = await db
    .selectFrom("trackedEntity")
    .select("status")
    .where("id", "=", serialId)
    .executeTakeFirstOrThrow();
  expect(serial.status).toBe("Consumed");
  expect(await company.returnLines(rmaId)).toEqual([
    { id: lineId, quantityReceived: 0, quantityShipped: 0 }
  ]);
  expect(await company.rmaStatus(rmaId)).toBe("To Receive");
});

test("voiding the receipt after time was logged on the job is refused", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.unitItemId, returnType: "Return for Service" }
  ]);
  const [lineId] = lineIds as [string];
  const { receiptId, posted } = await company.receive(rmaId);
  expect(posted.error).toBeNull();
  const [job] = await company.jobsOf(lineId);
  await company.addTime(job!.id, { hours: 1 });

  const voided = await company.postReceipt("void", receiptId);
  expect(voided.error?.message).toBe(
    `Service job ${job!.serviceJobId} has work on it. Cancel the job first.`
  );

  const [after] = await company.jobsOf(lineId);
  expect(after?.status).toBe("Open");
  const receipt = await db
    .selectFrom("receipt")
    .select("status")
    .where("id", "=", receiptId)
    .executeTakeFirstOrThrow();
  expect(receipt.status).toBe("Posted");
  expect(await company.rmaStatus(rmaId)).toBe("In Progress");
});

test("voiding a receipt leaves the job of a line it carried at 0 alone: another receipt opened it", async ({
  db
}) => {
  const company = await createReturnsCompany(db);
  const { rmaId, lineIds } = await company.addRma([
    { itemId: company.unitItemId, returnType: "Return for Service" },
    { itemId: company.unitItemId, returnType: "Return for Service" }
  ]);
  const [lineA, lineB] = lineIds as [string, string];
  const handles = handlesOf(company.ctx);
  const createReceipt = async () => {
    const created = await invokeCreate(handles, {
      type: "receiptFromSalesReturnOrder",
      salesReturnOrderId: rmaId,
      locationId: company.locationId
    });
    if (created.error) throw created.error;
    return created.data.id;
  };

  // R1 receives A, and carries B at 0.
  const first = await createReceipt();
  await db
    .updateTable("receiptLine")
    .set({ receivedQuantity: 0 })
    .where("receiptId", "=", first)
    .where("lineId", "=", lineB)
    .execute();
  expect((await company.postReceipt("post", first)).error).toBeNull();
  expect(await company.jobsOf(lineB)).toEqual([]);

  // R2 receives B.
  const second = await createReceipt();
  await db
    .updateTable("receiptLine")
    .set({ receivedQuantity: 0 })
    .where("receiptId", "=", second)
    .where("lineId", "=", lineA)
    .execute();
  expect((await company.postReceipt("post", second)).error).toBeNull();
  expect((await company.jobsOf(lineB)).map((job) => job.status)).toEqual([
    "Open"
  ]);

  // Voiding R1 cancels A's job only.
  expect((await company.postReceipt("void", first)).error).toBeNull();
  expect((await company.jobsOf(lineA)).map((job) => job.status)).toEqual([
    "Cancelled"
  ]);
  expect((await company.jobsOf(lineB)).map((job) => job.status)).toEqual([
    "Open"
  ]);
});
