// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("purchasing.supplier", { session: "user" }, () => {
  test("a new supplier, its location and its contact are saved as entered", async ({
    carbon
  }) => {
    const supplier = await carbon.supplier.create();

    await supplier.assert.matchesEntered();
  });

  test("an approved supplier can be ordered from", async ({ carbon }) => {
    const supplier = await carbon.supplier.create();
    await supplier.assert.hasStatus("Pending");

    await supplier.requestApproval();
    await supplier.approve();

    await supplier.assert.hasStatus("Active");
  });
});
