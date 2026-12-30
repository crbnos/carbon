// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type Company,
  createJob,
  seedBatch,
  stampCutover,
  unwrap,
  USER
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import {
  completeJob as completeJobSql,
  finishedGoods,
  jobReceived,
  outsideProcessingOrder,
  receive,
  wipAccount
} from "@tests/helpers/outside-processing";
import { createProjectCompany } from "@tests/helpers/project";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  getInventoryReconciliationEligibility,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  closeJob as closeJobOperation,
  completeJob as completeJobOperation,
  reopenJob
} from "~/modules/production/production.server";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

async function setStandardCost(f: Company, standardCost: number) {
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "Standard", standardCost })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute()
  );
}

/** Ships `qty` units of `itemId` on a new sales order and posts the shipment. */
async function shipUnits(
  f: Company,
  { key, itemId, qty }: { key: string; itemId: string; qty: number }
): Promise<string> {
  const salesOrderId = `${f.prefix}-so-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: `SO-${key}`,
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId,
        saleQuantity: qty,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  return shipment.id;
}

/** Read-only diagnostic: differences between Job Receipt physical quantities
 *  and original Output Direct Cost layer quantities through `asOfDate`. */
async function outputCoverageGaps(
  f: Pick<Company, "db" | "companyId">,
  asOfDate: string
) {
  const { rows } = await sql<{
    documentId: string;
    itemId: string;
    projectId: string | null;
    units: number;
    covered: number;
    gap: number;
  }>`
    WITH movement AS (
      SELECT "companyId", "documentId", "itemId", "projectId", quantity AS units, 0::numeric AS covered
      FROM "itemLedger"
      WHERE "companyId" = ${f.companyId}
        AND "documentType" = 'Job Receipt'
        AND "postingDate" <= ${asOfDate}::date
      UNION ALL
      SELECT "companyId", "documentId", "itemId", "projectId", 0::numeric, quantity
      FROM "costLedger"
      WHERE "companyId" = ${f.companyId}
        AND "documentType" = 'Job Receipt'
        AND "itemLedgerType" = 'Output'
        AND "costLedgerType" = 'Direct Cost'
        AND NOT adjustment
        AND "postingDate" <= ${asOfDate}::date
    )
    SELECT "documentId", "itemId", "projectId",
           SUM(units) AS units, SUM(covered) AS covered, SUM(units - covered) AS gap
    FROM movement
    GROUP BY "companyId", "documentId", "itemId", "projectId"
    HAVING SUM(units - covered) <> 0
  `.execute(f.db);
  return rows;
}

/** Unbalanced posted journals in the company (tolerance 0.001). */
async function unbalancedPostedJournals(f: Company) {
  const { rows } = await sql<{ exceptions: number }>`
    SELECT COUNT(*)::int AS exceptions
    FROM "journalEntries" j
    WHERE j."companyId" = ${f.companyId}
      AND j.status = 'Posted'
      AND ABS(j."totalDebits" - j."totalCredits") > 0.001
  `.execute(f.db);
  return rows[0]!.exceptions;
}

async function glBalances(f: Company) {
  const rows = await f.db
    .selectFrom("journalLine")
    .select(["accountId", (eb) => eb.fn.sum<number>("amount").as("balance")])
    .where("companyId", "=", f.companyId)
    .groupBy("accountId")
    .execute();
  const byAccount = new Map(
    rows.map((row) => [row.accountId, Number(row.balance ?? 0)])
  );
  return {
    fg: byAccount.get(f.account("finished-goods")) ?? 0,
    cogs: byAccount.get(f.account("cogs")) ?? 0,
    wip: byAccount.get(f.account("wip")) ?? 0,
    variance: byAccount.get(f.account("filler")) ?? 0
  };
}

async function itemValuation(f: Company, itemId = f.assemblyId) {
  const { rows } = await sql<{ qty: number; stock: number }>`
    SELECT COALESCE(SUM("quantityOnHand"), 0) AS qty,
           COALESCE(SUM("totalValue"), 0) AS stock
    FROM get_inventory_valuation(${f.companyId})
    WHERE "itemId" = ${itemId}
  `.execute(f.db);
  return {
    qty: Number(rows[0]!.qty),
    stock: Number(rows[0]!.stock)
  };
}

test.for([
  { method: "FIFO", output: 40, variance: 0 },
  { method: "Standard", output: 36, variance: 4 }
] as const)(
  "$method charges each receipt for its own backflush before the first shipment",
  async ({ method, output, variance }, { company: f }) => {
    await stampCutover(f);
    await stockPart(f, 8);
    const job = await createJob(f, "backflush", 4);
    if (method === "Standard") await setStandardCost(f, 18);
    await f.db
      .updateTable("jobMaterial")
      .set({ estimatedQuantity: 8 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", job.materialId)
      .execute();

    // Each pair consumes four $10 parts. The second pair has no costs yet.
    await completeJobSql(f, job.jobId, 2);
    const layer = { quantity: 2, cost: output };
    expect((await finishedGoods(f, job.jobId)).layers).toEqual([layer]);
    expect(await glBalances(f)).toEqual({
      fg: output,
      cogs: 0,
      wip: 0,
      variance
    });
    await shipUnits(f, { key: "first-pair", itemId: f.assemblyId, qty: 2 });
    expect(await glBalances(f)).toEqual({
      fg: 0,
      cogs: output,
      wip: 0,
      variance
    });

    await completeJobSql(f, job.jobId, 4);
    expect((await finishedGoods(f, job.jobId)).layers).toEqual([layer, layer]);
    expect(await glBalances(f)).toEqual({
      fg: output,
      cogs: output,
      wip: 0,
      variance: variance * 2
    });
    expect(await unbalancedPostedJournals(f)).toBe(0);
  }
);

test.for([
  { keepMaterial: false, output: 50 },
  { keepMaterial: true, output: 60 }
])(
  "partial FIFO receipts prorate outside processing only (backflush: $keepMaterial)",
  async ({ keepMaterial, output }, { company: f }) => {
    await stampCutover(f);
    if (keepMaterial) await stockPart(f, 2);
    const order = await outsideProcessingOrder(f, {
      thenInHouse: true,
      unitPrice: 10,
      keepMaterial
    });
    await receive(f, order.purchaseOrderId, 10);
    expect(await wipAccount(f)).toBe(100);

    // Five units take half the supplier charge and one $10 part when required.
    await completeJobSql(f, order.jobId, 5);
    expect((await jobReceived(f, order.jobId)).received).toBe(5);
    expect(await wipAccount(f)).toBe(50);
    expect(await finishedGoods(f, order.jobId)).toEqual({
      journal: [
        [f.account("finished-goods"), output],
        [f.account("wip"), -output]
      ],
      layers: [{ quantity: 5, cost: output }]
    });
    expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
    expect(await unbalancedPostedJournals(f)).toBe(0);
  }
);

test("D7: two cumulative FIFO completions cover all 10 units and reconcile COGS and FG to zero after sale", async ({
  company: f,
  db
}) => {
  await stampCutover(f);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, order.purchaseOrderId, 10);
  const ctx = operationContext(f, getTestServiceRoleClient(), USER);

  // First completion: 5 of 10 -> $50 absorbed, $50 left in WIP, unitCost = $10.
  const first = (
    await completeJobOperation(ctx, {
      jobId: order.jobId,
      quantityComplete: 5,
      locationId: f.locationId
    })
  ).unwrap();
  expect(first.warning).toBeNull();
  expect(await wipAccount(f)).toBe(50);

  // Second cumulative completion: 10 of 10 -> remaining $50 absorbed, WIP = $0.
  const second = (
    await completeJobOperation(ctx, {
      jobId: order.jobId,
      quantityComplete: 10,
      locationId: f.locationId
    })
  ).unwrap();
  expect(second.warning).toBeNull();
  expect(await wipAccount(f)).toBe(0);

  // All 10 units are covered by Output Direct Cost layers summing to $100.
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
  const fgState = await finishedGoods(f, order.jobId);
  expect(fgState.layers).toEqual([
    { quantity: 5, cost: 50 },
    { quantity: 5, cost: 50 }
  ]);
  expect(await itemValuation(f)).toEqual({ qty: 10, stock: 100 });
  const itemCost = await db
    .selectFrom("itemCost")
    .select("unitCost")
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.assemblyId)
    .executeTakeFirstOrThrow();
  expect(Number(itemCost.unitCost)).toBe(10);

  // Ship all 10 units: COGS = $100, FG = $0, valuation = $0.
  await shipUnits(f, { key: "all-10", itemId: f.assemblyId, qty: 10 });
  expect(await glBalances(f)).toEqual({
    fg: 0,
    cogs: 100,
    wip: 0,
    variance: 0
  });
  expect(await itemValuation(f)).toEqual({ qty: 0, stock: 0 });
  expect(await unbalancedPostedJournals(f)).toBe(0);
});

test("explicit partial completion keeps job and operations open; explicit final short yield leaves no phantom WIP", async ({
  company: f,
  db
}) => {
  await stampCutover(f);
  const ctx = operationContext(f, getTestServiceRoleClient(), USER);

  // Job 1: explicit partial keeps status In Progress, completedDate null,
  // and operations open; repeating the same cumulative quantity is idempotent.
  const partialOrder = await outsideProcessingOrder(f, {
    key: "partial-mode",
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, partialOrder.purchaseOrderId, 10);

  expect(
    (
      await completeJobOperation(ctx, {
        jobId: partialOrder.jobId,
        quantityComplete: 5,
        locationId: f.locationId,
        completionMode: "partial"
      })
    ).unwrap().warning
  ).toBeNull();

  const partialJob = await db
    .selectFrom("job")
    .select(["status", "completedDate", "quantityReceivedToInventory"])
    .where("id", "=", partialOrder.jobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(partialJob).toEqual({
    status: "In Progress",
    completedDate: null,
    quantityReceivedToInventory: 5
  });
  const secondOp = await db
    .selectFrom("jobOperation")
    .select(["status", "quantityComplete"])
    .where("jobId", "=", partialOrder.jobId)
    .where("order", "=", 2)
    .executeTakeFirstOrThrow();
  expect(secondOp.status).not.toBe("Done");
  expect(await wipAccount(f)).toBe(50);

  // Repeating cumulative quantity 5 in partial mode is a no-op.
  expect(
    (
      await completeJobOperation(ctx, {
        jobId: partialOrder.jobId,
        quantityComplete: 5,
        locationId: f.locationId,
        completionMode: "partial"
      })
    ).unwrap().warning
  ).toBeNull();
  expect(await wipAccount(f)).toBe(50);

  // Partial mode at planned quantity (10 of 10) is refused cleanly.
  const invalidPartial = await completeJobOperation(ctx, {
    jobId: partialOrder.jobId,
    quantityComplete: 10,
    locationId: f.locationId,
    completionMode: "partial"
  });
  expect(invalidPartial).toBeRefused({
    category: "rule",
    message: expect.stringMatching(
      /Partial receipt requires cumulative quantity/
    )
  });

  const noOutput = await completeJobOperation(ctx, {
    jobId: partialOrder.jobId,
    quantityComplete: 5,
    locationId: f.locationId,
    completionMode: "final"
  });
  expect(noOutput).toBeRefused({
    category: "rule",
    message: expect.stringMatching(/remaining WIP/i)
  });
  expect(await jobReceived(f, partialOrder.jobId)).toEqual({
    status: "In Progress",
    received: 5
  });
  expect(await wipAccount(f)).toBe(50);

  // Finalize remaining 5 with explicit final mode.
  expect(
    (
      await completeJobOperation(ctx, {
        jobId: partialOrder.jobId,
        quantityComplete: 10,
        locationId: f.locationId,
        completionMode: "final"
      })
    ).unwrap().warning
  ).toBeNull();
  expect(await jobReceived(f, partialOrder.jobId)).toEqual({
    status: "Completed",
    received: 10
  });
  expect(await wipAccount(f)).toBe(0);

  // Job 2: explicit final short yield (5 good units of 10 planned) settles all
  // $100 normal WIP onto those 5 units without leaving phantom WIP.
  const shortOrder = await outsideProcessingOrder(f, {
    key: "short-final",
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, shortOrder.purchaseOrderId, 10);
  expect(
    (
      await completeJobOperation(ctx, {
        jobId: shortOrder.jobId,
        quantityComplete: 5,
        locationId: f.locationId,
        completionMode: "final"
      })
    ).unwrap().warning
  ).toBeNull();
  expect(await jobReceived(f, shortOrder.jobId)).toEqual({
    status: "Completed",
    received: 5
  });
  expect(await wipAccount(f)).toBe(0);
  expect(await finishedGoods(f, shortOrder.jobId)).toEqual({
    journal: [
      [f.account("finished-goods"), 100],
      [f.account("wip"), -100]
    ],
    layers: [{ quantity: 5, cost: 100 }]
  });
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
});

test.for([
  { unitPrice: 8, expectedVariance: -20 },
  { unitPrice: 10, expectedVariance: 0 },
  { unitPrice: 12, expectedVariance: 20 }
])(
  "a standard of 10 and actual cost of $unitPrice reconcile the receipt and both shipments",
  async ({ unitPrice, expectedVariance }, { company: f }) => {
    await stampCutover(f);
    await setStandardCost(f, 10);
    const order = await outsideProcessingOrder(f, {
      thenInHouse: true,
      unitPrice
    });
    await receive(f, order.purchaseOrderId, 10);
    expect(await wipAccount(f)).toBe(10 * unitPrice);

    const ctx = operationContext(f, getTestServiceRoleClient(), USER);
    expect(
      (
        await completeJobOperation(ctx, {
          jobId: order.jobId,
          quantityComplete: 10,
          locationId: f.locationId
        })
      ).unwrap().warning
    ).toBeNull();

    // At receipt: FG = $100 (standard), WIP = $0, signed variance = actual - $100,
    // costLedger Output layer = 10 @ $100.
    expect((await finishedGoods(f, order.jobId)).layers).toEqual([
      { quantity: 10, cost: 100 }
    ]);
    expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
    expect(await glBalances(f)).toEqual({
      fg: 100,
      cogs: 0,
      wip: 0,
      variance: expectedVariance
    });
    expect(await itemValuation(f)).toEqual({ qty: 10, stock: 100 });

    // Close job: WIP is already 0, so no duplicate variance journal is posted.
    expect(
      (await closeJobOperation(ctx, { jobId: order.jobId })).unwrap()
    ).toEqual({
      jobId: order.jobId,
      status: "Closed",
      warning: null
    });
    expect((await jobReceived(f, order.jobId)).status).toBe("Closed");
    expect(await glBalances(f)).toEqual({
      fg: 100,
      cogs: 0,
      wip: 0,
      variance: expectedVariance
    });

    // Ship 4 units: FG = $60 (matches valuation $60), COGS = $40.
    await shipUnits(f, { key: "first-4", itemId: f.assemblyId, qty: 4 });
    expect(await itemValuation(f)).toEqual({ qty: 6, stock: 60 });
    expect(await glBalances(f)).toEqual({
      fg: 60,
      cogs: 40,
      wip: 0,
      variance: expectedVariance
    });

    // Ship remaining 6 units: FG = $0, valuation = $0, COGS = $100, variance preserved.
    await shipUnits(f, { key: "last-6", itemId: f.assemblyId, qty: 6 });
    expect(await itemValuation(f)).toEqual({ qty: 0, stock: 0 });
    expect(await glBalances(f)).toEqual({
      fg: 0,
      cogs: 100,
      wip: 0,
      variance: expectedVariance
    });
    expect(await unbalancedPostedJournals(f)).toBe(0);
  }
);

test("M4 + partial receipts: standard cost allocates WIP and variance cleanly across 5 then 10", async ({
  company: f
}) => {
  await stampCutover(f);
  await setStandardCost(f, 10);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 12
  });
  await receive(f, order.purchaseOrderId, 10);
  const ctx = operationContext(f, getTestServiceRoleClient(), USER);

  // Partial receipt of 5: FG +$50, WIP -$60 (leaving $60), Variance +$10.
  expect(
    (
      await completeJobOperation(ctx, {
        jobId: order.jobId,
        quantityComplete: 5,
        locationId: f.locationId,
        completionMode: "partial"
      })
    ).unwrap().warning
  ).toBeNull();
  expect(await glBalances(f)).toEqual({
    fg: 50,
    cogs: 0,
    wip: 60,
    variance: 10
  });

  // Final receipt to 10: FG +$50 ($100 total), WIP -$60 ($0 left), Variance +$10 ($20 total).
  expect(
    (
      await completeJobOperation(ctx, {
        jobId: order.jobId,
        quantityComplete: 10,
        locationId: f.locationId,
        completionMode: "final"
      })
    ).unwrap().warning
  ).toBeNull();
  expect(await glBalances(f)).toEqual({
    fg: 100,
    cogs: 0,
    wip: 0,
    variance: 20
  });
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);

  await shipUnits(f, { key: "std-all", itemId: f.assemblyId, qty: 10 });
  expect(await glBalances(f)).toEqual({
    fg: 0,
    cogs: 100,
    wip: 0,
    variance: 20
  });
  expect(await unbalancedPostedJournals(f)).toBe(0);
});

test("C2: full FIFO completion at $120 reconciles WIP, finished goods and COGS after 4-unit shipment", async ({
  company: f
}) => {
  await stampCutover(f);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 12
  });
  await receive(f, order.purchaseOrderId, 10);
  expect(await wipAccount(f)).toBe(120);

  await completeJobSql(f, order.jobId);
  const ctx = operationContext(f, getTestServiceRoleClient(), USER);
  expect(
    (await closeJobOperation(ctx, { jobId: order.jobId })).unwrap()
  ).toEqual({
    jobId: order.jobId,
    status: "Closed",
    warning: null
  });
  await shipUnits(f, { key: "c2-4", itemId: f.assemblyId, qty: 4 });

  expect(await itemValuation(f)).toEqual({ qty: 6, stock: 72 });
  expect(await glBalances(f)).toEqual({
    fg: 72,
    cogs: 48,
    wip: 0,
    variance: 0
  });
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
});

test("legitimate zero-cost FIFO receipt writes an explicit zero-cost layer and leaves FG and COGS at zero", async ({
  company: f
}) => {
  await stampCutover(f);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 25 })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute()
  );
  const job = await createJob(f, "zero-cost", 5);
  // Remove material so the job legitimately incurs $0 WIP.
  await f.db
    .deleteFrom("jobMaterial")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();

  await completeJobSql(f, job.jobId, 5);

  expect(await finishedGoods(f, job.jobId)).toEqual({
    journal: [],
    layers: [{ quantity: 5, cost: 0 }]
  });
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
  expect(await itemValuation(f)).toEqual({ qty: 5, stock: 0 });

  // Shipping all 5 units relieves the explicit $0 layer instead of falling back to unitCost ($25).
  await shipUnits(f, { key: "zero-ship", itemId: f.assemblyId, qty: 5 });
  expect(await glBalances(f)).toEqual({
    fg: 0,
    cogs: 0,
    wip: 0,
    variance: 0
  });
  expect(await itemValuation(f)).toEqual({ qty: 0, stock: 0 });
});

test("a missing layer for posted inventory still blocks the next receipt", async ({
  company: f
}) => {
  await stampCutover(f);
  const { jobId, purchaseOrderId } = await outsideProcessingOrder(f, {
    key: "missing-layer",
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, purchaseOrderId, 10);
  const ctx = operationContext(f, getTestServiceRoleClient(), USER);
  const input = { jobId, locationId: f.locationId };
  (
    await completeJobOperation(ctx, {
      ...input,
      quantityComplete: 5,
      completionMode: "partial"
    })
  ).unwrap();
  await f.db
    .deleteFrom("costLedger")
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", jobId)
    .where("documentType", "=", "Job Receipt")
    .where("cost", ">", 0)
    .execute();

  const result = await completeJobOperation(ctx, {
    ...input,
    quantityComplete: 10,
    completionMode: "final"
  });
  expect(result).toBeRefused({
    category: "rule",
    message: expect.stringMatching(/quantity coverage mismatch/i)
  });
  expect(await jobReceived(f, jobId)).toEqual({
    status: "In Progress",
    received: 5
  });
  expect(await wipAccount(f)).toBe(50);
});

test("a legacy zero-WIP receipt without an output layer can be completed after upgrade", async ({
  company: f
}) => {
  await stampCutover(f);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 25 })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute()
  );
  const job = await createJob(f, "zero-cost", 5);
  // Remove material so the job legitimately incurs $0 WIP.
  await f.db
    .deleteFrom("jobMaterial")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();

  await completeJobSql(f, job.jobId, 2);
  await f.db
    .deleteFrom("costLedger")
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", job.jobId)
    .where("documentType", "=", "Job Receipt")
    .where("cost", "=", 0)
    .execute();
  expect((await finishedGoods(f, job.jobId)).layers).toEqual([]);
  const ctx = operationContext(f, getTestServiceRoleClient(), USER);
  (await reopenJob(ctx, { jobId: job.jobId })).unwrap();
  (
    await completeJobOperation(ctx, {
      jobId: job.jobId,
      quantityComplete: 5,
      locationId: f.locationId,
      completionMode: "final"
    })
  ).unwrap();
  expect(await jobReceived(f, job.jobId)).toEqual({
    status: "Completed",
    received: 5
  });
  expect(await itemValuation(f)).toEqual({ qty: 5, stock: 0 });
  expect((await finishedGoods(f, job.jobId)).layers).toEqual([
    { quantity: 3, cost: 0 }
  ]);
  expect(await outputCoverageGaps(f, f.periodEnd)).toMatchObject([
    { units: 5, covered: 3, gap: 2 }
  ]);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, order.purchaseOrderId, 10);
  (
    await completeJobOperation(ctx, {
      jobId: order.jobId,
      locationId: f.locationId,
      quantityComplete: 5,
      completionMode: "partial"
    })
  ).unwrap();
  expect((await glBalances(f)).fg).toBe(50);
  expect(await itemValuation(f)).toEqual({ qty: 10, stock: 50 });
  expect(
    await getInventoryReconciliationEligibility(f.db, f.companyId, f.today)
  ).toMatchObject({ allowed: true });
  await shipUnits(f, { key: "legacy", itemId: f.assemblyId, qty: 5 });
  expect(await glBalances(f)).toMatchObject({ fg: 50, cogs: 0 });
  expect(await itemValuation(f)).toEqual({ qty: 5, stock: 50 });
  await shipUnits(f, { key: "paid", itemId: f.assemblyId, qty: 5 });
  expect(await glBalances(f)).toMatchObject({ fg: 0, cogs: 50 });
});

test("repeating-decimal partial receipts (1, 2, 3 of 3 on $100) carry rounding remainder to final receipt", async ({
  company: f
}) => {
  await stampCutover(f);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, order.purchaseOrderId, 10); // $100 WIP
  await f.db
    .updateTable("job")
    .set({ quantity: 3 })
    .where("id", "=", order.jobId)
    .where("companyId", "=", f.companyId)
    .execute();

  await completeJobSql(f, order.jobId, 1);
  await completeJobSql(f, order.jobId, 2);
  await completeJobSql(f, order.jobId, 3);

  const fgState = await finishedGoods(f, order.jobId);
  expect(fgState.layers).toEqual([
    { quantity: 1, cost: 33.33333 },
    { quantity: 1, cost: 33.33334 },
    { quantity: 1, cost: 33.33333 }
  ]);
  expect(await wipAccount(f)).toBe(0);
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
  await shipUnits(f, { key: "round-3", itemId: f.assemblyId, qty: 3 });
  expect(await glBalances(f)).toEqual({
    fg: 0,
    cogs: 100,
    wip: 0,
    variance: 0
  });
});

test("two concurrent completions serialize under the job lock with zero duplicate receipts or layers", async ({
  company: f,
  connect
}) => {
  await stampCutover(f);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, order.purchaseOrderId, 10);

  const connA = await connect();
  const connB = await connect();

  // Case 1: two concurrent identical partial completions (5 and 5) — both
  // serialize cleanly, receiving exactly 5 units and leaving $50 in WIP.
  await Promise.all([
    sql`
      SELECT complete_job_to_inventory(
        ${order.jobId}, 5, NULL, ${f.locationId}, ${f.companyId}, ${USER}
      )
    `.execute(connA),
    sql`
      SELECT complete_job_to_inventory(
        ${order.jobId}, 5, NULL, ${f.locationId}, ${f.companyId}, ${USER}
      )
    `.execute(connB)
  ]);

  expect(await jobReceived(f, order.jobId)).toEqual({
    status: "Completed",
    received: 5
  });
  expect(await wipAccount(f)).toBe(50);
  expect(await finishedGoods(f, order.jobId)).toEqual({
    journal: [
      [f.account("finished-goods"), 50],
      [f.account("wip"), -50]
    ],
    layers: [{ quantity: 5, cost: 50 }]
  });

  // Case 2: concurrent partial (7) and final (10) completions — if 7 runs
  // first both succeed; if 10 runs first 7 is refused for lowering below 10.
  const settled = await Promise.allSettled([
    sql`
      SELECT complete_job_to_inventory(
        ${order.jobId}, 7, NULL, ${f.locationId}, ${f.companyId}, ${USER}
      )
    `.execute(connA),
    sql`
      SELECT complete_job_to_inventory(
        ${order.jobId}, 10, NULL, ${f.locationId}, ${f.companyId}, ${USER}
      )
    `.execute(connB)
  ]);
  expect(settled[1]!.status).toBe("fulfilled");
  if (settled[0]!.status === "rejected") {
    expect(String(settled[0]!.reason)).toMatch(
      /cannot be lower than the 10 already received/
    );
  }

  // Regardless of lock serialization order: cumulative receipt = 10, WIP = 0,
  // layers sum to 10 @ $100, and zero uncovered units.
  const state = await jobReceived(f, order.jobId);
  expect(state).toEqual({ status: "Completed", received: 10 });
  expect(await wipAccount(f)).toBe(0);
  const fgState = await finishedGoods(f, order.jobId);
  expect(fgState.layers.reduce((sum, l) => sum + Number(l.quantity), 0)).toBe(
    10
  );
  expect(fgState.layers.reduce((sum, l) => sum + Number(l.cost), 0)).toBe(100);
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
});

test("a failure after physical movement rolls back itemLedger, costLedger, job status and journals atomically", async ({
  company: f
}) => {
  await stampCutover(f);
  await setStandardCost(f, -5);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, order.purchaseOrderId, 10);

  // Negative standard cost fails AFTER itemLedger insert would have executed;
  // Postgres must roll back the entire receipt transaction.
  await expect(completeJobSql(f, order.jobId, 10)).rejects.toThrow(
    /non-negative standard cost/
  );

  expect(await jobReceived(f, order.jobId)).toEqual({
    status: "In Progress",
    received: 0
  });
  expect(await finishedGoods(f, order.jobId)).toEqual({
    journal: [],
    layers: []
  });
  expect(await wipAccount(f)).toBe(100);
  expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
});

test("project-striped standard-cost output splits standard layers cleanly with remainder on the final stripe", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const { locationId } = await f.addStockedItem("raw", {
    quantity: 20,
    unitCost: 10
  });
  const group = await f.addPlanningGroup({
    locationId,
    members: [
      { key: "p1", identifier: "P1" },
      { key: "p2", identifier: "P2" }
    ]
  });
  const job = await f.addConsumeToProjectJob("stripe-std", {
    locationId,
    materialItemId: `${f.prefix}-item-raw`,
    quantityPerParent: 2,
    jobQuantity: 3,
    consumeToProject: false
  });
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "Standard", standardCost: 33.33333 })
      .where("itemId", "=", job.finishedItemId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .updateTable("job")
      .set({ planningGroupId: group.planningGroupId })
      .where("id", "=", job.jobId)
      .execute();
  });
  await f.addPeg({
    planningGroupId: group.planningGroupId,
    itemId: job.finishedItemId,
    locationId,
    supplyType: "Job",
    supplyId: job.jobId,
    projectId: group.projectIds.p1!,
    quantity: 2,
    needDate: "2026-11-01"
  });
  await f.addPeg({
    planningGroupId: group.planningGroupId,
    itemId: job.finishedItemId,
    locationId,
    supplyType: "Job",
    supplyId: job.jobId,
    projectId: group.projectIds.p2!,
    quantity: 1,
    needDate: "2026-11-02"
  });

  await sql`
    SELECT complete_job_to_inventory(
      ${job.jobId}, 3, NULL, ${locationId}, ${f.companyId}, 'system'
    )
  `.execute(db);

  // Material backflushed: 6 * $10 = $60 WIP.
  // Standard output: 3 * 33.33333 = 99.99999 (favorable variance -39.99999).
  const layers = await db
    .selectFrom("costLedger")
    .select(["projectId", "quantity", "cost"])
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", job.jobId)
    .orderBy("quantity", "desc")
    .execute();
  expect(
    layers.map((l) => [l.projectId, Number(l.quantity), Number(l.cost)])
  ).toEqual([
    [group.projectIds.p1, 2, 66.66666],
    [group.projectIds.p2, 1, 33.33333]
  ]);
  expect(await outputCoverageGaps(f, "2099-12-31")).toEqual([]);
});

test.for([
  { units: 5, output: 50, loss: 50 },
  { units: 8, output: 80, loss: 20 }
])(
  "closing after $units of ten units moves the shortfall to variance",
  async ({ units, output, loss }, { company: f }) => {
    await stampCutover(f);
    const order = await outsideProcessingOrder(f, {
      thenInHouse: true,
      unitPrice: 10
    });
    await receive(f, order.purchaseOrderId, 10);

    // A short receipt without the final override keeps lost units' costs in WIP.
    await completeJobSql(f, order.jobId, units);
    expect(await finishedGoods(f, order.jobId)).toEqual({
      journal: [
        [f.account("finished-goods"), output],
        [f.account("wip"), -output]
      ],
      layers: [{ quantity: units, cost: output }]
    });
    expect(await wipAccount(f)).toBe(loss);

    const ctx = operationContext(f, getTestServiceRoleClient(), USER);
    expect(
      (await closeJobOperation(ctx, { jobId: order.jobId })).unwrap()
    ).toEqual({
      jobId: order.jobId,
      status: "Closed",
      warning: null
    });
    expect(await glBalances(f)).toEqual({
      fg: output,
      cogs: 0,
      wip: 0,
      variance: loss
    });
    expect(await outputCoverageGaps(f, f.periodEnd)).toEqual([]);
  }
);
