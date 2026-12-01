// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("inventory.picking-list", { session: "user" }, () => {
  test("a job's parts are picked for its operation, and one can be put back", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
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
    await carbon.operation.create({ job, process: "PCB Assembly" });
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
