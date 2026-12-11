// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("production.serial-source-packout", () => {
  test("a unit packed around a marked component takes its serial number, and ships under it", async ({
    ui,
    carbon
  }) => {
    // Planner: the finished part takes its serial number from one component.
    const component = await carbon.part.create({ itemTrackingType: "Serial" });
    const shelf = await carbon.setup.storageUnit();
    const serial = unique("SN").replace(" ", "-");
    await component.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      // A serial unit is one: the form fixes its quantity.
      readableId: serial
    });
    // Made to stock: an order ships it from inventory.
    const finished = await carbon.part.create({
      replenishmentSystem: "Make",
      itemTrackingType: "Serial",
      defaultMethodType: "Pull from Inventory"
    });
    await finished.addMaterial({
      part: component,
      quantity: 1,
      serialSource: true
    });
    await ui.sees("Serial source");

    const job = await carbon.job.create({ part: finished, quantity: 1 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    // Packer: fitting the component numbers the unit; logging it complete
    // finishes the job and receives the unit.
    await operation.issueSerial(component, serial);
    await operation.logUnitCompleted(serial);
    await job.assert.hasStatus("Completed");

    // Clerk: a stock shipment finds the unit by the component's number.
    const customer = await carbon.customer.create();
    const order = await carbon.salesOrder.create({ customer });
    await order.addLine({ part: finished, saleQuantity: 1, unitPrice: 9 });
    await order.confirm();
    const shipment = await order.ship();
    await shipment.shipSerials(finished, [serial]);
    await shipment.post();

    await shipment.assert.hasStatus("Posted");
    await finished.assert.hasStock(0);
  });

  test("a clerk receives the second packed unit alone; the first stays in work until it is received", async ({
    ui,
    carbon
  }) => {
    const component = await carbon.part.create({ itemTrackingType: "Serial" });
    const shelf = await carbon.setup.storageUnit();
    const base = unique("SN").replace(" ", "-");
    const [first, second] = [`${base}-A`, `${base}-B`];
    for (const serial of [first, second]) {
      await component.adjustInventory({
        adjustment: "Positive Adjustment",
        storageUnitId: shelf,
        readableId: serial
      });
    }
    const finished = await carbon.part.create({
      replenishmentSystem: "Make",
      itemTrackingType: "Serial",
      defaultMethodType: "Pull from Inventory"
    });
    await finished.addMaterial({
      part: component,
      quantity: 1,
      serialSource: true
    });
    await ui.sees("Serial source");

    const job = await carbon.job.create({ part: finished, quantity: 2 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();
    // Packer: the first operation works its units in order, so the first
    // is fitted and logged before the second is fitted.
    await operation.issueSerial(component, first);
    await operation.logUnitCompleted(first);
    await operation.issueSerial(component, second);

    // Clerk: the receipt lists both packed units; only the second goes in.
    await job.receiveSerial(second, [first]);
    await job.assert.hasStatus("In Progress");
    await finished.assert.hasStock(1);

    // The unit in stock is the second: a shipment finds it by its number.
    const customer = await carbon.customer.create();
    const order = await carbon.salesOrder.create({ customer });
    await order.addLine({ part: finished, saleQuantity: 1, unitPrice: 9 });
    await order.confirm();
    const shipment = await order.ship();
    await shipment.shipSerials(finished, [second]);
    await shipment.post();
    await finished.assert.hasStock(0);

    // Clerk: the first, logged but not received, is the last receipt.
    await job.receiveSerial(first, []);
    await job.assert.hasStatus("Completed");
    await finished.assert.hasStock(1);
  });
});
