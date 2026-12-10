// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.planning", () => {
  test("making a suggestion makes a planned job of it, released from the drawer", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    // It starts this week and takes a week to make, so it would start before
    // today and is rescheduled from today before it is made.
    await part.setLeadTime(7);
    await part.reorderAt({ point: 10, quantity: 25 });
    await part.recalculatePlanning();

    await part.orderFromPlanning("production");
    await part.assert.drawerShows("production", /^J\d{6}$/);

    // A job is released only with work to do.
    await carbon.operation.create({
      job: await part.plannedJob(),
      workCenter: await carbon.setup.workCenter()
    });
    await part.releaseFromPlanning();
    await part.assert.plannedJobIs("Released");
  });
});
