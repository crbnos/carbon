// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Batch and serial stock leaves by number. A quantity-only issue of such an
// item counted it as issued and moved no stock. A job material line copied
// before its item became tracked still says untracked, so the item's own
// tracking type decides.

import {
  createCompany,
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { postWhileWriteHeld } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { issueMaterial as issue } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

describe("a quantity-only issue of a batch item", () => {
  let f: Company;
  let batchItemId: string;
  let dispatchId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    batchItemId = `${f.prefix}-batch`;
    dispatchId = `${f.prefix}-dispatch`;
    await seedBatch(f, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: batchItemId,
          readableId: `${f.prefix}-BATCH`,
          name: "Batch part",
          type: "Part",
          itemTrackingType: "Batch",
          unitOfMeasureCode: "EA",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod: "FIFO", unitCost: 10 })
        .where("itemId", "=", batchItemId)
        .where("companyId", "=", f.companyId)
        .execute();
      // Stock from before the item was batch tracked.
      await trx
        .insertInto("itemLedger")
        .values({
          entryType: "Positive Adjmt.",
          itemId: batchItemId,
          locationId: f.locationId,
          quantity: 20,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("maintenanceDispatch")
        .values({
          id: dispatchId,
          maintenanceDispatchId: "MD-1",
          status: "Open",
          source: "Reactive",
          severity: "Support Required",
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    });
  });

  /** A job whose one material line is the batch item, saying untracked. */
  async function jobWithBatchLine(key: string) {
    const job = await createJob(f, key);
    await f.db
      .updateTable("jobMaterial")
      .set({ itemId: batchItemId, description: "Batch part" })
      .where("id", "=", job.materialId)
      .where("companyId", "=", f.companyId)
      .execute();
    return job;
  }

  async function quantityIssued(materialId: string) {
    const row = await f.db
      .selectFrom("jobMaterial")
      .select("quantityIssued")
      .where("id", "=", materialId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    return Number(row.quantityIssued);
  }

  async function ledger() {
    const rows = await f.db
      .selectFrom("itemLedger")
      .select(["entryType", "quantity"])
      .where("itemId", "=", batchItemId)
      .where("companyId", "=", f.companyId)
      .execute();
    return rows.map((row) => [row.entryType, Number(row.quantity)]);
  }

  const refusal = () =>
    `${f.prefix}-BATCH is batch-tracked: issue it by batch number`;

  for (const [name, requestItem] of [
    ["names the batch item", () => batchItemId],
    // The request's item is not the line's: the line's own item decides.
    ["names another item for the batch item's line", () => f.partId]
  ] as const) {
    test(`a job material issue that ${name} is refused`, async () => {
      const job = await jobWithBatchLine(name.replaceAll(" ", "-"));

      const result = await invokePosting(
        handlesOf(f.ctx),
        "issue",
        {
          type: "partToOperation",
          id: job.operationId,
          itemId: requestItem(),
          materialId: job.materialId,
          quantity: 2,
          adjustmentType: "Negative Adjmt."
        },
        issue
      );

      expect(result.error?.message).toBe(refusal());
      expect(await quantityIssued(job.materialId)).toBe(0);
      expect(await ledger()).toEqual([["Positive Adjmt.", 20]]);
    });
  }

  // The issue reads the line's item before it locks the line: a Get Method
  // that repoints the line to a batch item in between must not issue it.
  test("a job material issue whose line moves to a batch item meanwhile is refused", async ({
    connect
  }) => {
    const job = await createJob(f, "repointed");
    const result = await postWhileWriteHeld(
      connect,
      (trx) =>
        trx
          .updateTable("jobMaterial")
          .set({ itemId: batchItemId, description: "Batch part" })
          .where("id", "=", job.materialId)
          .where("companyId", "=", f.companyId)
          .execute(),
      (db) =>
        invokePosting(
          handlesOf({ ...f.ctx, db }),
          "issue",
          {
            type: "partToOperation",
            id: job.operationId,
            itemId: f.partId,
            materialId: job.materialId,
            quantity: 1,
            adjustmentType: "Negative Adjmt."
          },
          issue
        )
    );

    expect(result.error?.status).toBe(409);
    expect(await quantityIssued(job.materialId)).toBe(0);
    expect(await ledger()).toEqual([["Positive Adjmt.", 20]]);
  });

  test("a maintenance spare-part issue is refused", async () => {
    const result = await invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "maintenanceDispatchInventory",
        maintenanceDispatchId: dispatchId,
        itemId: batchItemId,
        unitOfMeasureCode: "EA",
        quantity: 1
      },
      issue
    );

    expect(result.error?.message).toBe(refusal());
    const items = await f.db
      .selectFrom("maintenanceDispatchItem")
      .select("id")
      .where("maintenanceDispatchId", "=", dispatchId)
      .where("companyId", "=", f.companyId)
      .execute();
    expect(items).toEqual([]);
  });

  test("an operation backflush leaves the batch line for its numbered issue", async () => {
    const job = await jobWithBatchLine("backflush");

    const result = await invokePosting(
      handlesOf(f.ctx),
      "issue",
      { type: "jobOperation", id: job.operationId, quantity: 1 },
      issue
    );

    expect(result.error).toBeNull();
    expect(await quantityIssued(job.materialId)).toBe(0);
    expect(await ledger()).toEqual([["Positive Adjmt.", 20]]);
  });
});
