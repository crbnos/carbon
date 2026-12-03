// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

// Machine time comes from a machine monitor (Sense), which no test reaches:
// what Carbon does with what it reports is in
// tests/integration/integrations/oee-sync*.test.ts.
test.describe("production.machine-time", () => {
  test("a company with no machine monitor has no machine time to review", async ({
    carbon
  }) => {
    await carbon.machineTime.assert.hasNothingToReview();
  });

  test("Sense asks for its API key and environment before it installs", async ({
    carbon
  }) => {
    await carbon.settings.assert.asksToInstallSense();
  });
});
