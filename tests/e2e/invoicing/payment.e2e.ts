// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createApp } from "@carbon/testing/helpers";
import { inDays, thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("invoicing.payment", () => {
  test("the payment form clears the old rate on a currency switch and restores one for the base currency", async ({
    page,
    baseURL,
    ui
  }) => {
    const app = createApp(page, baseURL ?? "");
    await app.goto("/x/payments/new");
    const form = ui.form("payment");
    await form.choose("Currency", "Euro");
    await form.shows({ exchangeRate: "" });
    await form.type("Exchange Rate", 0.8);
    await form.shows({ exchangeRate: 0.8 });
    await form.choose("Currency", "US Dollar");
    await form.shows({ exchangeRate: 1 });
  });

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

  test("a payment voided on an earlier day reverses on that day, and its invoice is owed again", async ({
    carbon
  }) => {
    const yesterday = inDays(-1);
    // The company's books start this month: on its first day no earlier day
    // can take the void.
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
    // A payment dated yesterday cannot settle an invoice posted today.
    await invoice.changePostingDate(yesterday);
    const payment = await invoice.pay();
    await payment.dateOn(yesterday);
    await payment.post();
    await invoice.assert.hasStatus("Paid");

    await payment.void({ postingDate: yesterday });

    await payment.assert.hasStatus("Voided");
    await payment.assert.voidedOn(yesterday);
    await invoice.assert.hasStatus("Open");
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
