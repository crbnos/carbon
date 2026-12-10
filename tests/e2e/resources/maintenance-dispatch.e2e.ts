// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("resources.maintenance-dispatch", () => {
  test("a dispatch for a work center opens with what was reported, and is worked to completion", async ({
    carbon
  }) => {
    const dispatch = await carbon.maintenanceDispatch.create({
      priority: "High",
      severity: "OEM Required",
      source: "Reactive"
    });
    await dispatch.assert.hasStatus("Open");
    await dispatch.assert.matchesEntered();

    await dispatch.start();
    await dispatch.assert.hasStatus("In Progress");
    await dispatch.complete();
    await dispatch.assert.hasStatus("Completed");
  });
});
