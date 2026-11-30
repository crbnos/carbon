// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "../test.ts";

test.describe("production.job", { session: "user" }, () => {
  test("a new job is a draft until it is released", async ({ erp }) => {
    const part = await erp.part.create({ replenishmentSystem: "Make" });
    const job = await erp.job.create({ part, quantity: 5 });
    expect(await job.progress()).toEqual({
      status: "Draft",
      quantity: 5,
      quantityComplete: 0
    });

    await job.addOperation({ process: "Machining" });
    await job.release();

    expect((await job.progress()).status).toBe("Ready");
  });

  test("completing a job puts what was made in stock", async ({ erp }) => {
    const part = await erp.part.create({ replenishmentSystem: "Make" });
    const job = await erp.job.create({ part, quantity: 5 });
    await job.addOperation({ process: "Machining" });
    await job.release();

    await job.complete(5);

    expect(await job.progress()).toEqual({
      status: "Completed",
      quantity: 5,
      quantityComplete: 5
    });
    // The part exists nowhere but this job, so its whole stock is what the job made.
    expect(await part.stock()).toBe(5);
  });

  test("a cancelled job puts nothing in stock", async ({ erp }) => {
    const part = await erp.part.create({ replenishmentSystem: "Make" });
    const job = await erp.job.create({ part, quantity: 5 });
    await job.addOperation({ process: "Machining" });
    await job.release();

    await job.cancel();

    expect((await job.progress()).status).toBe("Cancelled");
    expect(await part.stock()).toBe(0);
  });
});
