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
import { type Insertable, sql } from "kysely";
import { expect } from "vitest";
import { runOperation } from "@packages/jobs/src/workflows/actions/operations";
import { type Fixture, seed, USER } from "../fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "../two-companies";

type Rows<T extends keyof KyselyDatabase> = Insertable<KyselyDatabase[T]>[];

/** Rows as they are: no triggers, and no reference has to exist. */
const insert = <T extends keyof KyselyDatabase & string>(
  f: Fixture,
  table: T,
  rows: Partial<Insertable<KyselyDatabase[T]>>[]
) =>
  seed(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto(table)
      .values(rows as Rows<T> as never)
      .execute();
  });

const by = (f: Fixture) => ({ companyId: f.companyId, createdBy: USER });

async function run(t: TwoCompanies, operationId: string, recordId: string) {
  const declarations: Record<string, OperationDeclarationLike> =
    WORKFLOW_OPERATIONS;
  const entity = declarations[operationId]!.entity;
  const outcome = await runOperation({
    client: t.client,
    companyId: t.ours.companyId,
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
  id: (f: Fixture) => string,
  expected: Record<string, [ours: unknown, theirs: unknown]>
) {
  for (const [operationId, [ours, theirs]] of Object.entries(expected)) {
    expect(await run(t, operationId, id(t.ours)), operationId).toEqual(ours);
    expect(await run(t, operationId, id(t.theirs)), operationId).toEqual(
      theirs
    );
  }
}

twoCompanyTest("a purchase order's total and lines", async (t) => {
  const id = (f: Fixture) => `${f.prefix}-po`;
  for (const f of [t.ours, t.theirs]) {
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
  await insert(t.theirs, "purchaseOrderLine", [
    {
      purchaseOrderId: id(t.ours),
      purchaseOrderLineType: "Part",
      itemId: t.theirs.partId,
      ...by(t.theirs)
    }
  ]);
  await expectOurs(t, id, {
    "purchaseOrder.total": [35, NOT_FOUND],
    "purchaseOrder.lineCount": [2, 0]
  });
});

twoCompanyTest("a sales order's total and lines", async (t) => {
  const id = (f: Fixture) => `${f.prefix}-so`;
  for (const f of [t.ours, t.theirs]) {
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
  await insert(t.theirs, "salesOrderLine", [
    {
      salesOrderId: id(t.ours),
      salesOrderLineType: "Part",
      itemId: t.theirs.partId,
      ...by(t.theirs)
    }
  ]);
  await expectOurs(t, id, {
    "salesOrder.total": [35, NOT_FOUND],
    "salesOrder.lineCount": [2, 0]
  });
});

twoCompanyTest("a receipt's and a shipment's lines", async (t) => {
  const id = (f: Fixture) => `${f.prefix}-doc`;
  const receiptLine = (f: Fixture, receiptId: string) => ({
    receiptId,
    itemId: f.partId,
    orderQuantity: 1,
    unitOfMeasure: "EA",
    unitPrice: 1,
    ...by(f)
  });
  const shipmentLine = (f: Fixture, shipmentId: string) => ({
    shipmentId,
    itemId: f.partId,
    unitOfMeasure: "EA",
    unitPrice: 1,
    ...by(f)
  });
  for (const f of [t.ours, t.theirs]) {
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
  await insert(t.theirs, "receiptLine", [receiptLine(t.theirs, id(t.ours))]);
  await insert(t.theirs, "shipmentLine", [shipmentLine(t.theirs, id(t.ours))]);
  await expectOurs(t, id, {
    "receipt.lineCount": [2, 0],
    "shipment.lineCount": [1, 0]
  });
});

twoCompanyTest("a job's operations, scrap and dates", async (t) => {
  const id = (f: Fixture) => `${f.prefix}-job`;
  const job = (f: Fixture, jobId: string, quantity: number) => ({
    id: jobId,
    jobId,
    itemId: f.partId,
    quantity,
    unitOfMeasureCode: "EA",
    locationId: f.locationId,
    ...by(f)
  });
  const operation = (
    f: Fixture,
    row: Partial<Insertable<KyselyDatabase["jobOperation"]>>
  ) => ({
    jobId: id(f),
    processId: `${f.prefix}-process`,
    ...by(f),
    ...row
  });
  for (const f of [t.ours, t.theirs]) {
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
  await insert(t.theirs, "jobOperation", [
    operation(t.theirs, {
      jobId: id(t.ours),
      status: "Todo",
      quantityScrapped: 100,
      startDate: "2026-01-01",
      dueDate: "2026-12-31"
    })
  ]);
  await expectOurs(t, id, {
    "job.operationCount": [5, 0],
    "job.openOperationCount": [3, 0],
    "job.totalScrapQuantity": [5, 0],
    // 5 scrapped of 20.
    "job.scrapPercentage": [25, NOT_FOUND],
    "job.earliestOperationStart": ["2026-03-04T00:00:00.000Z", null],
    "job.latestOperationEnd": ["2026-03-09T00:00:00.000Z", null]
  });
  await expectOurs(t, (f) => `${id(f)}-none`, {
    "job.scrapPercentage": [0, NOT_FOUND],
    // No scheduled operation is nothing, never an invented date.
    "job.earliestOperationStart": [null, null],
    "job.latestOperationEnd": [null, null]
  });
});

twoCompanyTest("an issue's open tasks", async (t) => {
  const id = (f: Fixture) => `${f.prefix}-issue`;
  const task = (
    f: Fixture,
    nonConformanceId: string,
    status: "Pending" | "In Progress" | "Completed" | "Skipped"
  ) => ({ nonConformanceId, status, ...by(f) });
  for (const f of [t.ours, t.theirs]) {
    await insert(
      f,
      "nonConformanceActionTask",
      (
        ["Pending", "Pending", "In Progress", "Completed", "Skipped"] as const
      ).map((status) => task(f, id(f), status))
    );
  }
  await insert(t.theirs, "nonConformanceActionTask", [
    task(t.theirs, id(t.ours), "Pending")
  ]);
  await expectOurs(t, id, { "nonConformance.openTaskCount": [3, 0] });
});

twoCompanyTest("an item's stock, across its locations", async (t) => {
  const entry = (f: Fixture, locationId: string, quantity: number) => ({
    entryType: "Positive Adjmt." as const,
    itemId: f.partId,
    locationId,
    quantity,
    ...by(f)
  });
  for (const f of [t.ours, t.theirs]) {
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
  await expectOurs(t, (f) => f.partId, {
    "item.quantityOnHand": [11.5, 0]
  });
});

twoCompanyTest(
  "every declared calculation answers for a record, but the quote total",
  async (t) => {
    const refused: string[] = [];
    for (const operationId of Object.keys(WORKFLOW_OPERATIONS)) {
      const answer = await run(t, operationId, "missing");
      if (typeof answer === "string" && answer !== NOT_FOUND) {
        refused.push(operationId);
      }
    }
    expect(refused).toEqual(["quote.total"]);
  }
);
