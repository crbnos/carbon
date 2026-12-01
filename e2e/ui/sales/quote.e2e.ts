// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("sales.quote", { session: "user" }, () => {
  test("a quote the customer accepts becomes a sales order at its price", async ({
    carbon
  }) => {
    // The demo company's rules ask for a sign-off on a research customer's order.
    const customer = await carbon.customer.create({
      customerTypeId: "Commercial"
    });
    const part = await carbon.part.create({ unitCost: 4.5 });
    const quote = await carbon.quote.create({ customer });
    await quote.assert.matchesEntered();
    await quote.addLine({ part, unitPrice: 9, leadTime: 14 });
    await quote.assert.hasStatus("Draft");

    await quote.finalize();
    await quote.assert.hasStatus("Sent");

    const order = await quote.win({ poNumber: "PO-1001" });
    await quote.assert.hasStatus("Ordered");
    await order.assert.matchesEntered();
    await order.assert.hasLine({
      part,
      entered: { saleQuantity: 1, unitPrice: 9 }
    });
  });
});
