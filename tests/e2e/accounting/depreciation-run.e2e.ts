// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { thisMonthStart } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("accounting.depreciation-run", () => {
  // In order: a company has one month of runs, and each test starts from the
  // run the one before left.
  test.describe.configure({ mode: "default" });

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

  test("a draft run posts only once it is recalculated for an asset registered since", async ({
    carbon
  }) => {
    const asset = await carbon.fixedAsset.create({ usefulLifeMonths: 12 });
    await asset.register({
      acquisitionCost: 1200,
      acquisitionDate: thisMonthStart(),
      accumulatedDepreciation: 0,
      depreciationStartDate: thisMonthStart()
    });
    // The month's draft, left by the run reversed before.
    const period = await carbon.periodClose.create();
    const run = await period.draftDepreciationRun();

    await run.assert.cannotPost(
      /is out of date with the fixed assets; recalculate it before posting$/
    );

    await run.recalculate();
    await run.post();
    await run.assert.hasStatus("Posted");
    await asset.assert.hasDepreciated(100);
  });

  test("the period close makes the run for an asset its posted run left out", async ({
    carbon
  }) => {
    const asset = await carbon.fixedAsset.create({ usefulLifeMonths: 12 });
    await asset.register({
      acquisitionCost: 1200,
      acquisitionDate: thisMonthStart(),
      accumulatedDepreciation: 0,
      depreciationStartDate: thisMonthStart()
    });
    const period = await carbon.periodClose.create();
    await period.assert.hasDepreciationDue();

    const run = await period.createDepreciationRun();
    await run.assert.hasStatus("Draft");
    await run.post();

    await asset.assert.hasDepreciated(100);
  });
});
