// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

/** A part of the demo company that is inspected when it is received. */
const inspected = { readableId: "PCB-BARE-REV3" };

test.describe("quality.inspection", { session: "user" }, () => {
  test("a rejected lot that is used as is goes to its bin", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({
      part: inspected,
      purchaseQuantity: 4,
      supplierUnitPrice: 9
    });
    await order.finalize();
    const receipt = await order.receive();
    await receipt.post();
    await receipt.acknowledgeWarning();
    await receipt.assert.hasStatus("Pending Inspection");

    const inspection = await receipt.inspect();
    const issue = await inspection.reject();
    await receipt.assert.hasStatus("Inspection Failed");
    await issue.dispose("Use As Is");
    await issue.start();
    await issue.complete();

    const transfer = await receipt.putAway();
    await transfer.pick();
    await transfer.assert.hasStatus("Completed");
    await receipt.assert.hasStatus("Put Away");
  });
});
