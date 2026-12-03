// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Carbon } from "../test.ts";
import { test } from "../test.ts";

/** A job with one operation at `workCenter`. */
async function assemblyJob(
  carbon: Carbon,
  workCenter: { name: string; process: string }
) {
  const part = await carbon.part.create({ replenishmentSystem: "Make" });
  const job = await carbon.job.create({ part, quantity: 5 });
  const operation = await carbon.operation.create({
    job,
    workCenter
  });
  await job.release();
  return { part, job, operation };
}

test.describe("production.operation-batch", { session: "user" }, () => {
  test("two jobs' operations are run as one batch, and each job's parts are put in stock", async ({
    carbon
  }) => {
    const process = await carbon.process.create({ batchable: true });
    const workCenter = await carbon.workCenter.create({
      process: process.name
    });
    const first = await assemblyJob(carbon, workCenter);
    const second = await assemblyJob(carbon, workCenter);
    const batch = await carbon.operationBatch.create({
      process: process.name,
      jobs: [first.job, second.job]
    });
    await batch.assert.hasStatus("Planned");

    await batch.release();
    await batch.assert.hasStatus("Released");
    await first.operation.start();
    await second.operation.completeBatch([
      { job: first.job, quantity: 5 },
      { job: second.job, quantity: 4 }
    ]);

    await batch.assert.hasStatus("Completed");
    await first.part.assert.hasStock(5);
    await second.part.assert.hasStock(4);
  });
});
