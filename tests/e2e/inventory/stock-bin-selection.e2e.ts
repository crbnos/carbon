// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("inventory.stock-bin-selection", () => {
  test("a sold part is shipped from the storage unit that holds it, and warned of when that runs short", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    // It has no storage unit of its own: its stock is in one of many.
    const part = await carbon.part.create({ defaultStorageUnitId: undefined });
    const stocked = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: stocked,
      quantity: 10
    });

    const order = await carbon.salesOrder.create({ customer });
    const line = await order.addLine({ part, saleQuantity: 4, unitPrice: 9 });
    await order.assert.hasLine({
      part,
      entered: { ...line.entered, storageUnitId: stocked }
    });
    await order.confirm();

    const shipment = await order.ship();
    // Its stock moves away after the line named the storage unit: the line
    // keeps it, and posting warns where the stock is now.
    const other = (await carbon.storageUnit.create()).name;
    await part.moveStock({ from: stocked, to: other, quantity: 10 });
    await shipment.assert.warnsOnPost(
      "Not enough stock in the storage unit",
      new RegExp(
        `${stocked}, which holds 0\\. ${other} holds 10\\. Choose that storage unit on the line\\.$`
      )
    );
  });

  test("a job takes its material from the storage unit that holds it", async ({
    carbon
  }) => {
    const material = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const stocked = (await carbon.storageUnit.create()).name;
    await material.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: stocked,
      quantity: 10
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.addMaterial({ part: material, quantity: 2 });
    await job.release();

    // Completing the job takes what it used from stock.
    await job.complete(1);

    await material.assert.holds(stocked, "8");
  });

  test("a quote won for a part in stock is ordered from the storage unit that holds it", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create({ defaultStorageUnitId: undefined });
    const stocked = (await carbon.storageUnit.create()).name;
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: stocked,
      quantity: 10
    });
    const quote = await carbon.quote.create({ customer });
    await quote.addLine({ part, unitPrice: 9, leadTime: 14 });
    await quote.finalize();

    const order = await quote.win({ poNumber: "PO-1001" });

    await order.assert.hasLine({
      part,
      entered: { saleQuantity: 1, storageUnitId: stocked }
    });
  });
});
