// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A workflow's calculations, each worked out from real rows. The client is the
// service role: the calculation's own company filter keeps another's rows out.
import type { KyselyDatabase } from "@carbon/database/client";
import {
  entityValue,
  type OperationDeclarationLike,
  WORKFLOW_OPERATIONS
} from "@carbon/ee/workflows";
import { type TwoCompanies } from "@e2e/helpers/callers";
import { type Company, seed, USER } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import { expect, test } from "@e2e/helpers/test";
import { runOperation } from "@packages/jobs/src/workflows/actions/operations";
import { type Insertable, sql } from "kysely";

type Rows<T extends keyof KyselyDatabase> = Insertable<KyselyDatabase[T]>[];

/** Rows as they are: no triggers, and no reference has to exist. */
const insert = <T extends keyof KyselyDatabase & string>(
  company: Company,
  table: T,
  rows: Partial<Insertable<KyselyDatabase[T]>>[]
) =>
  seed({ db: fixtureDatabase(company.db) }, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto(table)
      .values(rows as Rows<T> as never)
      .execute();
  });

const by = (company: Company) => ({
  companyId: company.companyId,
  createdBy: USER
});

async function run(t: TwoCompanies, operationId: string, recordId: string) {
  const declarations: Record<string, OperationDeclarationLike> =
    WORKFLOW_OPERATIONS;
  const entity = declarations[operationId]!.entity;
  const outcome = await runOperation({
    client: t.client,
    companyId: t.company.companyId,
    operationId,
    inputs: { [entity]: entityValue(entity, recordId) }
  });
  if (!outcome.ok) return outcome.error;
  return outcome.value.kind === "primitive" ? outcome.value.value : outcome;
}

const NOT_FOUND = "We could not find that record.";

/** Each calculation on our record, and on the same record of theirs. */
async function expectOurs(
  t: TwoCompanies,
  id: (f: Company) => string,
  expected: Record<string, [ours: unknown, theirs: unknown]>
) {
  for (const [operationId, [ours, theirs]] of Object.entries(expected)) {
    expect(await run(t, operationId, id(t.company)), operationId).toEqual(ours);
    expect(await run(t, operationId, id(t.otherCompany)), operationId).toEqual(
      theirs
    );
  }
}

test("a purchase order's total and lines", async ({
  as,
  companies,
  company,
  otherCompany
}) => {
  const id = (company: Company) => `${company.prefix}-po`;
  for (const f of [company, otherCompany]) {
    await insert(f, "purchaseOrder", [
      {
        id: id(f),
        purchaseOrderId: id(f),
        supplierId: f.supplierId,
        supplierInteractionId: `${f.prefix}-interaction`,
        currencyCode: "USD",
        ...by(f)
      }
    ]);
    await insert(f, "purchaseOrderDelivery", [
      { id: id(f), companyId: f.companyId }
    ]);
    const line = {
      purchaseOrderId: id(f),
      purchaseOrderLineType: "Part" as const,
      itemId: f.partId,
      ...by(f)
    };
    await insert(f, "purchaseOrderLine", [
      { ...line, purchaseQuantity: 2, supplierUnitPrice: 10 },
      { ...line, purchaseQuantity: 3, supplierUnitPrice: 5 }
    ]);
  }
  // Theirs, naming our order.
  await insert(otherCompany, "purchaseOrderLine", [
    {
      purchaseOrderId: id(company),
      purchaseOrderLineType: "Part",
      itemId: otherCompany.partId,
      ...by(otherCompany)
    }
  ]);
  await expectOurs(companies, id, {
    "purchaseOrder.total": [35, NOT_FOUND],
    "purchaseOrder.lineCount": [2, 0]
  });
});

test("a sales order's total and lines", async ({
  as,
  companies,
  company,
  otherCompany
}) => {
  const id = (company: Company) => `${company.prefix}-so`;
  for (const f of [company, otherCompany]) {
    await insert(f, "salesOrder", [
      {
        id: id(f),
        salesOrderId: id(f),
        customerId: f.customerId,
        currencyCode: "USD",
        ...by(f)
      }
    ]);
    await insert(f, "salesOrderShipment", [
      { id: id(f), companyId: f.companyId }
    ]);
    const line = {
      salesOrderId: id(f),
      salesOrderLineType: "Part" as const,
      itemId: f.partId,
      ...by(f)
    };
    await insert(f, "salesOrderLine", [
      { ...line, saleQuantity: 2, unitPrice: 10 },
      { ...line, saleQuantity: 3, unitPrice: 5 }
    ]);
  }
  await insert(otherCompany, "salesOrderLine", [
    {
      salesOrderId: id(company),
      salesOrderLineType: "Part",
      itemId: otherCompany.partId,
      ...by(otherCompany)
    }
  ]);
  await expectOurs(companies, id, {
    "salesOrder.total": [35, NOT_FOUND],
    "salesOrder.lineCount": [2, 0]
  });
});

test("a receipt's and a shipment's lines", async ({
  companies,
  company,
  otherCompany
}) => {
  const id = (company: Company) => `${company.prefix}-doc`;
  const receiptLine = (company: Company, receiptId: string) => ({
    receiptId,
    itemId: company.partId,
    orderQuantity: 1,
    unitOfMeasure: "EA",
    unitPrice: 1,
    ...by(company)
  });
  const shipmentLine = (company: Company, shipmentId: string) => ({
    shipmentId,
    itemId: company.partId,
    unitOfMeasure: "EA",
    unitPrice: 1,
    ...by(company)
  });
  for (const f of [company, otherCompany]) {
    await insert(f, "receiptLine", [
      receiptLine(f, id(f)),
      receiptLine(f, id(f)),
      receiptLine(f, `${f.prefix}-other`)
    ]);
    await insert(f, "shipmentLine", [
      shipmentLine(f, id(f)),
      shipmentLine(f, `${f.prefix}-other`)
    ]);
  }
  await insert(otherCompany, "receiptLine", [
    receiptLine(otherCompany, id(company))
  ]);
  await insert(otherCompany, "shipmentLine", [
    shipmentLine(otherCompany, id(company))
  ]);
  await expectOurs(companies, id, {
    "receipt.lineCount": [2, 0],
    "shipment.lineCount": [1, 0]
  });
});

test("a job's operations, scrap and dates", async ({
  companies,
  company,
  otherCompany
}) => {
  const id = (company: Company) => `${company.prefix}-job`;
  const job = (company: Company, jobId: string, quantity: number) => ({
    id: jobId,
    jobId,
    itemId: company.partId,
    quantity,
    unitOfMeasureCode: "EA",
    locationId: company.locationId,
    ...by(company)
  });
  const operation = (
    company: Company,
    row: Partial<Insertable<KyselyDatabase["jobOperation"]>>
  ) => ({
    jobId: id(company),
    processId: `${company.prefix}-process`,
    ...by(company),
    ...row
  });
  for (const f of [company, otherCompany]) {
    await insert(f, "job", [job(f, id(f), 20), job(f, `${id(f)}-none`, 0)]);
    await insert(f, "jobOperation", [
      operation(f, {
        status: "Done",
        quantityScrapped: 3,
        startDate: "2026-03-04",
        dueDate: "2026-03-06"
      }),
      operation(f, {
        status: "Canceled",
        quantityScrapped: 0,
        startDate: "2026-03-05",
        dueDate: "2026-03-09"
      }),
      operation(f, { status: "Todo", quantityScrapped: 2 }),
      operation(f, { status: "In Progress", quantityScrapped: 0 }),
      operation(f, { status: "Paused", quantityScrapped: 0 }),
      // The scrap of a job that makes nothing.
      operation(f, { jobId: `${id(f)}-none`, quantityScrapped: 4 })
    ]);
  }
  await insert(otherCompany, "jobOperation", [
    operation(otherCompany, {
      jobId: id(company),
      status: "Todo",
      quantityScrapped: 100,
      startDate: "2026-01-01",
      dueDate: "2026-12-31"
    })
  ]);
  await expectOurs(companies, id, {
    "job.operationCount": [5, 0],
    "job.openOperationCount": [3, 0],
    "job.totalScrapQuantity": [5, 0],
    // 5 scrapped of 20.
    "job.scrapPercentage": [25, NOT_FOUND],
    "job.earliestOperationStart": ["2026-03-04T00:00:00.000Z", null],
    "job.latestOperationEnd": ["2026-03-09T00:00:00.000Z", null]
  });
  await expectOurs(companies, (f) => `${id(f)}-none`, {
    "job.scrapPercentage": [0, NOT_FOUND],
    // No scheduled operation is nothing, never an invented date.
    "job.earliestOperationStart": [null, null],
    "job.latestOperationEnd": [null, null]
  });
});

test("an issue's open tasks", async ({
  as,
  companies,
  company,
  otherCompany
}) => {
  const id = (company: Company) => `${company.prefix}-issue`;
  const task = (
    company: Company,
    nonConformanceId: string,
    status: "Pending" | "In Progress" | "Completed" | "Skipped"
  ) => ({ nonConformanceId, status, ...by(company) });
  for (const f of [company, otherCompany]) {
    await insert(
      f,
      "nonConformanceActionTask",
      (
        ["Pending", "Pending", "In Progress", "Completed", "Skipped"] as const
      ).map((status) => task(f, id(f), status))
    );
  }
  await insert(otherCompany, "nonConformanceActionTask", [
    task(otherCompany, id(company), "Pending")
  ]);
  await expectOurs(companies, id, { "nonConformance.openTaskCount": [3, 0] });
});

test("an item's stock, across its locations", async ({
  as,
  companies,
  company,
  otherCompany
}) => {
  const entry = (company: Company, locationId: string, quantity: number) => ({
    entryType: "Positive Adjmt." as const,
    itemId: company.partId,
    locationId,
    quantity,
    ...by(company)
  });
  for (const f of [company, otherCompany]) {
    // Its triggers keep the stock quantities.
    await f.db
      .insertInto("itemLedger")
      .values([
        entry(f, f.locationId, 10),
        entry(f, f.otherLocationId, 2.5),
        entry(f, f.locationId, -1)
      ])
      .execute();
  }
  await expectOurs(companies, (f) => f.partId, {
    "item.quantityOnHand": [11.5, 0]
  });
});

test("every declared calculation answers for a record, but the quote total", async ({
  companies
}) => {
  const refused: string[] = [];
  for (const operationId of Object.keys(WORKFLOW_OPERATIONS)) {
    const answer = await run(companies, operationId, "missing");
    if (typeof answer === "string" && answer !== NOT_FOUND) {
      refused.push(operationId);
    }
  }
  expect(refused).toEqual(["quote.total"]);
});
