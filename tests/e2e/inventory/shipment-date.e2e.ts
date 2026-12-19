// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDate } from "@carbon/utils/date";
import { inDays, thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("inventory.shipment-date", () => {
  test("a sales order shipment posted on the day its goods left prints that day on its packing slip", async ({
    carbon
  }) => {
    const yesterday = inDays(-1);
    // The company's accounting starts this month, so a day before it is refused.
    const shippedOn = yesterday < thisMonthStart() ? inDays(0) : yesterday;
    const customer = await carbon.customer.create();
    const shelf = await carbon.setup.storageUnit();
    const part = await carbon.part.create({ defaultStorageUnitId: shelf });
    await part.adjustInventory({
      adjustment: "Positive Adjustment",
      storageUnitId: shelf,
      quantity: 10
    });
    const order = await carbon.salesOrder.create({ customer });
    await order.addLine({ part, saleQuantity: 4, unitPrice: 9 });
    await order.confirm();

    const shipment = await order.ship();
    await shipment.postShippedOn(shippedOn);

    await shipment.assert.hasStatus("Posted");
    await shipment.assert.prints(formatDate(shippedOn));
  });
});
