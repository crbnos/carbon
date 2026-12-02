// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Average item's unit cost against the live database: a purchase receipt
// averages its cost into the stock on hand, and voiding it takes it out again.

import {
  type Company,
  createJob,
  seed,
  stampCutover,
  USER,
  unwrap
} from "@e2e/helpers/company";
import {
  receiveFromPurchaseOrder,
  shipSalesOrder,
  stockPart
} from "@e2e/helpers/documents";
import { handlesOf } from "@e2e/helpers/handles";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function useAverageCost(company: Company, unitCost: number) {
  await seed(company, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
}

async function unitCostOf(company: Company): Promise<number> {
  const row = await company.db
    .selectFrom("itemCost")
    .select("unitCost")
    .where("itemId", "=", company.partId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return Number(row.unitCost);
}

test("a purchase receipt averages an Average item's cost into the stock on hand, and its void takes it out", async ({
  company
}) => {
  await useAverageCost(company, 10);
  await stockPart(company, 10);

  // 10 on hand at 10, 10 received at 20.
  const receiptId = await receiveFromPurchaseOrder(company, "1", 20);
  expect(await unitCostOf(company)).toBe(15);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "void", receiptId },
      postReceipt
    )
  );
  expect(await unitCostOf(company)).toBe(10);
});

test("a zero-value ordinary job receipt adds its stock quantity to Average", async ({
  company: f
}) => {
  await useAverageCost(f, 40);
  await stockPart(f, 10);
  const job = await createJob(
    { ...f, assemblyId: f.partId, partId: f.assemblyId },
    "no-cost",
    10
  );
  await f.db
    .updateTable("jobMaterial")
    .set({ quantity: 0, estimatedQuantity: 0 })
    .where("companyId", "=", f.companyId)
    .where("id", "=", job.materialId)
    .execute();
  await sql`select complete_job_to_inventory(${job.jobId}, 10::numeric, NULL, ${f.locationId}, ${f.companyId}, ${USER})`.execute(
    f.db
  );
  expect(await unitCostOf(f)).toBe(20);
});

test("a stock sale void restores the Average value of an ordinary untracked part", async ({
  company: f
}) => {
  await stampCutover(f);
  await useAverageCost(f, 40);
  await stockPart(f, 10);
  const shipmentId = await shipSalesOrder(f);
  await receiveFromPurchaseOrder(f, "after", 22);
  // Six remaining at $40 plus ten at $22.
  expect(await unitCostOf(f)).toBe(28.75);
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "void", shipmentId },
      postShipment
    )
  );
  expect(await unitCostOf(f)).toBe(31);
});
