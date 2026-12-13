// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("invoicing.payment", () => {
  test("an invoice paid within its discount window is settled for the discounted cash", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ unitCost: 10 });
    const invoice = await carbon.purchaseInvoice.create({
      supplier,
      paymentTermId: "1% 10 Net 30"
    });
    await invoice.addLine({ part, quantity: 10, supplierUnitPrice: 10 });
    await invoice.post();

    // Paid the day it is issued: 1% off 100.00.
    const payment = await invoice.pay();
    await payment.assert.hasTotal(99);
    await payment.post();

    await invoice.assert.hasStatus("Paid");
    // The supplier is owed nothing: 99.00 of cash and 1.00 of discount.
    await payment.assert.hasJournal({
      "2010": { debit: 100 },
      "1010": { credit: 99 },
      "5080": { credit: 1 }
    });
  });

  test("a payment of part of an invoice leaves the rest of it owed", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ unitCost: 10 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 10, supplierUnitPrice: 10 });
    await invoice.post();

    const payment = await invoice.pay({ totalAmount: 40 });
    await payment.settle({ applied: 40 });
    await payment.post();

    await invoice.assert.hasStatus("Partially Paid");
    await invoice.assert.owes(60);
  });

  test("a discount that would settle more than the invoice owes cannot be saved", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ unitCost: 10 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 10, supplierUnitPrice: 10 });
    await invoice.post();

    const payment = await invoice.pay();

    await payment.assert.cannotSettle({ applied: 100, discount: 10 });
  });
});
