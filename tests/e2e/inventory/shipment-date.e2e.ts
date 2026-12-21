// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDate } from "@carbon/utils/date";
import { parseDate } from "@internationalized/date";
import { inDays, thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("inventory.shipment-date", () => {
  test("a sales order shipment prints the day its goods left on its packing slip, and warns for an earlier month", async ({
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
    const monthStart = thisMonthStart();
    const lastMonthEnd = parseDate(monthStart).subtract({ days: 1 }).toString();
    const lastMonth = formatDate(lastMonthEnd, {
      month: "long",
      year: "numeric"
    });
    await shipment.assert.warnsForShipDate(
      lastMonthEnd,
      monthStart,
      `This shipment posts to ${lastMonth}`
    );
    await shipment.postShippedOn(shippedOn);

    await shipment.assert.hasStatus("Posted");
    await shipment.assert.prints(formatDate(shippedOn));
  });
});
