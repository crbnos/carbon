// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("sales.delivery-date-company-check", () => {
  test("an item that checks none is not warned under the company's lead time check, until it is cleared back to it", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const part = await carbon.part.create();
    await part.setLeadTime(28);
    await part.checkDeliveryDatesBy("None");
    const order = await carbon.salesOrder.create({ customer });

    // It is the whole company's: put back what a new company has, whatever happens.
    await carbon.settings.checkDeliveryDatesBy("Lead Time");
    try {
      await order.addLine({
        part,
        saleQuantity: 1,
        unitPrice: 9,
        promisedDate: inDays(10)
      });
      await order.assert.canMeetDate(part);

      await part.clearDeliveryDateCheck();
      const next = await carbon.salesOrder.create({ customer });
      await next.addLine({
        part,
        saleQuantity: 1,
        unitPrice: 9,
        promisedDate: inDays(10)
      });
      await next.assert.cannotMeetDate(part, /^The lead time is 28 days\./);
    } finally {
      await carbon.settings.checkDeliveryDatesBy("None");
    }
  });
});
