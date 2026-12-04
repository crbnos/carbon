// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.job", () => {
  test("a new job is a draft until it is released", async ({ carbon }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await job.assert.hasStatus("Draft");

    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await job.assert.hasStatus("Released");
  });

  test("a new job and its operation are saved as entered", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });

    await job.assert.matchesEntered();
    await operation.assert.matchesEntered();
  });

  test("completing a job puts what was made in stock", async ({ carbon }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await job.complete(5);

    await job.assert.hasStatus("Completed");
    // The part exists nowhere but this job, so its whole stock is what the job made.
    await part.assert.hasStock(5);
  });

  test("completing a job takes what it was made of out of stock", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const material = await carbon.part.create({ unitCost: 4.5 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({
      part: material,
      quantity: 20,
      supplierUnitPrice: 4.5
    });
    await invoice.post();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({ part: material, quantity: 2 });
    await job.release();

    await job.complete(5);

    await part.assert.hasStock(5);
    // 5 x 2 of the 20.
    await material.assert.hasStock(10);
  });

  test("a cancelled job cannot be completed, and puts nothing in stock", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await job.cancel();

    await job.assert.hasStatus("Cancelled");
    await job.assert.cannotBeCompleted();
    await part.assert.hasStock(0);
  });
});
