// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("purchasing.planning", () => {
  test("a bought part with no stock is suggested an order of its reorder quantity", async ({
    carbon
  }) => {
    const part = await carbon.part.create();
    await part.reorderAt({ point: 10, quantity: 25 });

    await part.recalculatePlanning();

    // None in stock is under the reorder point of 10, and one order of 25
    // lifts it above.
    await part.assert.isPlanned("purchasing", /^Order 25$/);
  });
});
