// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("production.operation", { session: "user" }, () => {
  test("a job released in the ERP is made in the MES", async ({ carbon }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    const operation = await carbon.operation.create({
      job,
      process: "Machining"
    });
    await job.release();

    await operation.start();
    expect(await operation.timers()).toEqual([
      { type: "Labor", running: true }
    ]);

    await operation.logCompleted(5);
    expect(await operation.progress()).toMatchObject({ quantityComplete: 5 });
  });
});
