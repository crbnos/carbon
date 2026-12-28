// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { unique } from "@carbon/testing/helpers";
import { inDays, thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("invoicing.purchase-invoice", () => {
  test("an invoice with no order receives its part when it is posted", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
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

  test("a serial part billed without an order enters stock on receipt and leaves on invoice void", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ itemTrackingType: "Serial" });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 2, supplierUnitPrice: 9 });

    const receipt = await invoice.postForReceipt();
    await receipt.assert.hasStatus("Draft");
    await part.assert.hasStock(0);
    await receipt.enterSerials(part, [unique("SN"), unique("SN")]);
    await receipt.post();
    await receipt.assert.hasStatus("Posted");
    await part.assert.hasStock(2);

    await invoice.void();
    await invoice.assert.hasStatus("Voided");
    await receipt.assert.hasStatus("Voided");
    await part.assert.hasStock(0);
  });

  test("a Draft invoice posts its line's new price and its shipping cost", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 6, supplierUnitPrice: 4.5 });

    await invoice.repriceLine(part, 5);
    await invoice.chargeShipping(3);
    await invoice.post();

    // 6 x 5.00 is stock, and the 3.00 of shipping is spread onto it: 33.00
    // owed to the supplier.
    await invoice.assert.hasJournal({
      "1210": { debit: 33 },
      "2010": { credit: 33 }
    });
  });

  test("a posted invoice offers no way to change its lines or shipping cost", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ unitCost: 4.5 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 6, supplierUnitPrice: 4.5 });
    await invoice.post();

    await invoice.assert.cannotChange(part);
  });

  test("a posted invoice moves to another posting date, stays open and is then paid in full", async ({
    carbon
  }) => {
    const today = inDays(0);
    const yesterday = inDays(-1);
    // The company's books start this month: on its first day no earlier day
    // can take the invoice.
    test.skip(yesterday < thisMonthStart(), "no earlier day in the books");
    const supplier = await carbon.approvedSupplier();
    const service = await carbon.service.create();
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addServiceLine({
      service,
      quantity: 1,
      supplierUnitPrice: 60
    });
    await invoice.post();
    await invoice.assert.hasStatus("Open");

    await invoice.changePostingDate(yesterday);

    await invoice.assert.movedTo({ from: today, to: yesterday });
    await invoice.assert.hasStatus("Open");

    // The payment reads what the invoice still carries from its ledger.
    const payment = await invoice.pay();
    await payment.post();
    await invoice.assert.hasStatus("Paid");
    // 60.00 owed, paid in cash.
    await payment.assert.hasJournal({
      "2010": { debit: 60 },
      "1010": { credit: 60 }
    });
  });

  test("voiding its payment owes the invoice again, once it is confirmed", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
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

  test("a payment short of the invoice settles it with a discount and a write-off", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const part = await carbon.part.create({ unitCost: 10 });
    const invoice = await carbon.purchaseInvoice.create({ supplier });
    await invoice.addLine({ part, quantity: 10, supplierUnitPrice: 10 });
    await invoice.post();

    const payment = await invoice.pay({ totalAmount: 90 });
    await payment.settle({ applied: 90, discount: 5, writeOff: 5 });
    await payment.post();

    await invoice.assert.hasStatus("Paid");
    // 100.00 owed: 90.00 of cash, 5.00 of discount and 5.00 written off.
    await payment.assert.hasJournal({
      "2010": { debit: 100 },
      "1010": { credit: 90 },
      "5080": { credit: 5 },
      "4130": { credit: 5 }
    });
  });
});
