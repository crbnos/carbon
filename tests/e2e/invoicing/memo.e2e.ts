// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("invoicing.memo", { session: "user" }, () => {
  test("a customer's credit is posted, and voiding it takes it back", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const memo = await carbon.memo.create({
      customer,
      direction: "Credit",
      netAmount: 25
    });
    await memo.assert.matchesEntered();
    await memo.assert.hasStatus("Draft");

    await memo.post();
    await memo.assert.hasStatus("Posted");
    // 25.00 less is owed by the customer.
    await memo.assert.hasJournal({ "1110": { credit: 25 } });

    await memo.void();
    await memo.assert.hasStatus("Voided");
  });

  test("a debit to a supplier lowers what it is owed", async ({ carbon }) => {
    const supplier = await carbon.supplier.create();
    const memo = await carbon.memo.create({
      supplier,
      direction: "Debit",
      netAmount: 25
    });

    await memo.post();

    await memo.assert.hasStatus("Posted");
    await memo.assert.hasJournal({ "2010": { debit: 25 } });
  });
});
