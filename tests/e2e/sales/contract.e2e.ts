// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

// In order: a contract confirmed while a run is open leaves the run out of date.
const inOrder = { session: "user", parallel: false } as const;

test.describe("sales.contract", inOrder, () => {
  test("a service is contracted to a customer, through every step of the setup", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    await contract.assert.matchesEntered();

    const { name } = await carbon.service.create();
    await contract.addService({ service: name, rate: 250 });
    await contract.confirm();

    await contract.assert.hasStatus("Active");
    // 250.00 a month for the year a contract lasts.
    await contract.assert.hasValue(3000);
  });

  test("a contract's month is recognized by a run, until the run is reversed", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    const { name } = await carbon.service.create();
    await contract.addService({ service: name, rate: 250 });
    await contract.confirm();
    const invoice = await contract.invoice();
    await invoice.post();
    await contract.assert.hasMonth(inDays(0), "Planned");

    const run = await carbon.revenueRun.create({ date: inDays(0) });
    await run.recalculate();
    await run.post();
    await run.assert.hasStatus("Posted");
    await contract.assert.hasMonth(inDays(0), "Recognized");

    await run.reverse();
    await run.assert.hasStatus("Draft");
    await contract.assert.hasMonth(inDays(0), "Planned");
    await run.delete();
  });
});
