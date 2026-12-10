// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("inventory.picking-list", () => {
  test("a job's parts are picked for its operation, and one can be put back", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const board = await carbon.part.create({ unitCost: 4.5 });
    const screw = await carbon.part.create({ unitCost: 4.5 });
    // Something to pick: an invoice with no order receives its parts.
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({
      part: board,
      quantity: 10,
      supplierUnitPrice: 4.5
    });
    await invoice.addLine({
      part: screw,
      quantity: 10,
      supplierUnitPrice: 4.5
    });
    await invoice.post();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({ part: board, quantity: 1 });
    await job.addMaterial({ part: screw, quantity: 2 });
    await job.release();

    const list = await carbon.pickingList.create({ job });
    await list.pick();
    await list.unpick();
    await list.pick();
    await list.assert.hasStatus("In Progress");

    await list.pick();
    await list.assert.hasStatus("Completed");
  });

  test("picking part of a lot for a job leaves the rest on the shelf, and unpicking puts it back whole", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound"
    });
    const shelf = await carbon.setup.storageUnit();
    const batch = unique("LOT");
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 5.5
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({ part: material, quantity: 2 });
    // Left to pick, so the list stays open to unpick.
    await job.addMaterial({ part: await carbon.part.create(), quantity: 1 });
    await job.release();
    const list = await carbon.pickingList.create({ job });

    await list.pickLot(batch);
    await material.assert.holds(shelf, batch, "3.5");
    await material.assert.hasLots(batch, [
      { quantity: 3.5, status: "Available" },
      { quantity: 2, status: "Available" }
    ]);

    await list.unpickLot(batch);
    await material.assert.holds(shelf, batch, "5.5");
    await material.assert.hasLots(batch, [
      { quantity: 5.5, status: "Available" },
      { quantity: 0, status: "Consumed" }
    ]);
  });

  test("cancelling a job after its pick puts the picked part of a lot back into it", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound"
    });
    const shelf = await carbon.setup.storageUnit();
    const batch = unique("LOT");
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 5.5
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({ part: material, quantity: 2 });
    await job.addMaterial({ part: await carbon.part.create(), quantity: 1 });
    await job.release();
    const list = await carbon.pickingList.create({ job });
    await list.pickLot(batch);

    await job.cancel();

    await material.assert.holds(shelf, batch, "5.5");
    await material.assert.hasLots(batch, [
      { quantity: 5.5, status: "Available" },
      { quantity: 0, status: "Consumed" }
    ]);
  });
});
