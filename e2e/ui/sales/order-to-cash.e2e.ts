// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("sales.order-to-cash", { session: "user" }, () => {
  // The whole journey, from buying the part to being paid for it: about 90 s.
  test(
    "a sold part is shipped, invoiced at the price typed, and paid",
    {
      timeout: 300_000
    },
    async ({ carbon }) => {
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
      await order.assert.matchesEntered();
      await order.assert.hasLine(line);
      await order.confirm();
      await order.assert.hasStatus("To Ship and Invoice");

      const shipment = await order.ship();
      await shipment.post();
      await shipment.assert.hasStatus("Posted");
      await part.assert.hasStock(6);
      // 4 x 4.50 leaves raw materials for cost of goods sold.
      await shipment.assert.hasJournal({
        "5010": { debit: 18 },
        "1210": { credit: 18 }
      });

      const invoice = await shipment.invoice();
      await invoice.post();
      await order.assert.hasStatus("Completed");
      // 4 x 9.00 is owed by the customer, as sales.
      await invoice.assert.hasJournal({
        "1110": { debit: 36 },
        "4010": { credit: 36 }
      });

      const payment = await invoice.pay();
      await payment.post();

      await payment.assert.hasJournal({
        "1010": { debit: 36 },
        "1110": { credit: 36 }
      });
      await invoice.assert.hasStatus("Paid");
    }
  );
});
