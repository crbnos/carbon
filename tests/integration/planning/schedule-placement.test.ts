// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// Where a location's schedule run places work, read from the stored shifts,
// manning board and processes and written as bookings: the cases the
// placement unit tests cannot reach through the database.

import { runLocationSchedule } from "@packages/planning/src/scheduling/run-schedule";
import {
  type Company,
  createJob,
  createWorkCenter,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { afterEach, describe, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});

/** The schedule run of the company's location, at `now`. */
async function scheduleAt(
  company: Company,
  client: Parameters<typeof runLocationSchedule>[0]["client"],
  now: string
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  return runLocationSchedule({
    db: company.db,
    client,
    locationId: company.locationId,
    companyId: company.companyId,
    userId: USER
  });
}

/** A released job whose one operation needs a welder at `workCenterId`. */
async function weldingJob(
  company: Company,
  workCenterId: string,
  hours: { labor: number; machine: number }
) {
  const job = await createJob(company);
  const processId = `${company.prefix}-process-1`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("process")
      .set({ requiresAbility: true })
      .where("id", "=", processId)
      .execute();
    await trx
      .insertInto("ability")
      .values({
        id: `${company.prefix}-welding`,
        processId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ status: "Ready" })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({
        workCenterId,
        setupTime: 0,
        laborTime: hours.labor,
        laborUnit: "Total Hours",
        machineTime: hours.machine,
        machineUnit: "Total Hours",
        operationQuantity: 1
      })
      .where("id", "=", job.operationId)
      .execute();
  });
  return { ...job, abilityId: `${company.prefix}-welding` };
}

/** What the run booked for the operation, by resource, as ISO instants. */
async function bookings(company: Company, operationId: string) {
  const rows = await company.db
    .selectFrom("capacityReservation")
    .select(["resourceKind", "resourceId", "startAt", "endAt"])
    .where("companyId", "=", company.companyId)
    .where("operationId", "=", operationId)
    .where("isPlaceholder", "=", false)
    .orderBy("resourceKind")
    .execute();
  return rows.map((row) => ({
    resourceKind: row.resourceKind,
    resourceId: row.resourceId,
    startAt: new Date(row.startAt).toISOString(),
    endAt: new Date(row.endAt).toISOString()
  }));
}

describe("a location's schedule run", () => {
  // The location has no shifts, so a work center runs the stock week:
  // Monday to Friday, 08:00 to 16:00 in New York.
  test("starts machine-only work that comes up after closing when the machine opens", async ({
    company,
    client
  }) => {
    const workCenterId = await createWorkCenter(company);
    const job = await weldingJob(company, workCenterId, {
      labor: 0,
      machine: 4
    });

    // Friday 2027-01-08, 17:00 in New York: an hour after closing.
    await scheduleAt(company, client, "2027-01-08T22:00:00Z");

    // Monday 08:00 to 12:00 in New York, and nobody booked for it.
    expect(await bookings(company, job.operationId)).toEqual([
      {
        resourceKind: "WorkCenter",
        resourceId: workCenterId,
        startAt: "2027-01-11T13:00:00.000Z",
        endAt: "2027-01-11T17:00:00.000Z"
      }
    ]);
  });

  test("books a person mid night shift at the station the board gives that night", async ({
    company,
    client
  }) => {
    // Lights-out, so the machine is open at night.
    const workCenterId = await createWorkCenter(company);
    await company.db
      .updateTable("workCenter")
      .set({ alwaysOn: true })
      .where("id", "=", workCenterId)
      .execute();
    const job = await weldingJob(company, workCenterId, {
      labor: 2,
      machine: 0
    });
    const employeeId = `${company.prefix}-welder`;
    const shiftId = `${company.prefix}-night`;
    await withoutTriggers(company.db, async (trx) => {
      await trx
        .insertInto("employeeType")
        .values({
          id: `${company.prefix}-employee-type`,
          name: "Employee",
          companyId: company.companyId
        })
        .execute();
      await trx
        .insertInto("employee")
        .values({
          id: employeeId,
          companyId: company.companyId,
          employeeTypeId: `${company.prefix}-employee-type`,
          active: true
        })
        .execute();
      await trx
        .insertInto("employeeAbility")
        .values({
          employeeId,
          abilityId: job.abilityId,
          companyId: company.companyId
        })
        .execute();
      // Thursday 22:00 to Friday 06:00.
      await trx
        .insertInto("shift")
        .values({
          id: shiftId,
          name: "Night",
          startTime: "22:00",
          endTime: "06:00",
          thursday: true,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("employeeShift")
        .values({ employeeId, shiftId, companyId: company.companyId })
        .execute();
      // On the board at this station on Thursday, the night the shift starts.
      await trx
        .insertInto("peopleAssignment")
        .values({
          employeeId,
          workCenterId,
          date: "2027-01-07",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    // Friday 2027-01-08, 03:00 in New York: five hours into the shift.
    await scheduleAt(company, client, "2027-01-08T08:00:00Z");

    // Two hours from now, at the station of Thursday's board.
    const twoHours = {
      startAt: "2027-01-08T08:00:00.000Z",
      endAt: "2027-01-08T10:00:00.000Z"
    };
    expect(await bookings(company, job.operationId)).toEqual([
      { resourceKind: "WorkCenter", resourceId: workCenterId, ...twoHours },
      { resourceKind: "Employee", resourceId: employeeId, ...twoHours }
    ]);
  });
});
