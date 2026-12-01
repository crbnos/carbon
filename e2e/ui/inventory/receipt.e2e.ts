// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { test } from "../test.ts";

test.describe("inventory.receipt", { session: "user" }, () => {
  test("a receipt of serial parts posts once every unit has its number", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 2, supplierUnitPrice: 9 });
    await order.finalize();
    const receipt = await order.receive();
    const [first, second] = [unique("SN"), unique("SN")];

    await receipt.enterSerials(part, [first]);
    await receipt.assert.cannotPost("Serial numbers are missing");

    await receipt.enterSerials(part, [first, second]);
    await receipt.post();
    await receipt.assert.hasStatus("Posted");
    await part.assert.hasStock(2);
  });
});
