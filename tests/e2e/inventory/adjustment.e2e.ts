// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("inventory.adjustment", () => {
  test("a batch takes part of a unit, and a lot drawn to nothing is consumed", async ({
    carbon
  }) => {
    const part = await carbon.part.create({
      itemTrackingType: "Batch",
      unitOfMeasureCode: "Pound"
    });
    const bin = await carbon.setup.storageUnit();
    const batch = unique("LOT");

    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: bin,
      readableId: batch,
      quantity: 2.5
    });
    await part.assert.hasStock(2.5);
    await part.assert.holds(bin, batch, "2.5");

    // A lot emptied is used up, not left on the shelf at nothing.
    await part.adjustInventory({
      adjustment: "Negative Adjustment",
      storageUnitId: bin,
      readableId: batch,
      quantity: 2.5
    });
    await part.assert.hasStock(0);
    await part.assert.hasLots(batch, [{ quantity: 0, status: "Consumed" }]);
  });
});
