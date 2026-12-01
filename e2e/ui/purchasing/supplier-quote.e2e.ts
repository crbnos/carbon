// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("purchasing.supplier-quote", { session: "user" }, () => {
  test("a supplier's quote becomes a purchase order at its price", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create();
    const quote = await carbon.supplierQuote.create({ supplier });
    await quote.assert.matchesEntered();
    await quote.addLine({ part, unitPrice: 4.5, leadTime: 14 });
    await quote.assert.hasStatus("Draft");

    await quote.finalize();
    await quote.assert.hasStatus("Active");

    const order = await quote.order();
    await order.assert.matchesEntered();
    await order.assert.hasLine({
      part,
      entered: { purchaseQuantity: 1, supplierUnitPrice: 4.5 }
    });
  });
});
