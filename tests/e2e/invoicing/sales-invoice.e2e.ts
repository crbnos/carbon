// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("invoicing.sales-invoice", () => {
  test("a paid sales invoice is voided only once its payment is", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const { name: service } = await carbon.service.create();
    const invoice = await carbon.salesInvoice.create({ customer });
    await invoice.addLine({ service, quantity: 2, unitPrice: 100 });
    await invoice.post();
    const payment = await invoice.pay();
    await payment.post();
    await invoice.assert.hasStatus("Paid");

    await invoice.assert.cannotVoidWhilePaid();
    await invoice.assert.hasStatus("Paid");

    await payment.void();
    await invoice.void();
    await invoice.assert.hasStatus("Voided");
  });

  test("a sales invoice made on its own bills its customer in the customer's currency", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const invoice = await carbon.salesInvoice.create({ customer });

    await invoice.assert.hasStatus("Draft");
    // Filled from the customer, as the form left them.
    await invoice.assert.bills(customer.name, "US Dollar");
  });
});
