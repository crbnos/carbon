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
});
