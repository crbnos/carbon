// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("production.operation", () => {
  test("a new operation stays open after its first save, its steps unlocked", async ({
    carbon,
    ui
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 1 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });

    await expect(ui.named("Steps")).toBeEnabled();
  });

  test("a job released in the ERP is made in the MES", async ({ carbon }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await operation.start();
    await operation.logCompleted(3);

    await operation.assert.hasProgressInMes({
      timer: /^Labor running/,
      completed: "3 of 5"
    });
  });
});
