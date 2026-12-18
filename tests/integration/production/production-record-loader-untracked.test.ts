// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The materials of a job's Production Record that no lot carries: untracked
// stock issued and returned through partToOperation, picks, substitutions and
// issued quantities, read by the real loader whatever the item's tracking is now.

import {
  type Company,
  createCompany,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { seedLot } from "@tests/helpers/lot-stock";
import {
  addNextOperation,
  createBin,
  createPickingList
} from "@tests/helpers/picking";
import {
  addMaterialLine,
  createItem,
  createJobWithLotLine,
  createUnitOfMeasure,
  issueUntracked,
  postLotIssue,
  recordOf,
  retrackItem,
  seedActivity,
  seedConsumption,
  stockItem
} from "@tests/helpers/production-record";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

describe("production record loader", () => {
  let f: Company;
  let binId: string;

  test.beforeAll(async ({ db }) => {
    f = await createCompany(db);
    binId = await createBin(f, "FG-1");
    await createUnitOfMeasure(f, "L", "Liter");
  });

  // A return is often made at another step than its issue, so untracked use is
  // netted over the whole job and listed once, under the step of its line.
  test("untracked stock issued at one step and partly returned at another is listed once at its net quantity, whatever the item's tracking is now", async () => {
    const job = await createJob(f, "net");
    const inspect = await addNextOperation(f, job);
    const bar = await createItem(f, "bar", "Steel");
    const shim = await createItem(f, "shim", "Shim");
    await stockItem(f, bar.id, 10);
    await stockItem(f, shim.id, 5);
    const barLine = await addMaterialLine(f, job, {
      itemId: bar.id,
      description: "Steel bar"
    });

    await issueUntracked(
      f,
      job.operationId,
      bar.id,
      10,
      "Negative Adjmt.",
      barLine
    );
    await issueUntracked(f, inspect, bar.id, 4, "Positive Adjmt.", barLine);
    // An unplanned part: the issue and the return each write a line with
    // quantityIssued 5, and nothing was used.
    await issueUntracked(f, job.operationId, shim.id, 5, "Negative Adjmt.");
    await issueUntracked(f, inspect, shim.id, 5, "Positive Adjmt.");
    await retrackItem(f, bar.id, "Batch");
    await retrackItem(f, shim.id, "Batch");

    const record = await recordOf(f, job.jobId);
    expect(record.materials).toEqual([
      {
        step: "1. Assemble",
        item: bar.readableId,
        description: "Steel bar",
        batch: null,
        unit: "EA",
        quantity: 6
      }
    ]);
  });

  test("a line lists the item its pick or substitution drew, not the item it names", async () => {
    const job = await createJob(f, "swap");
    const inspect = await addNextOperation(f, job);
    const oldBolt = await createItem(f, "old-bolt", "Old bolt");
    const newBolt = await createItem(f, "new-bolt", "New bolt");
    const oldWasher = await createItem(f, "old-washer", "Old washer");
    const newWasher = await createItem(f, "new-washer", "New washer");
    // A supersession swap: the line names the old bolt and its pick brought the new one.
    const boltLine = await addMaterialLine(f, job, {
      itemId: oldBolt.id,
      description: "Bolt",
      quantityIssued: 3
    });
    const { lineIds } = await createPickingList(
      f,
      { ...job, materialId: boltLine },
      { itemId: newBolt.id, quantities: [3], from: null, to: binId }
    );
    await seedBatch(f, (trx) =>
      trx
        .updateTable("pickingListLine")
        .set({ quantityPicked: 3 })
        .where("id", "=", lineIds[0]!)
        .where("companyId", "=", f.companyId)
        .execute()
    );
    await seedConsumption(f, job.jobId, newBolt.id, -3, job.operationId);
    // A line substituted from the old washer that drew old washer stock.
    await addMaterialLine(f, job, {
      itemId: newWasher.id,
      substitutedFromItemId: oldWasher.id,
      jobOperationId: inspect,
      description: "Washer",
      quantityIssued: 2
    });
    await seedConsumption(f, job.jobId, oldWasher.id, -2, inspect);

    const record = await recordOf(f, job.jobId);
    expect(record.materials).toEqual([
      // The drawn predecessor takes the step of the line substituted from it.
      {
        step: "2. Inspect",
        item: oldWasher.readableId,
        description: "Old washer",
        batch: null,
        unit: "EA",
        quantity: 2
      },
      // No line of the job names the successor, so it has no step.
      {
        step: null,
        item: newBolt.readableId,
        description: "New bolt",
        batch: null,
        unit: "EA",
        quantity: 3
      }
    ]);
  });

  // A Non-Inventory line leaves no ledger row or lot: its issued quantity is
  // the only record of its use, whatever the item has become since.
  test("a line the job drew no stock for is listed by its issued quantity, and a Make to Order line never is", async () => {
    const job = await createJob(f, "issued");
    const glue = await createItem(f, "glue", "Glue", {
      unitOfMeasureCode: "L"
    });
    const sub = await createItem(f, "sub", "Sub-assembly", {
      replenishmentSystem: "Make"
    });
    await addMaterialLine(f, job, {
      itemId: glue.id,
      description: "Glue",
      unitOfMeasureCode: null,
      quantityIssued: 1.5
    });
    await addMaterialLine(f, job, {
      itemId: sub.id,
      description: "Sub-assembly",
      methodType: "Make to Order",
      quantityIssued: 1
    });

    const record = await recordOf(f, job.jobId);
    expect(record.materials).toEqual([
      {
        step: "1. Assemble",
        item: glue.readableId,
        description: "Glue",
        batch: null,
        unit: "L",
        quantity: 1.5
      }
    ]);
  });

  test("the lots a job consumed of an item now Inventory are still listed, and the line is not listed again by its issued quantity", async () => {
    const rod = await createItem(f, "rod", "Rod", {
      itemTrackingType: "Batch"
    });
    const lot1 = `${f.prefix}-rod-lot-1`;
    const lot2 = `${f.prefix}-rod-lot-2`;
    for (const [id, readableId, quantity] of [
      [lot1, "ROD-1", 2],
      [lot2, "ROD-2", 1]
    ] as const) {
      await seedLot(f.db, {
        id,
        readableId,
        itemId: rod.id,
        companyId: f.companyId,
        createdBy: USER,
        stock: [{ locationId: f.locationId, storageUnitId: binId, quantity }]
      });
    }
    const line = await createJobWithLotLine(f, "rod", 3, {
      id: rod.id,
      name: "Rod"
    });
    unwrap(await postLotIssue(f, "trackedEntitiesToOperation", line, lot1, 2));
    // A consumption of the job that names no line still marks the item used.
    await seedActivity(f, "Consume", { Job: line.jobId }, { input: lot2 });
    await retrackItem(f, rod.id, "Inventory");

    const record = await recordOf(f, line.jobId);
    expect(record.materials).toEqual([
      {
        step: "1. Assemble",
        item: rod.readableId,
        description: "Rod",
        batch: "ROD-1",
        unit: "EA",
        quantity: 2
      },
      {
        step: null,
        item: rod.readableId,
        description: "Rod",
        batch: "ROD-2",
        unit: "EA",
        quantity: 1
      }
    ]);
  });
});
