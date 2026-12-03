// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("resources.training", () => {
  // Employees open a training only while it is active.
  test("a training is a draft until published, and archiving it ends that", async ({
    carbon
  }) => {
    const training = await carbon.training.create();
    await training.assert.hasStatus("Draft");

    await training.publish();
    await training.assert.hasStatus("Active");

    await training.archive();
    await training.assert.hasStatus("Archived");
  });
});
