// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("sales.delivery-date", () => {
  test("a promise inside the lead time is warned about, and marked kept until the earliest date is used", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create();
    await part.setLeadTime(28);
    await part.checkDeliveryDatesBy("Lead Time");
    const order = await carbon.salesOrder.create({ customer });

    await order.addLine({
      part,
      saleQuantity: 1,
      unitPrice: 9,
      promisedDate: inDays(10)
    });
    await order.assert.cannotMeetDate(part, /^The lead time is 28 days\./);
    // Saved anyway: the user kept it.
    await order.assert.hasMissedDate(part, "Date kept");

    await order.promiseEarliest(part, inDays(28));
    await order.assert.isPromised(part, inDays(28));
  });

  test("an item's own check is cleared back to the company's, which checks nothing", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create();
    await part.setLeadTime(28);
    await part.checkDeliveryDatesBy("Lead Time");
    await part.clearDeliveryDateCheck();
    const order = await carbon.salesOrder.create({ customer });

    await order.addLine({
      part,
      saleQuantity: 1,
      unitPrice: 9,
      promisedDate: inDays(10)
    });
    await order.assert.canMeetDate(part);
  });

  test("a quote line promised inside the lead time becomes an order line whose date is not confirmed", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create();
    await part.setLeadTime(28);
    await part.checkDeliveryDatesBy("Lead Time");
    const quote = await carbon.quote.create({ customer });
    await quote.addLine({ part, unitPrice: 9, leadTime: 14 });
    await quote.finalize();

    const order = await quote.win({ poNumber: "PO-1002" });
    await order.assert.hasMissedDate(part, "Date not confirmed");
  });
});
