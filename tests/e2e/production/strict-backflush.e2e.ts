// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.strict-backflush", () => {
  test("under strict backflush a job is released only with a storage unit for each material, and an operation never draws a short one", async ({
    carbon
  }) => {
    const workCenter = await carbon.setup.workCenter();
    // Bought parts with no stock: one with no storage unit of its own, one
    // kept in the location's storage unit.
    const unplaced = await carbon.part.create({
      defaultStorageUnitId: undefined
    });
    const placed = await carbon.part.create();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const unreleasable = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({ job: unreleasable, workCenter });
    await unreleasable.addMaterial({ part: unplaced, quantity: 1 });
    const short = await carbon.job.create({ part, quantity: 1 });
    const operation = await carbon.operation.create({ job: short, workCenter });
    await short.addMaterial({ part: placed, quantity: 1 });

    // It is the whole company's: put back whatever happens.
    await carbon.settings.strictBackflush(true);
    try {
      await unreleasable.assert.cannotReleaseWithout([unplaced.readableId]);

      await short.release();
      await operation.start();
      await operation.assert.refusesToLogCompleted(
        1,
        /^Not enough .+: need 1, have 0$/
      );
    } finally {
      await carbon.settings.strictBackflush(false);
    }
  });
});
