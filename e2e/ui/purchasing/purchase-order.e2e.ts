// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("purchasing.purchase-order", { session: "user" }, () => {
  test("an approved supplier can be ordered from", async ({ carbon }) => {
    const supplier = await carbon.supplier.create();
    expect(await supplier.status()).toBe("Pending");

    await supplier.requestApproval();
    await supplier.approve();

    expect(await supplier.status()).toBe("Active");
  });

  test("receiving a purchase order puts the parts in stock", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });

    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 10, supplierUnitPrice: 4.5 });
    await order.finalize();
    const receipt = carbon.receipt.find(await order.receive());
    await receipt.post({ acknowledgeWarnings: true });

    expect(await receipt.status()).toBe("Posted");
    expect(await order.status()).toBe("To Invoice");
    expect(await order.lines()).toEqual([
      { purchaseQuantity: 10, supplierUnitPrice: 4.5, quantityReceived: 10 }
    ]);
    // The part exists nowhere but this receipt, so its whole stock is what was received.
    expect(await part.stock()).toBe(10);
    // 10 x 4.50 lands on raw materials and on goods-received-not-invoiced.
    expect(await receipt.journal()).toEqual({ "1210": 45, "2125": 45 });
  });

  test("a received order is invoiced and paid", async ({ carbon }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const order = await carbon.purchaseOrder.create({ supplier });
    await order.addLine({ part, purchaseQuantity: 10, supplierUnitPrice: 4.5 });
    await order.finalize();
    const receipt = carbon.receipt.find(await order.receive());
    await receipt.post({ acknowledgeWarnings: true });

    const invoice = carbon.purchaseInvoice.find(await order.invoice());
    await invoice.post();
    expect(await order.status()).toBe("Completed");
    // 10 x 4.50 moves from received-not-invoiced to what the supplier is owed.
    expect(await invoice.journal()).toEqual({ "2010": 45, "2125": -45 });

    const payment = carbon.payment.find(await invoice.pay());
    await payment.post();

    expect(await invoice.header()).toEqual({ status: "Paid", balance: 0 });
    expect(await payment.journal()).toEqual({ "1010": -45, "2010": -45 });
  });

  test("a draft receipt changes no stock", async ({ carbon }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const order = await carbon.purchaseOrder.create({ supplier });
    expect(await order.saved()).toEqual(order.entered);
    const line = await order.addLine({
      part,
      purchaseQuantity: 3,
      supplierUnitPrice: 4.5
    });
    expect(await order.savedLine()).toEqual(line.entered);
    await order.finalize();

    const receipt = carbon.receipt.find(await order.receive());

    expect(await receipt.status()).toBe("Draft");
    expect(await part.stock()).toBe(0);
    expect(await receipt.journal()).toEqual({});
  });
});
