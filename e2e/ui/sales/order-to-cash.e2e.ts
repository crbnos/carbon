// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("sales.order-to-cash", { session: "user" }, () => {
  test("a sold part is shipped, invoiced at the price typed, and paid", async ({
    carbon
  }) => {
    // The demo company's rules ask for a sign-off on a research customer's order.
    const customer = await carbon.customer.create({
      customerTypeId: "Commercial"
    });
    const supplier = await carbon.supplier.create();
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
    const receipt = await purchase.receive();
    await receipt.post();

    const order = await carbon.salesOrder.create({ customer });
    const line = await order.addLine({ part, saleQuantity: 4, unitPrice: 9 });
    await order.showsEntered();
    await order.showsLine(line);
    await order.confirm();
    await order.showsStatus("To Ship and Invoice");

    const shipment = await order.ship();
    await shipment.post();
    await shipment.showsStatus("Posted");
    await part.showsStock(6);
    // 4 x 4.50 leaves raw materials for cost of goods sold.
    await shipment.showsJournal({
      "5010": { debit: 18 },
      "1210": { credit: 18 }
    });

    const invoice = await shipment.invoice();
    await invoice.post();
    await order.showsStatus("Completed");
    // 4 x 9.00 is owed by the customer, as sales.
    await invoice.showsJournal({
      "1110": { debit: 36 },
      "4010": { credit: 36 }
    });

    const payment = await invoice.pay();
    await payment.post();

    await payment.showsJournal({
      "1010": { debit: 36 },
      "1110": { credit: 36 }
    });
    await invoice.showsStatus("Paid");
  });
});
