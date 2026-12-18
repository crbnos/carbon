// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("quality.inspection-grid", () => {
  test("readings typed across a lot's grid are each kept, and one out of tolerance is flagged", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create();
    const plan = await carbon.inspectionPlan.create({ part });
    await plan.addCharacteristic({ nominal: 10, tolerance: 0.5 });
    await plan.addCharacteristic({ nominal: 25, tolerance: 0.1 });
    await part.requireReceiptInspection(plan);
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 3, supplierUnitPrice: 9 });
    await order.finalize();
    const receipt = await order.receive();
    await receipt.post();
    const inspection = await receipt.inspect();

    // The third sample's second reading is out of tolerance.
    const readings = [
      [10.2, 9.8, 10.4],
      [25.05, 24.95, 25.3]
    ];
    await inspection.measure(readings);

    await inspection.assert.hasReadings({
      within: [10.2, 9.8, 10.4, 25.05, 24.95],
      above: [25.3]
    });
  });
});
