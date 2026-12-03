// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.demand-forecast", () => {
  test("a forecast keeps the quantity planned for each week", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });

    const forecast = await carbon.demandForecast.create({
      part,
      weeks: [12, 7]
    });

    await forecast.assert.listsWeeks([12, 7]);
    await forecast.assert.holdsWeeks([12, 7]);
  });
});
