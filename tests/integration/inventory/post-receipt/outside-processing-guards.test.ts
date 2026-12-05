// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What an outside processing order refuses: a receipt for a Closed job, a
// close while it is still to receive, and a job whose cost is its project's.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { createJob, seed, USER } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import {
  assetUnderConstruction,
  completeJob,
  draftReceipt,
  jobReceived,
  outsideProcessingOrder,
  receive,
  wipAccount
} from "@tests/helpers/outside-processing";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { postAssetTransfer } from "~/modules/accounting/accounting.service";
import { postReceipt } from "~/modules/inventory/inventory.service";
import { closeJob } from "~/modules/production/production.server";
import { createPurchaseOrderLine } from "~/modules/purchasing/purchasing.server";
import { invokePosting } from "~/modules/shared/shared.service";

test("a closed job refuses an outside processing receipt", async ({
  company
}) => {
  const order = await outsideProcessingOrder(company);
  await completeJob(company, order.jobId);
  await seed(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Closed" })
      .where("id", "=", order.jobId)
      .where("companyId", "=", company.companyId)
      .execute()
  );

  const receiptId = await draftReceipt(company, order.purchaseOrderId, 10);
  const { error } = await invokePosting(
    handlesOf(company.ctx),
    "post-receipt",
    { type: "post", receiptId },
    postReceipt
  );

  // The close wrote the job's WIP off once; this cost would stay in WIP.
  expect(error?.status).toBe(400);
  expect(await wipAccount(company)).toBe(0);
});

test("a job cannot be closed while its outside processing is still to receive", async ({
  client,
  company
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  const ctx = operationContext(company, client, USER);
  const notCompleted = await closeJob(ctx, { jobId: order.jobId });
  expect(expectRefusal(notCompleted).category).toBe("rule");
  expect((await jobReceived(company, order.jobId)).status).toBe("In Progress");

  await receive(company, order.purchaseOrderId, 6);
  await completeJob(company, order.jobId);

  const refused = await closeJob(ctx, { jobId: order.jobId });
  expect(expectRefusal(refused).category).toBe("rule");
  expect((await jobReceived(company, order.jobId)).status).toBe("Completed");

  // The rest comes in after the completion, so the close writes it off.
  await receive(company, order.purchaseOrderId, 4);
  const closed = await closeJob(ctx, { jobId: order.jobId });
  expect(expectOk(closed)).toEqual({
    jobId: order.jobId,
    status: "Closed",
    warning: null
  });
  expect((await jobReceived(company, order.jobId)).status).toBe("Closed");
  expect(await wipAccount(company)).toBe(0);
});

test("a job that consumes to its project cannot be attached to an asset under construction", async ({
  company,
  db
}) => {
  const order = await outsideProcessingOrder(company, { thenInHouse: true });
  const assetId = await assetUnderConstruction(company);
  await seed(company, async (trx) => {
    const project = await trx
      .insertInto("project")
      .values({
        name: "Contract",
        status: "Released",
        costTreatment: "Expense",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("job")
      .set({ projectId: project.id, consumeToProject: true })
      .where("id", "=", order.jobId)
      .where("companyId", "=", company.companyId)
      .execute();
  });

  const { error } = await invokePosting(
    handlesOf(company.ctx),
    "post-asset-transfer",
    { type: "attachJob", fixedAssetId: assetId, jobId: order.jobId },
    postAssetTransfer
  );

  expect(error?.status).toBe(400);
  const asset = await db
    .selectFrom("fixedAsset")
    .select("acquisitionCost")
    .where("id", "=", assetId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(asset.acquisitionCost).toBe(0);
});

test("a purchase order line sent with only an operation takes the operation's job", async ({
  client,
  company,
  connect,
  db
}) => {
  // The purchase order edit lock holds one connection while the line
  // writes on another.
  const pg = await connect({ maxConnections: 2 });
  const order = await outsideProcessingOrder(company);
  const other = await createJob(company, "other");
  const ctx = operationContext(company, client, USER, pg);

  const line = {
    purchaseOrderId: order.purchaseOrderId,
    purchaseOrderLineType: "Part" as const,
    itemId: company.assemblyId,
    purchaseQuantity: 2,
    supplierUnitPrice: 5,
    exchangeRate: 1,
    conversionFactor: 1,
    inventoryUnitOfMeasureCode: "EA",
    locationId: company.locationId,
    jobOperationId: order.operationId
  };

  // The line keeps the job, so a receipt stays the job's cost after the
  // operation is deleted.
  const created = await createPurchaseOrderLine(ctx, line);
  expectOk(created);
  const saved = await db
    .selectFrom("purchaseOrderLine")
    .select(["jobId", "jobOperationId"])
    .where("purchaseOrderId", "=", order.purchaseOrderId)
    .where("companyId", "=", company.companyId)
    .where("id", "not in", order.lineIds)
    .execute();
  expect(saved).toEqual([
    { jobId: order.jobId, jobOperationId: order.operationId }
  ]);

  // A job that is not the operation's is refused, and nothing is saved.
  const refused = await createPurchaseOrderLine(ctx, {
    ...line,
    jobId: other.jobId
  });
  expect(expectRefusal(refused).category).toBe("validation");
  const lines = await db
    .selectFrom("purchaseOrderLine")
    .select("id")
    .where("purchaseOrderId", "=", order.purchaseOrderId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(lines).toHaveLength(order.lineIds.length + 1);
});
