// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDate } from "@carbon/utils/date";
import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

test.describe("sales.prototype-clin", () => {
  // A project, a contract, a job and a shipment, through their pages.
  test.describe.configure({ timeout: 300_000 });

  test("a part line is built by a job charged to its task, and delivered once a unit is made", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const project = await carbon.project.create({ customer });
    const task = await project.addTask();
    // Only a released project takes charges, a job's among them.
    await project.release();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const contract = await carbon.contract.create({ customer, project });
    const line = await contract.addPart({ part, quantity: 1, unitPrice: 1500 });
    await contract.confirmProject();
    await contract.assert.hasStatus("Active");

    const job = await contract.build(line, { task, quantity: 1 });
    await contract.assert.lineShows(
      line,
      job.readableId,
      "0 of 1 complete · Draft",
      "Nothing delivered yet."
    );
    await project.assert.taskHasJob(task, job, "0 of 1");
    await project.assert.taskEstimateHasJob(task, job);

    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();
    await job.complete(1);
    await project.assert.taskHasJob(task, job, "1 of 1");

    const shipment = await contract.deliver(line);
    await shipment.postDelivery();
    await shipment.assert.hasStatus("Posted");
    // A contract's delivery prints as a receiving report of what it shipped.
    await shipment.assert.prints("Receiving Report", part.readableId);
    // The one unit, delivered today.
    await contract.assert.lineShows(
      line,
      "1 of 1 complete · Completed",
      `1 · ${formatDate(inDays(0))}`
    );
  });

  test("a job added on a task is listed on it, and on the plan's tree", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const project = await carbon.project.create({ customer });
    const task = await project.addTask();
    await project.release();
    const part = await carbon.part.create({ replenishmentSystem: "Make" });

    const job = await project.addJob(task, { part, quantity: 2 });

    await job.assert.hasStatus("Draft");
    await project.assert.taskHasJob(task, job, "0 of 2");
  });

  test("an amendment adds a part to a project contract as a one-time line of one unit", async ({
    carbon
  }) => {
    const customer = await carbon.customer.create();
    const project = await carbon.project.create({ customer });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const contract = await carbon.contract.create({ customer, project });
    await contract.addPart({ part, quantity: 1, unitPrice: 1500 });
    await contract.confirmProject();
    const added = await carbon.part.create({ replenishmentSystem: "Make" });

    await contract.amendAddingPart(added);

    await contract.assert.amendmentAdds(added, "One-time", "1");
  });
});
