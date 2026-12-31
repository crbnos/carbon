// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("quality.inspection-plan-copy", () => {
  test("a new revision's plan copied from the plan of the revision before it shows that plan's characteristic", async ({
    carbon
  }) => {
    const before = await carbon.part.create();
    const revised = await carbon.part.create();
    const source = await carbon.inspectionPlan.create({ part: before });
    await source.addCharacteristic({ nominal: 42.5, tolerance: 0.25 });
    const plan = await carbon.inspectionPlan.create({ part: revised });

    await plan.copyFrom({ part: before, plan: source });

    // The editor that was open shows the copy, with no reload.
    await carbon.ui.sees("42.5");
    await plan.assert.hasCharacteristic({ nominal: 42.5 });
  });
});
