// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("sales.delivery-date", { session: "user" }, () => {
  test("a promise inside the lead time is warned about until the earliest date is used", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create({
      customerTypeId: "Commercial"
    });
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

    await order.promiseEarliest(part, inDays(28));
    await order.assert.isPromised(part, inDays(28));
  });
});
