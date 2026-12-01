// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("inventory.warehouse-transfer", { session: "user" }, () => {
  test("stock is shipped from one location and received at another", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });
    // Something to move: an invoice with no order receives its part.
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 10, supplierUnitPrice: 4.5 });
    await invoice.post();

    const transfer = await carbon.warehouseTransfer.create({
      from: "Manufacturing Plant",
      to: "Headquarters"
    });
    await transfer.assert.matchesEntered();
    await transfer.addLine({ part, quantity: 4 });
    await transfer.confirm();
    await transfer.assert.hasStatus("To Ship and Receive");

    const shipment = await transfer.ship();
    await shipment.post();
    await part.assert.hasStock(6);
    await transfer.assert.hasStatus("To Receive");

    const receipt = await transfer.receive();
    await receipt.post();
    // The demo company's rule: flight electronics stay at the plant.
    await receipt.acknowledgeWarning();
    await transfer.assert.hasStatus("Completed");
  });
});
