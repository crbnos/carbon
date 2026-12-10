// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays, thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("purchasing.lease", () => {
  // In order: a period has one draft lease run, and a run takes every lease.
  test.describe.configure({ mode: "default" });

  test("a leased asset is set up step by step, and its first payment is invoiced", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const lease = await carbon.lease.create({ supplier });
    await lease.assert.matchesEntered();
    await lease.addAsset({ paymentAmount: 1500 });

    await lease.activate();
    await lease.assert.hasStatus("Active");

    await lease.invoice();
    await lease.assert.isInvoiced(1500);
  });

  test("a posted lease invoice that is voided puts its payment back to be invoiced", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    const lease = await carbon.lease.create({ supplier });
    await lease.addAsset({ paymentAmount: 1500 });
    await lease.activate();
    await lease.invoice();

    const invoice = await lease.openInvoice();
    await invoice.post();
    await invoice.assert.hasStatus("Open");
    await invoice.void();
    await invoice.assert.hasStatus("Voided");
    await lease.assert.isPending();
  });

  test("a lease run puts every active lease's month on the books, after which one asset can end", async ({
    carbon
  }) => {
    const supplier = await carbon.approvedSupplier();
    // Its first lease month ends with this calendar month, so this month's
    // run has it due whatever day the test runs.
    const lease = await carbon.lease.create({
      supplier,
      commencementDate: thisMonthStart()
    });
    const ended = await lease.addAsset({ paymentAmount: 1500 });
    const kept = await lease.addAsset({ paymentAmount: 900 });
    await lease.activate();
    const leaseId = await lease.readableId();

    const run = await carbon.leaseRun.create({ date: inDays(0) });
    await run.assert.lists(leaseId);
    await run.post();
    await run.assert.hasStatus("Posted");

    await lease.terminate(ended);
    await lease.assert.assetHasStatus(ended, "Terminated");
    await lease.assert.assetHasStatus(kept, "Active");
    await lease.assert.hasStatus("Active");
  });
});
