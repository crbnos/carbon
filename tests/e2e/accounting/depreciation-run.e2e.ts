// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("accounting.depreciation-run", { session: "user" }, () => {
  test("an asset is depreciated for the month of a run, until the run is reversed", async ({
    carbon
  }) => {
    const asset = await carbon.fixedAsset.create({ usefulLifeMonths: 12 });
    await asset.assert.matchesEntered();
    await asset.assert.hasStatus("Draft");
    // Bought on the first day of the month the run depreciates.
    await asset.register({
      acquisitionCost: 1200,
      acquisitionDate: thisMonthStart(),
      accumulatedDepreciation: 0,
      depreciationStartDate: thisMonthStart()
    });
    await asset.assert.hasStatus("Active");
    // A run is made only once something can be depreciated.
    const run = await carbon.depreciationRun.create();
    await run.recalculate();

    await run.post();
    await run.assert.hasStatus("Posted");
    // 1200 over 12 months, for one of them.
    await asset.assert.hasDepreciated(100);

    await run.reverse();
    await run.assert.hasStatus("Draft");
    await asset.assert.hasDepreciated(0);
  });
});
