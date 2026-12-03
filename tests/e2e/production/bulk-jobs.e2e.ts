// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("production.bulk-jobs", { session: "user" }, () => {
  test("a quantity is split over jobs due evenly between two dates", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });

    const jobs = await carbon.bulkJobs.create({
      part,
      totalQuantity: 6,
      quantityPerJob: 2,
      dueDateOfFirstJob: inDays(10),
      dueDateOfLastJob: inDays(20)
    });

    await jobs.assert.areDue([inDays(10), inDays(15), inDays(20)]);
  });
});
