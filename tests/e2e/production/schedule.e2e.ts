// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.schedule", () => {
  test("a released job is on the Forecast once it is regenerated", async ({
    carbon
  }) => {
    // A lights-out station is open now, so the operation lands today and the
    // Forecast's day view shows it, whatever day the test runs.
    const workCenter = await carbon.workCenter.create({
      process: await carbon.setup.process(),
      lightsOut: true
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({ job, workCenter });
    await job.release();

    await job.assert.isOnTheForecast();
  });
});
