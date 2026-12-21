// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { PROJECT_TEST_USER } from "@tests/helpers/project";
import { createServiceCompany } from "@tests/helpers/service-job";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import {
  deleteSalesInvoiceLineReleasingRentals,
  deleteSalesInvoiceReleasingRentals
} from "~/modules/sales/sales.service";
import { createServiceInvoice } from "~/modules/service/service.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** The service job fixture, plus its own AR and Sales accounts, a sale
 *  price on the charge item and a sales invoice sequence. */
async function createInvoice(db: Db) {
  const f = await createServiceCompany(db);
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("account")
      .values([
        {
          id: f.account("receivables"),
          name: "Accounts receivable",
          class: "Asset",
          incomeBalance: "Balance Sheet",
          companyGroupId: f.groupId,
          createdBy: PROJECT_TEST_USER
        },
        {
          id: f.account("sales"),
          name: "Sales",
          class: "Revenue",
          incomeBalance: "Income Statement",
          companyGroupId: f.groupId,
          createdBy: PROJECT_TEST_USER
        }
      ])
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        receivablesAccount: f.account("receivables"),
        salesAccount: f.account("sales")
      })
      .where("companyId", "=", f.companyId)
      .execute();
    // An item insert may already have created its price row.
    await trx
      .deleteFrom("itemUnitSalePrice")
      .where("itemId", "=", f.serviceItemId)
      .execute();
    await trx
      .insertInto("itemUnitSalePrice")
      .values({
        itemId: f.serviceItemId,
        unitSalePrice: 95,
        currencyCode: "USD",
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "salesInvoice",
        name: "Sales Invoice",
        prefix: "INV",
        companyId: f.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });

  return {
    ...f,
    createServiceInvoice(
      serviceJobId: string,
      dialog: { fixedPrice?: number } = {}
    ) {
      return invokePosting(
        handlesOf(f.ctx),
        "create-service-invoice",
        { serviceJobId, ...dialog },
        createServiceInvoice
      );
    }
  };
}

test("invoicing a Completed Time and Materials job bills its hours on one Service line with no item and its parts, and posting it writes AR and Sales only", async ({
  db
}) => {
  const invoice = await createInvoice(db);
  const { locationId, itemId: partId } = await invoice.addStockedItem("fuse", {
    quantity: 5,
    unitCost: 30
  });
  const job = await invoice.addJob({
    locationId,
    status: "In Progress",
    laborBillRate: 95
  });
  await invoice.addTime(job.id, { hours: 2 });
  await invoice.addTime(job.id, { hours: 1 });
  await invoice.db
    .insertInto("serviceJobItem")
    .values({
      serviceJobId: job.id,
      lineType: "Part",
      itemId: partId,
      description: "Fuse",
      quantity: 1,
      unitCost: 30,
      unitPrice: 120,
      companyId: invoice.companyId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();

  // Not Completed yet: refused.
  const early = await invoice.createServiceInvoice(job.id);
  expect(early.error?.message).toContain("Only a Completed job");

  await invoice.db
    .updateTable("serviceJob")
    .set({ status: "Completed" })
    .where("id", "=", job.id)
    .where("companyId", "=", invoice.companyId)
    .execute();

  const result = await invoice.createServiceInvoice(job.id);
  expect(result.error).toBeNull();
  const invoiceId = result.data!.salesInvoiceId;

  const header = await invoice.db
    .selectFrom("salesInvoice")
    .select([
      "status",
      "customerId",
      "locationId",
      "customerReference",
      "totalAmount"
    ])
    .where("id", "=", invoiceId)
    .where("companyId", "=", invoice.companyId)
    .executeTakeFirstOrThrow();
  expect(header).toMatchObject({
    status: "Draft",
    customerId: invoice.customerId,
    locationId,
    customerReference: job.serviceJobId
  });
  // 3 hours at 95 is 285, and the fuse 120.
  expect(Number(header.totalAmount)).toEqual(405);

  const lines = await invoice.db
    .selectFrom("salesInvoiceLine")
    .select([
      "invoiceLineType",
      "itemId",
      "description",
      "quantity",
      "unitPrice",
      "unitOfMeasureCode",
      "serviceJobId"
    ])
    .where("invoiceId", "=", invoiceId)
    .where("companyId", "=", invoice.companyId)
    .orderBy("sortOrder")
    .execute();
  expect(
    lines.map((line) => [
      line.invoiceLineType,
      line.itemId,
      line.description,
      Number(line.quantity),
      Number(line.unitPrice),
      line.unitOfMeasureCode,
      line.serviceJobId
    ])
  ).toEqual([
    ["Service", null, "Labor", 3, 95, "EA", job.id],
    ["Service", partId, "Fuse", 1, 120, "EA", job.id]
  ]);

  const invoiced = await invoice.db
    .selectFrom("serviceJob")
    .select(["status", "salesInvoiceId"])
    .where("id", "=", job.id)
    .where("companyId", "=", invoice.companyId)
    .executeTakeFirstOrThrow();
  expect(invoiced).toEqual({ status: "Invoiced", salesInvoiceId: invoiceId });

  // Invoiced once: a second invoice is refused.
  const again = await invoice.createServiceInvoice(job.id);
  expect(again.error?.message).toContain("already invoiced");

  const posted = await invokePosting(
    handlesOf(invoice.ctx),
    "post-sales-invoice",
    { type: "post", invoiceId },
    postSalesInvoice
  );
  expect(posted.error).toBeNull();

  const journal = await invoice.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", invoice.companyId)
    .where("sourceType", "=", "Sales Invoice")
    .executeTakeFirstOrThrow();
  // Natural-balance signed, as stored: Dr AR, Cr Sales, and no COGS or
  // Inventory line.
  const byAccount = await invoice.db
    .selectFrom("journalLine")
    .select(["accountId", sql<number>`SUM("amount")`.as("amount")])
    .where("journalId", "=", journal.id)
    .groupBy("accountId")
    .execute();
  expect(
    Object.fromEntries(
      byAccount.map((line) => [line.accountId, Number(line.amount)])
    )
  ).toEqual({
    [invoice.account("receivables")]: 405,
    [invoice.account("sales")]: 405
  });

  // The part left stock when it was issued: the invoice moves none.
  const ledger = await invoice.db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", invoice.companyId)
    .where((eb) =>
      eb.or([
        eb("documentId", "=", invoiceId),
        eb("itemId", "=", partId).and("entryType", "<>", "Positive Adjmt.")
      ])
    )
    .execute();
  expect(ledger).toEqual([]);
  const shipments = await invoice.db
    .selectFrom("shipment")
    .select("id")
    .where("companyId", "=", invoice.companyId)
    .execute();
  expect(shipments).toEqual([]);
});

test("a Fixed Price job bills one Service line with no item at its price, and a Warranty job is refused", async ({
  db
}) => {
  const invoice = await createInvoice(db);
  const { locationId } = await invoice.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const fixed = await invoice.addJob({
    locationId,
    status: "Completed",
    billingMethod: "Fixed Price",
    estimateStatus: "Accepted"
  });
  await invoice.addTime(fixed.id, { hours: 3 });

  // No price yet: refused with the reason.
  const missing = await invoice.createServiceInvoice(fixed.id);
  expect(missing.error?.message).toBe("Set the job's fixed price first.");

  await invoice.db
    .updateTable("serviceJob")
    .set({ fixedPrice: 450 })
    .where("id", "=", fixed.id)
    .where("companyId", "=", invoice.companyId)
    .execute();
  const result = await invoice.createServiceInvoice(fixed.id);
  expect(result.error).toBeNull();
  const lines = await invoice.db
    .selectFrom("salesInvoiceLine")
    .select([
      "invoiceLineType",
      "itemId",
      "description",
      "quantity",
      "unitPrice",
      "unitOfMeasureCode",
      "serviceJobId"
    ])
    .where("invoiceId", "=", result.data!.salesInvoiceId)
    .where("companyId", "=", invoice.companyId)
    .execute();
  expect(
    lines.map((line) => [
      line.invoiceLineType,
      line.itemId,
      line.description,
      Number(line.quantity),
      Number(line.unitPrice),
      line.unitOfMeasureCode,
      line.serviceJobId
    ])
  ).toEqual([["Service", null, "Fixed price service", 1, 450, "EA", fixed.id]]);

  const warranty = await invoice.addJob({
    locationId,
    status: "Completed",
    coverage: "Warranty"
  });
  const refused = await invoice.createServiceInvoice(warranty.id);
  expect(refused.error?.message).toContain("Only a Billable job");

  // Billable hours on a job with no bill rate: refused.
  const unrated = await invoice.addJob({ locationId, status: "Completed" });
  await invoice.addTime(unrated.id, { hours: 1 });
  const noRate = await invoice.createServiceInvoice(unrated.id);
  expect(noRate.error?.message).toBe("Set the job's bill rate first.");
});

test("a Fixed Price job takes its price from the dialog, and its invoice posts AR and Sales only", async ({
  db
}) => {
  const invoice = await createInvoice(db);
  const { locationId } = await invoice.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const fixed = await invoice.addJob({
    locationId,
    status: "Completed",
    billingMethod: "Fixed Price"
  });

  const result = await invoice.createServiceInvoice(fixed.id, {
    fixedPrice: 500
  });
  expect(result.error).toBeNull();
  const invoiceId = result.data!.salesInvoiceId;
  const job = await invoice.db
    .selectFrom("serviceJob")
    .select(["status", "fixedPrice", "salesInvoiceId"])
    .where("id", "=", fixed.id)
    .where("companyId", "=", invoice.companyId)
    .executeTakeFirstOrThrow();
  expect({ ...job, fixedPrice: Number(job.fixedPrice) }).toEqual({
    status: "Invoiced",
    fixedPrice: 500,
    salesInvoiceId: invoiceId
  });
  const header = await invoice.db
    .selectFrom("salesInvoice")
    .select("totalAmount")
    .where("id", "=", invoiceId)
    .where("companyId", "=", invoice.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(header.totalAmount)).toEqual(500);

  // A price from the dialog is refused on a job that has one.
  const priced = await invoice.addJob({
    locationId,
    status: "Completed",
    billingMethod: "Fixed Price"
  });
  await invoice.db
    .updateTable("serviceJob")
    .set({ fixedPrice: 300 })
    .where("id", "=", priced.id)
    .where("companyId", "=", invoice.companyId)
    .execute();
  const twice = await invoice.createServiceInvoice(priced.id, {
    fixedPrice: 400
  });
  expect(twice.error?.message).toContain("already has a fixed price");

  const posted = await invokePosting(
    handlesOf(invoice.ctx),
    "post-sales-invoice",
    { type: "post", invoiceId },
    postSalesInvoice
  );
  expect(posted.error).toBeNull();
  const journal = await invoice.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", invoice.companyId)
    .where("sourceType", "=", "Sales Invoice")
    .executeTakeFirstOrThrow();
  const byAccount = await invoice.db
    .selectFrom("journalLine")
    .select(["accountId", sql<number>`SUM("amount")`.as("amount")])
    .where("journalId", "=", journal.id)
    .groupBy("accountId")
    .execute();
  // Natural-balance signed, as stored: Dr AR, Cr Sales.
  expect(
    Object.fromEntries(
      byAccount.map((line) => [line.accountId, Number(line.amount)])
    )
  ).toEqual({
    [invoice.account("receivables")]: 500,
    [invoice.account("sales")]: 500
  });
});

test("deleting a Draft service invoice, or its last line of a job, puts the job back to Completed; voiding a posted one does too", async ({
  db
}) => {
  const invoice = await createInvoice(db);
  const { locationId } = await invoice.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const jobState = (id: string) =>
    invoice.db
      .selectFrom("serviceJob")
      .select(["status", "salesInvoiceId"])
      .where("id", "=", id)
      .where("companyId", "=", invoice.companyId)
      .executeTakeFirstOrThrow();

  // Delete the whole Draft invoice.
  const deleted = await invoice.addJob({
    locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await invoice.addTime(deleted.id, { hours: 1 });
  const first = await invoice.createServiceInvoice(deleted.id);
  expect(first.error).toBeNull();
  await deleteSalesInvoiceReleasingRentals(invoice.db, {
    companyId: invoice.companyId,
    invoiceId: first.data!.salesInvoiceId,
    userId: PROJECT_TEST_USER
  });
  expect(await jobState(deleted.id)).toEqual({
    status: "Completed",
    salesInvoiceId: null
  });
  // Released: it invoices again.
  const rebilled = await invoice.createServiceInvoice(deleted.id);
  expect(rebilled.error).toBeNull();

  // Delete the invoice's lines one by one: the job is released only
  // when no line names it any more.
  const lined = await invoice.addJob({
    locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await invoice.addTime(lined.id, { hours: 1 });
  await invoice.db
    .insertInto("serviceJobItem")
    .values({
      serviceJobId: lined.id,
      lineType: "Charge",
      itemId: invoice.serviceItemId,
      description: "Travel",
      quantity: 1,
      unitPrice: 50,
      companyId: invoice.companyId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();
  const second = await invoice.createServiceInvoice(lined.id);
  expect(second.error).toBeNull();
  const secondId = second.data!.salesInvoiceId;
  const secondLines = await invoice.db
    .selectFrom("salesInvoiceLine")
    .select("id")
    .where("invoiceId", "=", secondId)
    .execute();
  expect(secondLines).toHaveLength(2);
  await deleteSalesInvoiceLineReleasingRentals(invoice.db, {
    companyId: invoice.companyId,
    invoiceId: secondId,
    salesInvoiceLineId: secondLines[0]!.id,
    userId: PROJECT_TEST_USER
  });
  expect(await jobState(lined.id)).toEqual({
    status: "Invoiced",
    salesInvoiceId: secondId
  });
  await deleteSalesInvoiceLineReleasingRentals(invoice.db, {
    companyId: invoice.companyId,
    invoiceId: secondId,
    salesInvoiceLineId: secondLines[1]!.id,
    userId: PROJECT_TEST_USER
  });
  expect(await jobState(lined.id)).toEqual({
    status: "Completed",
    salesInvoiceId: null
  });

  // Void a posted invoice.
  const voided = await invoice.addJob({
    locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await invoice.addTime(voided.id, { hours: 1 });
  const third = await invoice.createServiceInvoice(voided.id);
  expect(third.error).toBeNull();
  const thirdId = third.data!.salesInvoiceId;
  const post = (type: "post" | "void") =>
    invokePosting(
      handlesOf(invoice.ctx),
      "post-sales-invoice",
      { type, invoiceId: thirdId },
      postSalesInvoice
    );
  expect((await post("post")).error).toBeNull();
  expect(await jobState(voided.id)).toEqual({
    status: "Invoiced",
    salesInvoiceId: thirdId
  });
  expect((await post("void")).error).toBeNull();
  expect(await jobState(voided.id)).toEqual({
    status: "Completed",
    salesInvoiceId: null
  });
});
