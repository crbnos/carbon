// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The supplier's cost of an outside processing order is the job's cost: it
// reaches finished goods at completion, the asset at attachment, or the
// variance at close.

import { unwrap, seedBatch } from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import {
  allTenAtFifty,
  assetUnderConstruction,
  completeJob,
  finishedGoods,
  outsideProcessingOrder,
  receive,
  wipAccount
} from "@tests/helpers/outside-processing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postAssetTransfer } from "~/modules/accounting/accounting.service";
import { closeJob } from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";

test("a job's cost takes only its own outside processing receipts", async ({
  company,
  db
}) => {
  // Two jobs, each with our own operation still open: 50 and 30 in WIP.
  const first = await outsideProcessingOrder(company, {
    key: "first",
    thenInHouse: true
  });
  const second = await outsideProcessingOrder(company, {
    key: "second",
    unitPrice: 3,
    thenInHouse: true
  });
  await receive(company, first.purchaseOrderId, 10);
  await receive(company, second.purchaseOrderId, 10);

  const jobWip = async (jobId: string) => {
    const { rows } = await sql<{ balance: number }>`
          SELECT job_wip_balance(${jobId}, ${company.companyId}) AS balance
        `.execute(db);
    return rows[0]!.balance;
  };
  expect(await jobWip(first.jobId)).toBe(50);
  expect(await jobWip(second.jobId)).toBe(30);

  await completeJob(company, first.jobId);

  expect(await finishedGoods(company, first.jobId)).toEqual(
    allTenAtFifty(company)
  );
  // The second job's 30 is still in WIP.
  expect(await wipAccount(company)).toBe(30);
});

test("closing a job writes off an outside processing receipt posted after it completed", async ({
  company,
  db
}) => {
  const order = await outsideProcessingOrder(company);

  // Completed before the supplier's parts were received: nothing to cost.
  await completeJob(company, order.jobId);
  await receive(company, order.purchaseOrderId, 10);
  expect(await wipAccount(company)).toBe(50);

  await closeJob(company.service, { jobId: order.jobId });

  const variance = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Close")
    .where("documentId", "=", order.jobId)
    .orderBy("amount", "desc")
    .execute();
  expect(variance.map((line) => [line.accountId, line.amount])).toEqual([
    [company.account("filler"), 50],
    [company.account("wip"), -50]
  ]);
  expect(await wipAccount(company)).toBe(0);
});

test("attaching a job to an asset under construction sweeps its outside processing cost", async ({
  company,
  db
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  const assetId = await assetUnderConstruction(company);
  await receive(company, order.purchaseOrderId, 10);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-asset-transfer",
      { type: "attachJob", fixedAssetId: assetId, jobId: order.jobId },
      postAssetTransfer
    )
  );

  const asset = await db
    .selectFrom("fixedAsset")
    .select("acquisitionCost")
    .where("id", "=", assetId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(asset.acquisitionCost).toBe(50);
  expect(await wipAccount(company)).toBe(0);
});

test("a negative outside processing receipt takes its cost back out of the job", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company);

  await receive(company, order.purchaseOrderId, 4);
  expect(await wipAccount(company)).toBe(20);
  // The 4 go back to the supplier: the job holds no cost again.
  await receive(company, order.purchaseOrderId, -4);
  expect(await wipAccount(company)).toBe(0);

  // All 10 then come in: finished goods carry 50, not 50 plus the 20.
  await receive(company, order.purchaseOrderId, 10);
  expect(await finishedGoods(company, order.jobId)).toEqual(
    allTenAtFifty(company)
  );
  expect(await wipAccount(company)).toBe(0);
});

test("a receipt is still the job's cost after its operation is deleted", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  await receive(company, order.purchaseOrderId, 10);
  // What the operation's delete leaves (ON DELETE SET NULL): the line
  // keeps its job and loses its operation.
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseOrderLine")
      .set({ jobOperationId: null })
      .where("purchaseOrderId", "=", order.purchaseOrderId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  await completeJob(company, order.jobId);

  expect(await finishedGoods(company, order.jobId)).toEqual(
    allTenAtFifty(company)
  );
  expect(await wipAccount(company)).toBe(0);
});

test("a receipt returned after a partial completion stays in WIP when the job completes", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  await receive(company, order.purchaseOrderId, 6);
  // 5 of 10 planned units completed: proportional WIP relief moves 5/10 of the
  // 30 (15) to finished goods and keeps 15 in WIP for the remaining 5 units.
  await completeJob(company, order.jobId, 5);
  expect(await finishedGoods(company, order.jobId)).toEqual({
    journal: [
      [company.account("finished-goods"), 15],
      [company.account("wip"), -15]
    ],
    layers: [{ quantity: 5, cost: 15 }]
  });
  expect(await wipAccount(company)).toBe(15);

  // 4 go back to the supplier (-20): WIP is 5 below zero.
  await receive(company, order.purchaseOrderId, -4);
  expect(await wipAccount(company)).toBe(-5);

  await completeJob(company, order.jobId);

  // The negative WIP stays in WIP for close (no negative finished-goods journal),
  // while the last 5 units get an explicit zero-cost layer so every physical unit
  // is covered by a cost layer.
  expect(await finishedGoods(company, order.jobId)).toEqual({
    journal: [
      [company.account("finished-goods"), 15],
      [company.account("wip"), -15]
    ],
    layers: [
      { quantity: 5, cost: 15 },
      { quantity: 5, cost: 0 }
    ]
  });
  expect(await wipAccount(company)).toBe(-5);

  // Closing the job settles the remaining negative WIP to zero.
  await closeJob(company.service, { jobId: order.jobId });
  expect(await wipAccount(company)).toBe(0);
});

test("a job's material and its outside processing both reach finished goods", async ({
  company
}) => {
  // The job's 2 parts at 10 backflush at completion: 20 of its own.
  await stockPart(company, 2);
  const order = await outsideProcessingOrder(company, { keepMaterial: true });

  await receive(company, order.purchaseOrderId, 10);

  expect(await finishedGoods(company, order.jobId)).toEqual({
    journal: [
      [company.account("finished-goods"), 70],
      [company.account("wip"), -70]
    ],
    layers: [{ quantity: 10, cost: 70 }]
  });
  expect(await wipAccount(company)).toBe(0);
});
