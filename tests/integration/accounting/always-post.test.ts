// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A company with no accounting cutover posts every document type against the
// live database. Each posting writes its journal as Provisional with no
// accounting period, no accounting period is ever created, and the general
// ledger balances stay at zero because a Provisional journal counts nowhere.

import {
  ACCOUNTS,
  countAccountingPeriods,
  type Company,
  createJob,
  USER,
  unwrap
} from "@tests/helpers/company";
import {
  payInvoice,
  postCreditMemo,
  postServiceInvoice,
  postSuppliesInvoice,
  receiveFromPurchaseOrder,
  shipSalesOrder
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  issueMaterial as issue,
  postInventoryAdjustment
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** Every journal the filter selects is Provisional, has no accounting period
 *  and has lines; there is at least one; the company has no period. */
async function expectProvisional(
  company: Company,
  filter: { sourceType: string } | { journalIds: string[] }
) {
  let query = company.db
    .selectFrom("journal")
    .select(["id", "status", "accountingPeriodId"])
    .where("companyId", "=", company.companyId);
  query =
    "sourceType" in filter
      ? query.where("sourceType", "=", filter.sourceType as never)
      : query.where("id", "in", filter.journalIds);
  const journals = await query.execute();
  expect(journals.length).toBeGreaterThan(0);
  for (const journal of journals) {
    expect(journal.status).toEqual("Provisional");
    expect(journal.accountingPeriodId).toBeNull();
  }
  const lines = await company.db
    .selectFrom("journalLine")
    .select("journalId")
    .distinct()
    .where("companyId", "=", company.companyId)
    .where(
      "journalId",
      "in",
      journals.map((journal) => journal.id)
    )
    .execute();
  expect(lines.length).toEqual(journals.length);
  expect(await countAccountingPeriods(company)).toBe(0);
}

test("a company with no accounting cutover posts every document as Provisional, with no period", async ({
  company,
  db
}) => {
  // Receipt: 10 parts at 10 from a purchase order.
  await receiveFromPurchaseOrder(company);
  await expectProvisional(company, { sourceType: "Purchase Receipt" });

  // Shipment: 4 parts on a sales order, costed from the receipt's layer.
  const shipmentId = await shipSalesOrder(company);
  await expectProvisional(company, { sourceType: "Sales Shipment" });
  const sale = await db
    .selectFrom("costLedger")
    .select(["itemId", "quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("itemLedgerType", "=", "Sale")
    .where("documentId", "=", shipmentId)
    .execute();
  expect(
    sale.map((row) => ({
      itemId: row.itemId,
      quantity: Number(row.quantity),
      cost: Number(row.cost)
    }))
  ).toEqual([{ itemId: company.partId, quantity: -4, cost: -40 }]);

  // Sales invoice: one service line of 100.
  const salesInvoiceId = await postServiceInvoice(company);
  await expectProvisional(company, { sourceType: "Sales Invoice" });

  // Purchase invoice: one G/L line of 60.
  await postSuppliesInvoice(company);
  await expectProvisional(company, { sourceType: "Purchase Invoice" });

  // Payment: the customer pays the sales invoice in full.
  const paymentId = await payInvoice(company, salesInvoiceId);
  const payment = await db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "=", paymentId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(payment.status).toEqual("Posted");
  await expectProvisional(company, { journalIds: [payment.journalId!] });

  // Memo: a standalone credit of 20.
  const memoId = await postCreditMemo(company);
  const memo = await db
    .selectFrom("memo")
    .select(["status", "journalId"])
    .where("id", "=", memoId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(memo.status).toEqual("Posted");
  await expectProvisional(company, { journalIds: [memo.journalId!] });

  // Inventory adjustment: remove one part.
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Negative Adjmt.",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 1
      },
      postInventoryAdjustment
    )
  );
  await expectProvisional(company, { sourceType: "Inventory Adjustment" });

  // Job material issue: two parts to the job's operation.
  const job = await createJob(company);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: job.operationId,
        itemId: company.partId,
        materialId: job.materialId,
        quantity: 2,
        adjustmentType: "Negative Adjmt."
      },
      issue
    )
  );
  await expectProvisional(company, { sourceType: "Job Consumption" });

  // Job completion: the assembly goes to inventory. There is no server
  // function for it; the ERP route, MCP and the finish-operation trigger
  // all call this SQL function.
  await sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${company.locationId}, ${company.companyId}, ${USER})`.execute(
    db
  );
  await expectProvisional(company, { sourceType: "Job Receipt" });
  const completed = await db
    .selectFrom("job")
    .select("status")
    .where("id", "=", job.jobId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(completed.status).toEqual("Completed");

  // Every journal of the company: Provisional, no period.
  const statuses = await db
    .selectFrom("journal")
    .select(["status", "accountingPeriodId"])
    .distinct()
    .where("companyId", "=", company.companyId)
    .execute();
  expect(statuses).toEqual([
    { status: "Provisional", accountingPeriodId: null }
  ]);
  expect(await countAccountingPeriods(company)).toBe(0);

  // The journals carry real amounts, yet no account has a balance.
  const moved = await db
    .selectFrom("journalLine")
    .select(sql<number>`sum(abs("amount"))`.as("total"))
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(moved.total)).toBeGreaterThan(0);
  const balances = await sql<{
    accountId: string;
    balance: number;
    balanceAtDate: number;
    netChange: number;
  }>`SELECT * FROM "accountTreeBalances"(${company.groupId})`.execute(db);
  expect(balances.rows.length).toEqual(Object.keys(ACCOUNTS).length);
  for (const row of balances.rows) {
    expect({
      accountId: row.accountId,
      balance: Number(row.balance),
      balanceAtDate: Number(row.balanceAtDate),
      netChange: Number(row.netChange)
    }).toEqual({
      accountId: row.accountId,
      balance: 0,
      balanceAtDate: 0,
      netChange: 0
    });
  }
});

test("a scrap with no scrap account default posts to the inventory adjustment variance account, with no stand-in", async ({
  company,
  db
}) => {
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: null })
    .where("companyId", "=", company.companyId)
    .execute();
  const scrapReason = await db
    .insertInto("scrapReason")
    .values({ name: "Damaged", companyId: company.companyId, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Positive Adjmt.",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 5
      },
      postInventoryAdjustment
    )
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Scrap",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 2,
        scrapReasonId: scrapReason.id
      },
      postInventoryAdjustment
    )
  );
  await expectProvisional(company, { sourceType: "Inventory Adjustment" });

  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "accountDefaultRole"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Scrap")
    .orderBy("accountId")
    .execute();
  // An empty scrap account falls back to the variance account in every
  // company state, so the line names no role for the enable to re-point.
  expect(
    lines.map((line) => ({ ...line, amount: Number(line.amount) }))
  ).toEqual([
    {
      accountId: company.account("adjustment-variance"),
      amount: 20,
      accountDefaultRole: null
    },
    {
      accountId: company.account("inventory"),
      amount: -20,
      accountDefaultRole: null
    }
  ]);
});
