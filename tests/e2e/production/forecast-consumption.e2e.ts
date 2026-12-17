// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

// A sales order uses up the forecast that foresaw it, so planning counts each
// customer once. What a run decides for each week and window is proven in
// tests/integration/planning/forecast-consumption.test.ts.
test.describe("production.forecast-consumption", () => {
  test("an order promised this week uses up that week's forecast", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const forecast = await carbon.demandForecast.create({
      part,
      weeks: [25]
    });
    const customer = await carbon.customer.create();
    const order = await carbon.salesOrder.create({ customer });
    await order.addLine({
      part,
      saleQuantity: 10,
      unitPrice: 9,
      promisedDate: inDays(0)
    });

    // Confirming plans the order, and with it the forecast it uses.
    await order.confirm();

    await forecast.assert.hasConsumed(10);
  });
});
