// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { test } from "../test.ts";

test.describe("production.operation", { session: "user" }, () => {
  test("a job released in the ERP is made in the MES", async ({ carbon }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    // One work center does this in the demo company, and it is running: the
    // scheduler may place Machining on one that is down for maintenance.
    const operation = await carbon.operation.create({
      job,
      process: "PCB Assembly"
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
