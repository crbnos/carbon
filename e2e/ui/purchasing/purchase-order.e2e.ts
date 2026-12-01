// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";
import type { Carbon } from "../test.ts";

/** An approved supplier, a part, and an order of 10 of it at 4.50, sent. */
async function sentOrder(carbon: Carbon, purchaseQuantity = 10) {
  const supplier = await carbon.supplier.create();
  await supplier.requestApproval();
  await supplier.approve();
  const part = await carbon.part.create({ unitCost: 4.5 });
  const order = await carbon.purchaseOrder.create({ supplier });
  const line = await order.addLine({
    part,
    purchaseQuantity,
    supplierUnitPrice: 4.5
  });
  await order.finalize();
  return { part, order, line };
}

test.describe("purchasing.purchase-order", { session: "user" }, () => {
  test("a new order and its line are saved as entered", async ({ carbon }) => {
    const { order, line } = await sentOrder(carbon);

    await order.assert.matchesEntered();
    await order.assert.hasLine(line);
  });

  test("receiving a purchase order puts the parts in stock", async ({
    carbon
  }) => {
    const { part, order } = await sentOrder(carbon);

    const receipt = await order.receive();
    await receipt.post();

    await receipt.assert.hasStatus("Posted");
    await order.assert.hasStatus("To Invoice");
    // The part exists nowhere but this receipt, so its whole stock is what was received.
    await part.assert.hasStock(10);
    // 10 x 4.50 lands on raw materials and on goods-received-not-invoiced.
    await receipt.assert.hasJournal({
      "1210": { debit: 45 },
      "2125": { credit: 45 }
    });
  });

  test("a received order is invoiced and paid", async ({ carbon }) => {
    const { order } = await sentOrder(carbon);
    const receipt = await order.receive();
    await receipt.post();

    const invoice = await order.invoice();
    await invoice.post();
    await order.assert.hasStatus("Completed");
    // 10 x 4.50 moves from received-not-invoiced to what the supplier is owed.
    await invoice.assert.hasJournal({
      "2125": { debit: 45 },
      "2010": { credit: 45 }
    });

    const payment = await invoice.pay();
    await payment.post();

    await payment.assert.matchesEntered();
    await payment.assert.hasStatus("Posted");
    await payment.assert.hasJournal({
      "2010": { debit: 45 },
      "1010": { credit: 45 }
    });
    await invoice.assert.hasStatus("Paid");
  });

  test("a draft receipt changes no stock", async ({ carbon }) => {
    const { part, order } = await sentOrder(carbon, 3);

    const receipt = await order.receive();

    await receipt.assert.hasStatus("Draft");
    await part.assert.hasStock(0);
  });
});
