// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

// What the scheduler decides from these settings is proven beside it, in
// packages/planning/src/scheduling; these are the pages a planner sets them on.
test.describe("production.scheduling", () => {
  test("a work center set to run lights out keeps that setting", async ({
    carbon
  }) => {
    const workCenter = await carbon.workCenter.create({
      process: await carbon.setup.process(),
      operatingHours: "Lights Out (24×7)"
    });

    await workCenter.assert.runs("Lights Out (24×7)");
  });

  test("a location that requires staffing keeps that setting", async ({
    carbon
  }) => {
    const location = await carbon.location.create();

    await location.requireStaffing();

    await location.assert.requiresStaffing();
  });

  test("a released job's best case gives the day it would finish", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await job.assert.hasBestCase();
  });
});
