// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("accounting.depreciation-run", { session: "user" }, () => {
  test("an asset is depreciated for each month since it was bought, until its run is reversed", async ({
    carbon
  }) => {
    const asset = await carbon.fixedAsset.create({ usefulLifeMonths: 12 });
    await asset.assert.matchesEntered();
    await asset.assert.hasStatus("Draft");
    await asset.register({
      acquisitionCost: 1200,
      acquisitionDate: "2026-09-01",
      accumulatedDepreciation: 0,
      depreciationStartDate: "2026-09-01"
    });
    await asset.assert.hasStatus("Active");
    const run = await carbon.depreciationRun.create();
    await run.recalculate();

    await run.post();
    await run.assert.hasStatus("Posted");
    // 1200 over 12 months, for September and October.
    await asset.assert.hasDepreciated(200);

    await run.reverse();
    await run.assert.hasStatus("Draft");
    await asset.assert.hasDepreciated(0);
  });
});
