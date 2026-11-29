// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An employee can belong to several companies, and RLS then shows the rows of
// all of them, so the MES reads and writes of a service job filter by the
// session's company themselves. The two companies here hold the same ids at
// the same location: only that filter tells their rows apart.

import { expect } from "vitest";
import {
  getOpenServiceJobsByLocation,
  getOpenServiceJobsCount,
  getRunningServiceClock,
  getServiceJob,
  getServiceJobItems,
  getServiceJobsAssignedTo,
  getServiceJobTime,
  getServiceTimeWeek,
  saveServiceDayHours,
  stopServiceClock,
  updateServiceJobFields,
  updateServiceJobStatus
} from "@mes/services/service.service";
import {
  alwaysPostFixture,
  type Fixture,
  seed,
  USER
} from "../fixtures/always-post";
import { postgrestTest } from "../fixtures/local-supabase";

const DAY = "2026-10-01";
const WEEK = { from: "2026-09-28", to: "2026-10-04" };

/** One job with time, a running clock, an item and an assignment of `USER`,
 *  under ids that `key` alone decides. */
async function addJob(
  f: Fixture,
  key: string,
  args: {
    readableId: string;
    locationId: string;
    assigned: boolean;
    clock: boolean;
  }
) {
  await seed(f, async (trx) => {
    await trx
      .insertInto("serviceJob")
      .values({
        id: key,
        serviceJobId: args.readableId,
        customerId: f.customerId,
        locationId: args.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("serviceJobTime")
      .values({
        id: `${key}-manual`,
        serviceJobId: key,
        employeeId: USER,
        entryDate: DAY,
        hours: 2,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    if (args.clock) {
      await trx
        .insertInto("serviceJobTime")
        .values({
          id: `${key}-clock`,
          serviceJobId: key,
          employeeId: USER,
          entryDate: "2026-10-02",
          startTime: "2026-10-02T13:00:00Z",
          hours: 0,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("serviceJobItem")
      .values({
        id: `${key}-item`,
        serviceJobId: key,
        lineType: "Charge",
        itemId: f.serviceId,
        quantity: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    if (args.assigned) {
      await trx
        .insertInto("serviceJobAssignment")
        .values({
          serviceJobId: key,
          employeeId: USER,
          scheduledDate: DAY,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("serviceJob")
        .set({ assignee: USER })
        .where("id", "=", key)
        .where("companyId", "=", f.companyId)
        .execute();
    }
  });
}

/** The session's company with one unassigned job, and another company with
 *  the same job assigned to the same employee. */
async function twoCompanies(clock: { mine: boolean }) {
  const mine = await alwaysPostFixture();
  const other = await alwaysPostFixture();
  const jobId = `${mine.prefix}-sj`;
  for (const f of [mine, other]) {
    await addJob(f, jobId, {
      readableId: f === mine ? "SJ-MINE" : "SJ-OTHER",
      locationId: mine.locationId,
      assigned: f === other,
      clock: f === other || clock.mine
    });
    await seed(f, async (trx) => {
      await trx
        .updateTable("companySettings")
        .set({ serviceLaborCostRate: 40 })
        .where("id", "=", f.companyId)
        .execute();
    });
  }
  /** What the other company's job, hours and clock read now. */
  const otherRows = async () => ({
    job: await other.db
      .selectFrom("serviceJob")
      .select(["status", "repairable"])
      .where("id", "=", jobId)
      .where("companyId", "=", other.companyId)
      .executeTakeFirst(),
    time: await other.db
      .selectFrom("serviceJobTime")
      .select(["id", "hours", "endTime"])
      .where("companyId", "=", other.companyId)
      .orderBy("id")
      .execute()
  });
  return {
    mine,
    other,
    jobId,
    otherRows,
    async cleanup() {
      await mine.cleanup();
      await other.cleanup();
    }
  };
}

const readableIds = (read: { data: { serviceJobId: string }[] | null }) =>
  read.data?.map((job) => job.serviceJobId);

postgrestTest(
  "MES service job reads show the session's company only",
  async (client) => {
    const f = await twoCompanies({ mine: false });
    try {
      const { companyId, locationId } = f.mine;
      const read = {
        byLocation: readableIds(
          await getOpenServiceJobsByLocation(client, companyId, locationId)
        ),
        count: (await getOpenServiceJobsCount(client, companyId, locationId))
          .count,
        assigned: readableIds(
          await getServiceJobsAssignedTo(client, companyId, USER, DAY)
        ),
        job: (await getServiceJob(client, companyId, f.jobId)).data
          ?.serviceJobId,
        time: (await getServiceJobTime(client, companyId, f.jobId)).data?.map(
          (entry) => entry.id
        ),
        items: (await getServiceJobItems(client, companyId, f.jobId)).data?.map(
          (line) => line.item?.id
        ),
        clock: await getRunningServiceClock(client, {
          employeeId: USER,
          companyId
        }).then(({ data }) => data?.id ?? null)
      };
      expect(read).toEqual({
        byLocation: ["SJ-MINE"],
        count: 1,
        assigned: [],
        job: "SJ-MINE",
        time: [`${f.jobId}-manual`],
        items: [f.mine.serviceId],
        clock: null
      });
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "My Time lists the session's company's hours, assignments and open jobs only",
  async (client) => {
    const f = await twoCompanies({ mine: false });
    try {
      const { companyId } = f.mine;
      // An assignment alone puts a job in the week: here, the other company's.
      await f.mine.db
        .deleteFrom("serviceJobTime")
        .where("companyId", "=", companyId)
        .execute();
      const week = await getServiceTimeWeek(client, {
        companyId,
        employeeId: USER,
        ...WEEK
      });
      expect({
        rows: week.rows.map((row) => row.job.serviceJobId),
        jobs: week.jobs.map((job) => job.serviceJobId),
        error: week.error
      }).toEqual({ rows: [], jobs: ["SJ-MINE"], error: null });
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "MES service job writes leave another company's rows alone",
  async (client) => {
    const f = await twoCompanies({ mine: true });
    try {
      const { companyId } = f.mine;
      const before = await f.otherRows();
      const day = { companyId, userId: USER, employeeId: USER, entryDate: DAY };

      const clock = await stopServiceClock(client, {
        employeeId: USER,
        companyId,
        updatedBy: USER
      });
      expect(clock.data?.id).toBe(`${f.jobId}-clock`);
      const job = { serviceJobId: f.jobId, companyId, updatedBy: USER };
      for (const write of [
        await updateServiceJobStatus(client, { ...job, status: "In Progress" }),
        await updateServiceJobFields(client, {
          ...job,
          values: { repairable: true }
        })
      ]) {
        expect(write).toMatchObject({ data: { id: f.jobId }, error: null });
      }
      // Changes the day's manual entry, then removes it.
      for (const hours of [3, 0]) {
        expect(
          await saveServiceDayHours(client, {
            ...day,
            serviceJobId: f.jobId,
            hours
          })
        ).toEqual({ data: { saved: true, warning: null }, error: null });
      }

      expect(await f.otherRows()).toEqual(before);
      expect(
        (await getServiceJobTime(client, companyId, f.jobId)).data?.map(
          (entry) => entry.id
        )
      ).toEqual([`${f.jobId}-clock`]);
    } finally {
      await f.cleanup();
    }
  }
);

postgrestTest(
  "My Time saves no hours on another company's job",
  async (client) => {
    const f = await twoCompanies({ mine: false });
    try {
      await addJob(f.other, `${f.jobId}-2`, {
        readableId: "SJ-OTHER-2",
        locationId: f.mine.locationId,
        assigned: true,
        clock: false
      });
      const saved = await saveServiceDayHours(client, {
        companyId: f.mine.companyId,
        userId: USER,
        employeeId: USER,
        serviceJobId: `${f.jobId}-2`,
        entryDate: DAY,
        hours: 5
      });
      expect(saved.data).toBeNull();
      expect(saved.error?.cause).toBeUndefined();
      expect(
        await f.mine.db
          .selectFrom("serviceJobTime")
          .select("id")
          .where("companyId", "=", f.mine.companyId)
          .execute()
      ).toEqual([{ id: `${f.jobId}-manual` }]);
    } finally {
      await f.cleanup();
    }
  }
);
