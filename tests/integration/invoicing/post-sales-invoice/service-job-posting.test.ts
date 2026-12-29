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
import { createServiceInvoice } from "~/modules/service/service.service";
import { invokePosting } from "~/modules/shared/shared.service";

/**
 * The service job fixture with AR, Sales, Service Revenue and Contract
 * Assets accounts, a sales invoice sequence, and a Completed Time and
 * Materials job: 3 hours at 95 (one labor line of 285: a Service line with
 * no item) and, when `charge` is set, a 95 charge line, for an invoice of 380.
 */
async function createServicePosting(
  db: Db,
  args: {
    serviceRevenueAccount: boolean;
    charge: boolean;
  }
) {
  const f = await createServiceCompany(db);
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        (
          [
            ["receivables", "Accounts receivable", "Asset"],
            ["contract-asset", "Contract assets", "Asset"],
            ["sales", "Sales", "Revenue"],
            ["service-revenue", "Service revenue", "Revenue"]
          ] as const
        ).map(([key, name, accountClass]) => ({
          id: f.account(key),
          name,
          class: accountClass,
          incomeBalance:
            accountClass === "Asset"
              ? ("Balance Sheet" as const)
              : ("Income Statement" as const),
          companyGroupId: f.groupId,
          createdBy: PROJECT_TEST_USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        receivablesAccount: f.account("receivables"),
        salesAccount: f.account("sales"),
        contractAssetAccount: f.account("contract-asset"),
        serviceRevenueAccount: args.serviceRevenueAccount
          ? f.account("service-revenue")
          : null
      })
      .where("companyId", "=", f.companyId)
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

  const { locationId } = await f.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await f.addJob({
    locationId,
    status: "Completed",
    laborBillRate: 95
  });
  await f.addTime(job.id, { hours: 3 });
  if (args.charge) {
    await f.db
      .insertInto("serviceJobItem")
      .values({
        serviceJobId: job.id,
        lineType: "Charge",
        itemId: f.serviceItemId,
        description: "Travel",
        quantity: 1,
        unitPrice: 95,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
  }

  const post = (invoiceId: string, type: "post" | "void") =>
    invokePosting(
      handlesOf(f.ctx),
      "post-sales-invoice",
      { type, invoiceId },
      postSalesInvoice
    );

  return {
    ...f,
    job,
    /** An Accrual row of the job (Posted by default, matching a posted run). */
    async accrue(amount: number, status: "Planned" | "Posted" = "Posted") {
      const row = await f.db
        .insertInto("revenueRecognitionSchedule")
        .values({
          type: "Accrual",
          status,
          serviceJobId: job.id,
          periodStart: "2026-10-01",
          periodEnd: "2026-10-31",
          scheduledDate: "2026-10-31",
          amount,
          debitAccountId: f.account("contract-asset"),
          creditAccountId: f.account("service-revenue"),
          companyId: f.companyId,
          createdBy: PROJECT_TEST_USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      return row.id;
    },
    /** Invoices the job and posts the invoice. */
    async invoiceAndPost() {
      const created = await invokePosting(
        handlesOf(f.ctx),
        "create-service-invoice",
        { serviceJobId: job.id },
        createServiceInvoice
      );
      expect(created.error).toBeNull();
      const invoiceId = created.data!.salesInvoiceId;
      const posted = await post(invoiceId, "post");
      expect(posted.error).toBeNull();
      const lines = await f.db
        .selectFrom("salesInvoiceLine")
        .select(["id", "invoiceLineType", "itemId"])
        .where("invoiceId", "=", invoiceId)
        .where("companyId", "=", f.companyId)
        .orderBy("sortOrder")
        .execute();
      return { invoiceId, lines };
    },
    void(invoiceId: string) {
      return post(invoiceId, "void");
    },
    /** The posting journal's amounts by account, natural-balance signed. */
    async postedByAccount() {
      const journal = await f.db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("sourceType", "=", "Sales Invoice")
        .orderBy("createdAt")
        .executeTakeFirstOrThrow();
      const rows = await f.db
        .selectFrom("journalLine")
        .select(["accountId", sql<number>`SUM("amount")`.as("amount")])
        .where("journalId", "=", journal.id)
        .where("companyId", "=", f.companyId)
        .groupBy("accountId")
        .execute();
      return Object.fromEntries(
        rows.map((row) => [row.accountId, Number(row.amount)])
      );
    },
    /** What the invoice moved in stock: shipments, item and cost ledger
     *  rows. */
    async stockMoved(invoiceId: string) {
      const [shipments, itemLedger, costLedger] = await Promise.all([
        f.db
          .selectFrom("shipment")
          .select("id")
          .where("sourceDocumentId", "=", invoiceId)
          .where("companyId", "=", f.companyId)
          .execute(),
        f.db
          .selectFrom("itemLedger")
          .select("id")
          .where("documentId", "=", invoiceId)
          .where("companyId", "=", f.companyId)
          .execute(),
        f.db
          .selectFrom("costLedger")
          .select("id")
          .where("documentId", "=", invoiceId)
          .where("companyId", "=", f.companyId)
          .execute()
      ]);
      return {
        shipments: shipments.length,
        itemLedger: itemLedger.length,
        costLedger: costLedger.length
      };
    },
    /** Each accrual row's stamp. */
    async stamps(ids: string[]) {
      const rows = await f.db
        .selectFrom("revenueRecognitionSchedule")
        .select(["id", "billedBySalesInvoiceLineId"])
        .where("id", "in", ids)
        .where("companyId", "=", f.companyId)
        .execute();
      return Object.fromEntries(
        rows.map((row) => [row.id, row.billedBySalesInvoiceLineId])
      );
    }
  };
}

test("a labor line (Service, no item) with nothing accrued credits Service Revenue and moves no stock", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: false
  });
  const { invoiceId, lines } = await f.invoiceAndPost();
  expect(lines.map((line) => [line.invoiceLineType, line.itemId])).toEqual([
    ["Service", null]
  ]);
  expect(await f.postedByAccount()).toEqual({
    [f.account("receivables")]: 285,
    [f.account("service-revenue")]: 285
  });
  // No shipment, item ledger, cost relief or COGS for a line with no item.
  expect(await f.stockMoved(invoiceId)).toEqual({
    shipments: 0,
    itemLedger: 0,
    costLedger: 0
  });
});

test("a line written as Labor before the change posts like a Service line with no item", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: false
  });
  const accrual = await f.accrue(100);
  const created = await invokePosting(
    handlesOf(f.ctx),
    "create-service-invoice",
    { serviceJobId: f.job.id },
    createServiceInvoice
  );
  expect(created.error).toBeNull();
  const invoiceId = created.data!.salesInvoiceId;
  // An old Draft row: the type the labor line had before 2026-11-01.
  const line = await f.db
    .updateTable("salesInvoiceLine")
    .set({ invoiceLineType: "Labor" })
    .where("invoiceId", "=", invoiceId)
    .where("companyId", "=", f.companyId)
    .returning("id")
    .executeTakeFirstOrThrow();
  const posted = await invokePosting(
    handlesOf(f.ctx),
    "post-sales-invoice",
    { type: "post", invoiceId },
    postSalesInvoice
  );
  expect(posted.error).toBeNull();
  expect(await f.postedByAccount()).toEqual({
    [f.account("receivables")]: 285,
    [f.account("contract-asset")]: -100,
    [f.account("service-revenue")]: 185
  });
  expect(await f.stockMoved(invoiceId)).toEqual({
    shipments: 0,
    itemLedger: 0,
    costLedger: 0
  });
  expect(await f.stamps([accrual])).toEqual({ [accrual]: line.id });
});

test("accrued revenue is billed off Contract Assets, the rest credits Service Revenue, and the accrual rows are stamped with the job's first line", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: true
  });
  const accruals = [await f.accrue(200), await f.accrue(85)];
  const { lines } = await f.invoiceAndPost();
  expect(lines.map((line) => [line.invoiceLineType, line.itemId])).toEqual([
    ["Service", null],
    ["Service", f.serviceItemId]
  ]);
  // Credits are negative on an asset, positive on revenue.
  expect(await f.postedByAccount()).toEqual({
    [f.account("receivables")]: 380,
    [f.account("contract-asset")]: -285,
    [f.account("service-revenue")]: 95
  });
  expect(await f.stamps(accruals)).toEqual({
    [accruals[0]!]: lines[0]!.id,
    [accruals[1]!]: lines[0]!.id
  });
});

test("an accrual larger than the invoice clears Contract Assets in full and takes the difference back off Service Revenue", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: true
  });
  await f.accrue(400);
  await f.invoiceAndPost();
  // Cr Contract Assets 400, Dr Service Revenue 20.
  expect(await f.postedByAccount()).toEqual({
    [f.account("receivables")]: 380,
    [f.account("contract-asset")]: -400,
    [f.account("service-revenue")]: -20
  });
});

test("voiding the invoice copies each line's dimensions", async ({ db }) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: true
  });
  await f.db
    .insertInto("dimension")
    .values({
      id: f.dimension("Customer"),
      name: "Customer",
      entityType: "Customer",
      companyGroupId: f.groupId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();
  const { invoiceId } = await f.invoiceAndPost();
  const voided = await f.void(invoiceId);
  expect(voided.error).toBeNull();

  const rows = await f.db
    .selectFrom("journalLine as line")
    .leftJoin("journalLineDimension as tag", "tag.journalLineId", "line.id")
    .select(["line.accountId", "line.amount", "tag.dimensionId", "tag.valueId"])
    .where("line.companyId", "=", f.companyId)
    .where("line.documentId", "=", invoiceId)
    .execute();
  const net = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.accountId}|${row.dimensionId}|${row.valueId}`;
    net.set(key, (net.get(key) ?? 0) + Number(row.amount));
  }
  // Every tagged balance nets to zero, so no report by dimension keeps it.
  expect(rows.every((row) => row.dimensionId !== null)).toBe(true);
  expect([...net.values()].every((value) => value === 0)).toBe(true);
});

test("voiding the invoice clears the accrual stamps", async ({ db }) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: true
  });
  const accrual = await f.accrue(285);
  const { invoiceId, lines } = await f.invoiceAndPost();
  expect(await f.stamps([accrual])).toEqual({ [accrual]: lines[0]!.id });
  const voided = await f.void(invoiceId);
  expect(voided.error).toBeNull();
  expect(await f.stamps([accrual])).toEqual({ [accrual]: null });
});

test("with no Service Revenue account, a service job line credits the sales account", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: false,
    charge: false
  });
  await f.invoiceAndPost();
  expect(await f.postedByAccount()).toEqual({
    [f.account("receivables")]: 285,
    [f.account("sales")]: 285
  });
});

test("an unposted Planned accrual is not settled at invoice posting and stays unlinked", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: false
  });
  const plannedId = await f.accrue(285, "Planned");
  await f.invoiceAndPost();

  // Contract Assets has $0 posted, so the invoice credits Service Revenue
  // directly and leaves the Planned row unlinked for its recognition run.
  expect(await f.postedByAccount()).toEqual({
    [f.account("receivables")]: 285,
    [f.account("service-revenue")]: 285
  });
  expect(await f.stamps([plannedId])).toEqual({ [plannedId]: null });
});

test("partial invoices settle a Posted accrual incrementally and voiding the first reopens its share", async ({
  db
}) => {
  const f = await createServicePosting(db, {
    serviceRevenueAccount: true,
    charge: false
  });
  const accrualId = await f.accrue(285, "Posted");

  const draftPartial = async (key: string, amount: number) => {
    const invoiceId = `${f.prefix}-partial-${key}`;
    const lineId = `${f.prefix}-partial-line-${key}`;
    const opportunity = await f.db
      .insertInto("opportunity")
      .values({ companyId: f.companyId, customerId: f.customerId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await f.db
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: `INV-P-${key}`,
        status: "Draft",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        subtotal: amount,
        totalAmount: amount,
        opportunityId: opportunity.id,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await f.db
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await f.db
      .insertInto("salesInvoiceLine")
      .values({
        id: lineId,
        invoiceId,
        invoiceLineType: "Service",
        description: `Partial ${key}`,
        quantity: 1,
        unitPrice: amount,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        serviceJobId: f.job.id,
        sortOrder: 1,
        companyId: f.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    return { invoiceId, lineId };
  };

  const journalByAccount = async (invoiceId: string) => {
    const rows = await f.db
      .selectFrom("journalLine as jl")
      .innerJoin("journal as j", (join) =>
        join
          .onRef("j.id", "=", "jl.journalId")
          .onRef("j.companyId", "=", "jl.companyId")
      )
      .select(["jl.accountId", sql<number>`SUM(jl."amount")`.as("amount")])
      .where("jl.companyId", "=", f.companyId)
      .where("jl.documentId", "=", invoiceId)
      .where("j.status", "in", ["Posted", "Reversed"])
      .groupBy("jl.accountId")
      .execute();
    return Object.fromEntries(
      rows.map((row) => [row.accountId, Number(row.amount)])
    );
  };

  const first = await draftPartial("1", 100);
  const postedFirst = await invokePosting(
    handlesOf(f.ctx),
    "post-sales-invoice",
    { type: "post", invoiceId: first.invoiceId },
    postSalesInvoice
  );
  expect(postedFirst.error).toBeNull();
  // Only $100 clears off Contract Assets; the remaining $185 stays open.
  expect(await journalByAccount(first.invoiceId)).toEqual({
    [f.account("receivables")]: 100,
    [f.account("contract-asset")]: -100
  });
  expect(await f.stamps([accrualId])).toEqual({ [accrualId]: null });

  const second = await draftPartial("2", 185);
  const postedSecond = await invokePosting(
    handlesOf(f.ctx),
    "post-sales-invoice",
    { type: "post", invoiceId: second.invoiceId },
    postSalesInvoice
  );
  expect(postedSecond.error).toBeNull();
  expect(await journalByAccount(second.invoiceId)).toEqual({
    [f.account("receivables")]: 185,
    [f.account("contract-asset")]: -185
  });
  expect(await f.stamps([accrualId])).toEqual({ [accrualId]: second.lineId });

  // Voiding the first partial invoice restores $100 on Contract Assets and
  // reopens the accrual stamp so a replacement $100 invoice settles it cleanly.
  expect((await f.void(first.invoiceId)).error).toBeNull();
  expect(await f.stamps([accrualId])).toEqual({ [accrualId]: null });

  const replacement = await draftPartial("3", 100);
  const postedReplacement = await invokePosting(
    handlesOf(f.ctx),
    "post-sales-invoice",
    { type: "post", invoiceId: replacement.invoiceId },
    postSalesInvoice
  );
  expect(postedReplacement.error).toBeNull();
  expect(await journalByAccount(replacement.invoiceId)).toEqual({
    [f.account("receivables")]: 100,
    [f.account("contract-asset")]: -100
  });
  expect(await f.stamps([accrualId])).toEqual({
    [accrualId]: replacement.lineId
  });
});
