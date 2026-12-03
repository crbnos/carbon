// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Carbon } from "../test.ts";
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
});

/**
 * A released job of 2 with two operations, the first of which takes 1 of a
 * bought part per unit: its 2 are picked to the work center, the first
 * operation makes 1 and is marked done.
 */
async function firstOperationDone(carbon: Carbon) {
  const supplier = await carbon.approvedSupplier();
  const board = await carbon.part.create({ unitCost: 4.5 });
  const invoice = await carbon.purchaseInvoice.create({ supplier });
  await invoice.addLine({ part: board, quantity: 10, supplierUnitPrice: 4.5 });
  await invoice.post();
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity: 2 });
  const workCenter = await carbon.setup.workCenter();
  const first = await carbon.operation.create({ job, workCenter });
  await carbon.operation.create({ job, workCenter });
  await job.addMaterial({
    part: board,
    quantity: 1,
    operation: first.entered.description
  });
  await job.release();
  const list = await carbon.pickingList.create({ job });
  await list.pick();
  await first.start();
  await first.logCompleted(1);
  await first.finish();
  return { job, list };
}

test.describe("inventory.picking-list returns", () => {
  // Both tests change when the whole company returns picked material; the
  // last puts back the default.
  test.describe.configure({ mode: "serial" });

  test("by default, material an operation did not use stays at the work center until the job completes", async ({
    carbon
  }) => {
    await carbon.settings.returnPickedMaterial("At job completion");
    await carbon.settings.assert.hasInventoryChoices({
      returnPickedMaterial: "At job completion"
    });
    const { job, list } = await firstOperationDone(carbon);
    await list.assert.hasReturned(0);

    await job.complete(1);

    // 2 picked, 1 used for the 1 made.
    await list.assert.hasReturned(1);
  });

  test("returning at operation completion sends back what a done operation did not use", async ({
    carbon
  }) => {
    await carbon.settings.returnPickedMaterial("At operation completion");
    await carbon.settings.assert.hasInventoryChoices({
      returnPickedMaterial: "At operation completion"
    });
    const { list } = await firstOperationDone(carbon);

    // 2 picked, 1 used for the 1 made, with the job still open.
    await list.assert.hasReturned(1);

    await carbon.settings.returnPickedMaterial("At job completion");
  });
});
