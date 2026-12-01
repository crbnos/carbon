// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("invoicing.purchase-invoice", { session: "user" }, () => {
  test("an invoice with no order receives its part when it is posted", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 6, supplierUnitPrice: 4.5 });
    await invoice.assert.hasStatus("Draft");

    await invoice.post();

    await part.assert.hasStock(6);
    // 6 x 4.50 is stock, owed to the supplier.
    await invoice.assert.hasJournal({
      "1210": { debit: 27 },
      "2010": { credit: 27 }
    });
  });

  test("voiding its payment owes the invoice again, once it is confirmed", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 6, supplierUnitPrice: 4.5 });
    await invoice.post();
    const payment = await invoice.pay();
    await payment.post();
    await invoice.assert.hasStatus("Paid");

    await payment.startToVoid();
    await payment.assert.hasStatus("Posted");

    await payment.void();
    await payment.assert.hasStatus("Voided");
    await invoice.assert.hasStatus("Open");
  });
});
