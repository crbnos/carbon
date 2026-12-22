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

  test("receives finished units while keeping the job open, then completes the rest", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 10 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();
    await operation.start();
    await operation.logCompleted(6);

    // More than the 6 that are finished.
    await job.assert.cannotReceive(7);
    await part.assert.hasStock(0);

    // Fewer than the 6.
    await job.receiveFinishedUnits(4);
    await job.assert.hasStatus("In Progress");
    await part.assert.hasStock(4);

    // The 2 that are left of the 6.
    await job.receiveFinishedUnits();
    await job.assert.hasStatus("In Progress");
    await part.assert.hasStock(6);

    // Completing receives the other 4 and nothing a second time.
    await job.complete(10);
    await job.assert.hasStatus("Completed");
    await part.assert.hasStock(10);
  });

  test("a serial unit is received whole: zero or a part of one stays as typed, and is not received", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      replenishmentSystem: "Make",
      itemTrackingType: "Serial"
    });
    const job = await carbon.job.create({ part, quantity: 2 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();
    await operation.start();
    await operation.logCompletedUnit();

    // One unit is finished: none of it and half of it are no receipt.
    await job.assert.cannotReceive(0);
    await job.assert.cannotReceive(0.5);
    await part.assert.hasStock(0);

    await job.receiveFinishedUnits(1);
    await job.assert.hasStatus("In Progress");
    await part.assert.hasStock(1);
  });

  test("completing at a quantity already received, to its fifth decimal, receives nothing more", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();
    await operation.start();
    await operation.logCompleted(3);
    await job.receiveFinishedUnits(1.23456);
    await part.assert.hasStock(1.23456);

    // Rounded to 1.235, it would receive 0.00044 more.
    await job.complete(1.23456);
    await job.assert.hasStatus("Completed");
    await part.assert.hasStock(1.23456);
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
