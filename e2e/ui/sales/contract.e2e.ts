// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("sales.contract", { session: "user" }, () => {
  test("a service is contracted to a customer, through every step of the setup", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const contract = await carbon.contract.create({ customer });
    await contract.assert.matchesEntered();

    await contract.addService({ service: "Thermal Vacuum Test", rate: 250 });
    await contract.confirm();

    await contract.assert.hasStatus("Active");
    // 250.00 a month for the year a contract lasts.
    await contract.assert.hasValue(3000);
  });
});
