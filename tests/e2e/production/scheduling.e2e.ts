// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inDays } from "../records/made-up.ts";
import { test } from "../test.ts";

// What the scheduler decides from these settings is proven beside it, in
// packages/planning/src/scheduling; these are the pages a planner sets them on.
test.describe("production.scheduling", () => {
  test("a work center set to run lights out keeps that setting, and has every hour of the week", async ({
    carbon
  }) => {
    const workCenter = await carbon.workCenter.create({
      process: await carbon.setup.process(),
      operatingHours: "Lights Out (24×7)"
    });

    await workCenter.assert.runs("Lights Out (24×7)");
    // 24 x 7, in a week far ahead that nothing is scheduled in and no clock
    // change falls in.
    await workCenter.assert.isFree(168, { monday: "2030-01-07" });
  });

  test("a location that requires staffing keeps that setting", async ({
    carbon
  }) => {
    const location = await carbon.location.create();

    await location.requireStaffing();

    await location.assert.requiresStaffing();
  });

  test("a released job is on the Forecast once it is regenerated", async ({
    carbon
  }) => {
    // A lights-out station is open now, so the operation lands today and the
    // Forecast's day view shows it, whatever day the test runs.
    const workCenter = await carbon.workCenter.create({
      process: await carbon.setup.process(),
      operatingHours: "Lights Out (24×7)"
    });
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({ job, workCenter });
    await job.release();

    await job.assert.isOnTheForecast();
  });

  test("a released job is on the Operations and Dates boards", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await job.assert.isOnTheOperationsBoard();
    await job.assert.isOnTheDatesBoard();
  });

  test("a person put at a station on the People board stays there", async ({
    carbon
  }) => {
    const workCenter = await carbon.setup.workCenter();
    const person = await carbon.employee.create();

    await person.scheduleAt(workCenter);

    await person.assert.isScheduledAt(workCenter);
  });

  test("a released job's best case gives the day it would finish", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const job = await carbon.job.create({ part, quantity: 5 });
    await carbon.operation.create({
      job,
      workCenter: await carbon.setup.workCenter()
    });
    await job.release();

    await job.assert.hasBestCase();
  });

  test("an operation shows the day it is projected to finish, and says when that is past its target", async ({
    carbon
  }) => {
    const part = await carbon.part.create({ replenishmentSystem: "Make" });
    const workCenter = await carbon.setup.workCenter();
    const onTime = await carbon.job.create({
      part,
      quantity: 5,
      dueDate: inDays(90)
    });
    const late = await carbon.job.create({
      part,
      quantity: 5,
      dueDate: inDays(-1)
    });
    const onTimeOperation = await carbon.operation.create({
      job: onTime,
      workCenter
    });
    const lateOperation = await carbon.operation.create({
      job: late,
      workCenter
    });

    // Releasing schedules the job's location.
    await onTime.release();
    await late.release();

    await onTimeOperation.assert.isProjected({ behindTarget: false });
    await lateOperation.assert.isProjected({ behindTarget: true });
  });
});
