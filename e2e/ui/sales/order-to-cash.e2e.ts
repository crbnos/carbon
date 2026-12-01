// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("sales.order-to-cash", { session: "user" }, () => {
  test("a sold part is shipped, invoiced at the price typed, and paid", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create({});
    const location = await customer.addLocation("Main");
    const supplier = await carbon.supplier.create({});
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });
    // Something to ship: 10 bought at 4.50.
    const purchase = await carbon.purchaseOrder.create({ supplier });
    await purchase.addLine({
      part,
      purchaseQuantity: 10,
      supplierUnitPrice: 4.5
    });
    await purchase.finalize();
    await carbon.receipt
      .find(await purchase.receive())
      .post({ acknowledgeWarnings: true });

    const order = await carbon.salesOrder.create({ customer, location });
    // The demo company's rules warn about a customer that is not Research.
    await order.addLine(
      { part, saleQuantity: 4, unitPrice: 9 },
      { acknowledgeWarnings: true }
    );
    await order.confirm({ acknowledgeWarnings: true });
    expect(await order.status()).toBe("To Ship and Invoice");

    const shipment = carbon.shipment.find(await order.ship());
    await shipment.post({ acknowledgeWarnings: true });
    expect(await shipment.status()).toBe("Posted");
    expect(await part.stock()).toBe(6);

    const invoice = carbon.salesInvoice.find(await shipment.invoice());
    await invoice.post();

    expect(await order.lines()).toEqual([
      { saleQuantity: 4, unitPrice: 9, quantitySent: 4, quantityInvoiced: 4 }
    ]);
    expect(await order.status()).toBe("Completed");
    // 4 x 4.50 leaves raw materials for cost of goods sold.
    expect(await shipment.journal()).toEqual({ "1210": -18, "5010": 18 });
    // 4 x 9.00 is owed by the customer, as sales.
    expect(await invoice.journal()).toEqual({ "1110": 36, "4010": 36 });

    const payment = carbon.payment.find(await invoice.pay());
    await payment.post();

    expect(await invoice.header()).toEqual({ status: "Paid", balance: 0 });
    expect(await payment.journal()).toEqual({ "1010": 36, "1110": -36 });
  });
});
