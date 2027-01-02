// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.planning-run", () => {
  test("an MRP run lists the part it planned and the action it asked for, its number opening the part in Material Planning", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Buy" });
    await part.reorderAt({ point: 10, quantity: 25 });
    await part.recalculatePlanning();

    await part.assert.changedByPlanningRun("purchasing");
  });
});
