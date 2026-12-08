// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("purchasing.open-ended-lease", () => {
  // An open-ended lease can be ended on notice, so it is short-term: only a
  // company that expenses short-term leases as paid can activate one.
  test("an open-ended lease is activated only under the short-term expedient, as a short-term lease", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const lease = await carbon.lease.create({ supplier, openEnded: true });
    const asset = await lease.addAsset({ paymentAmount: 800 });

    // It is the whole company's: put back what a new company has, whatever happens.
    await carbon.settings.leaseShortTermExpedient(false);
    try {
      await lease.assert.cannotActivate(
        "The short-term lease expedient is off"
      );
      await lease.openRefusingSetting(
        "Short-Term Lease Expedient in Settings → Accounting"
      );
      await carbon.settings.assert.showsLeaseExpedient(false);
    } finally {
      await carbon.settings.leaseShortTermExpedient(true);
    }

    await lease.activate();
    await lease.assert.hasStatus("Active");
    await lease.assert.assetHasStatus(asset, "Short-Term");
  });
});
