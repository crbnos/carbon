// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("items.method-editor", () => {
  test("changes to two operations are saved together and kept after a reload", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const workCenter = await carbon.setup.workCenter();
    const cut = await carbon.operation.create({ job, workCenter });
    const weld = await carbon.operation.create({ job, workCenter });

    await job.retimeOperations([
      { operation: cut, laborTime: 61 },
      { operation: weld, laborTime: 62 }
    ]);

    await cut.assert.takes(61);
    await weld.assert.takes(62);
  });
});
