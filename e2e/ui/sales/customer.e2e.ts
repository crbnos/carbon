// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("sales.customer", { session: "user" }, () => {
  test("a new customer, its location and its contact are saved as entered", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();

    expect(await customer.saved()).toEqual(customer.entered);
  });
});
