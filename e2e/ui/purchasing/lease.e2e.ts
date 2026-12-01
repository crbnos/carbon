// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("purchasing.lease", { session: "user" }, () => {
  test("a leased asset is set up step by step, and its first payment is invoiced", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();
    await supplier.requestApproval();
    await supplier.approve();
    const lease = await carbon.lease.create({ supplier });
    await lease.assert.matchesEntered();
    await lease.addAsset({ paymentAmount: 1500 });

    await lease.activate();
    await lease.assert.hasStatus("Active");

    await lease.invoice();
    await lease.assert.isInvoiced(1500);
  });
});
