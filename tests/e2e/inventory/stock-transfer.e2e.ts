// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("inventory.stock-transfer", () => {
  test("moving part of a lot splits it: the rest stays, the part moved is a lot of its own", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound"
    });
    const shelf = await carbon.setup.storageUnit();
    const other = (await carbon.storageUnit.create()).name;
    const batch = unique("LOT");
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 5.5
    });

    await part.moveStock({ from: shelf, to: other, quantity: 2.25 });

    await part.assert.holds(shelf, batch, "3.25");
    await part.assert.holds(other, batch, "2.25");
    await part.assert.hasStock(5.5);
    await part.assert.hasLots(batch, [
      { quantity: 3.25, status: "Available" },
      { quantity: 2.25, status: "Available" }
    ]);
  });

  test("undoing a move of part of a lot joins it back to its lot", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound"
    });
    const shelf = await carbon.setup.storageUnit();
    const other = (await carbon.storageUnit.create()).name;
    const batch = unique("LOT");
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 8
    });
    const transfer = await part.moveStock({
      from: shelf,
      to: other,
      quantity: 2
    });

    await transfer.unpick();

    await part.assert.holds(shelf, batch, "8");
    await part.assert.hasLots(batch, [
      { quantity: 8, status: "Available" },
      { quantity: 0, status: "Consumed" }
    ]);
  });

  test("two parts of one lot in one storage unit show as one lot", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound"
    });
    const shelf = await carbon.setup.storageUnit();
    const other = (await carbon.storageUnit.create()).name;
    const batch = unique("LOT");
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 8
    });
    await part.moveStock({ from: shelf, to: other, quantity: 3 });
    await part.moveStock({ from: other, to: shelf, quantity: 3 });

    await part.assert.holds(shelf, batch, "×2", "8");
  });

  test("shipping part of a lot keeps the rest in it and sends a lot of its own", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create({ itemTrackingType: "Batch" });
    const shelf = await carbon.setup.storageUnit();
    const batch = unique("LOT");
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      readableId: batch,
      quantity: 8
    });
    const order = await carbon.salesOrder.create({ customer });
    await order.addLine({ part, saleQuantity: 3, unitPrice: 9 });
    await order.confirm();
    const shipment = await order.ship();

    await shipment.shipFromLot(part, batch);
    await shipment.post();

    await part.assert.holds(shelf, batch, "5");
    await part.assert.hasLots(batch, [
      { quantity: 5, status: "Available" },
      { quantity: 3, status: "Consumed" }
    ]);
  });
});
