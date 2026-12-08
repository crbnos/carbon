// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { PROJECT_TEST_USER } from "@tests/helpers/project";
import { createServiceCompany } from "@tests/helpers/service-job";
import { expect, test } from "@tests/helpers/test";
import {
  SERVICE_DAY_HAS_CLOCK_TIME,
  setServiceJobDayHours
} from "~/modules/service/service.service";

test("My Time sets a day's total on a job through its one manual entry", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await company.addJob({ locationId });
  const setDay = (hours: number) =>
    setServiceJobDayHours(db, {
      companyId: company.companyId,
      userId: PROJECT_TEST_USER,
      employeeId: PROJECT_TEST_USER,
      serviceJobId: job.id,
      entryDate: "2026-10-01",
      hours
    });
  const day = () =>
    db
      .selectFrom("serviceJobTime")
      .select(["id", "hours", "startTime", "unitCost", "billable"])
      .where("serviceJobId", "=", job.id)
      .orderBy("createdAt")
      .execute();

  // A clock entry of 1.5 h and a new total of 3 h: 1.5 h manual.
  await db
    .insertInto("serviceJobTime")
    .values({
      serviceJobId: job.id,
      employeeId: PROJECT_TEST_USER,
      entryDate: "2026-10-01",
      startTime: "2026-10-01T08:00:00Z",
      endTime: "2026-10-01T09:30:00Z",
      hours: 1.5,
      companyId: company.companyId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();
  expect(await setDay(3)).toEqual({ saved: true, warning: null });
  expect(
    (await day()).map((row) => [Number(row.hours), row.startTime !== null])
  ).toEqual([
    [1.5, true],
    [1.5, false]
  ]);
  const manual = (await day())[1];
  expect(manual?.billable).toBe(true);

  // The saved day posts its cost: both closed entries at 40 per hour.
  expect((await day()).map((row) => Number(row.unitCost))).toEqual([40, 40]);
  const posted = async () => {
    const lines = await db
      .selectFrom("journalLine")
      .select((eb) => eb.fn.sum<number>("amount").as("amount"))
      .where("documentType", "=", "Service Job")
      .where("documentId", "=", job.id)
      .where("accountId", "=", company.account("cost-of-service"))
      .executeTakeFirstOrThrow();
    return Number(lines.amount ?? 0);
  };
  expect(await posted()).toBe(120);

  // The same manual entry is saved again, never a second one.
  expect(await setDay(4)).toEqual({ saved: true, warning: null });
  expect((await day()).map((row) => Number(row.hours))).toEqual([1.5, 2.5]);
  expect(await posted()).toBe(160);

  // Below the clock time: nothing is written.
  expect(await setDay(1)).toEqual({
    saved: false,
    warning: SERVICE_DAY_HAS_CLOCK_TIME
  });
  expect((await day()).map((row) => Number(row.hours))).toEqual([1.5, 2.5]);

  // Equal to the clock time: the manual entry goes.
  expect(await setDay(1.5)).toEqual({ saved: true, warning: null });
  expect((await day()).map((row) => Number(row.hours))).toEqual([1.5]);
  expect(await posted()).toBe(60);

  // A closed job takes no time.
  await db
    .updateTable("serviceJob")
    .set({ status: "Completed" })
    .where("id", "=", job.id)
    .execute();
  await expect(setDay(3)).rejects.toThrow(/closed/);
});
