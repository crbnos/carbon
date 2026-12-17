// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

//
// The People board splits one person's shift across stations, so the board
// keeps one row per person, day, shift and station.

import {
  createCompany,
  type Company,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  movePeopleAssignmentCell,
  movePeopleWeek,
  restorePeopleAssignments,
  setPeopleDay,
  upsertPeopleAssignment
} from "~/modules/production/production.service";

const DAY = "2026-03-02";
const NEXT_DAY = "2026-03-03";

async function peopleFixture(db: Db) {
  const f = await createCompany(db);
  await seedBatch(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    const employeeTypeId = `${f.prefix}-employee-type`;
    await trx
      .insertInto("employeeType")
      .values({ id: employeeTypeId, name: "Employee", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: USER,
        companyId: f.companyId,
        employeeTypeId,
        active: true
      })
      .execute();
  });
  const [first, second] = await f.db
    .insertInto("workCenter")
    .values(
      ["Lathe", "Mill"].map((name) => ({
        name: `${f.prefix} ${name}`,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      }))
    )
    .returning("id")
    .execute();
  return { f, lathe: first.id, mill: second.id };
}

async function dayRows(company: Company, date: string) {
  const rows = await company.db
    .selectFrom("peopleAssignment")
    .select(["workCenterId", "hours"])
    .where("companyId", "=", company.companyId)
    .where("employeeId", "=", USER)
    .where("date", "=", date)
    .execute();
  return rows
    .map((row) => ({
      workCenterId: row.workCenterId,
      hours: row.hours === null ? null : Number(row.hours)
    }))
    .sort((a, b) => a.workCenterId.localeCompare(b.workCenterId));
}

function byStation(rows: { workCenterId: string; hours: number | null }[]) {
  return [...rows].sort((a, b) => a.workCenterId.localeCompare(b.workCenterId));
}

test("the day editor saves one shift split across two stations", async ({
  db
}) => {
  const { f, lathe, mill } = await peopleFixture(db);
  const rows = [
    { workCenterId: lathe, hours: 4 },
    { workCenterId: mill, hours: 4 }
  ];
  await setPeopleDay(f.db, USER, {
    companyId: f.companyId,
    locationId: f.locationId,
    employeeId: USER,
    date: DAY,
    shiftId: null,
    note: null,
    overtimeHours: 0,
    rows
  });
  expect(await dayRows(f, DAY)).toEqual(byStation(rows));
});

test("a free-hours remainder dragged to a second station is saved", async ({
  db
}) => {
  const { f, lathe, mill } = await peopleFixture(db);
  await f.db
    .insertInto("peopleAssignment")
    .values({
      companyId: f.companyId,
      locationId: f.locationId,
      workCenterId: lathe,
      employeeId: USER,
      date: DAY,
      shiftId: null,
      hours: 5,
      createdBy: USER
    })
    .execute();

  await upsertPeopleAssignment(f.db, {
    companyId: f.companyId,
    locationId: f.locationId,
    workCenterId: mill,
    employeeId: USER,
    date: DAY,
    shiftId: null,
    hours: 3,
    createdBy: USER
  });

  expect(await dayRows(f, DAY)).toEqual(
    byStation([
      { workCenterId: lathe, hours: 5 },
      { workCenterId: mill, hours: 3 }
    ])
  );
});

test("a matrix move onto a day at another station splits that day", async ({
  db
}) => {
  const { f, lathe, mill } = await peopleFixture(db);
  const [moving] = await f.db
    .insertInto("peopleAssignment")
    .values([
      {
        companyId: f.companyId,
        locationId: f.locationId,
        workCenterId: lathe,
        employeeId: USER,
        date: DAY,
        shiftId: null,
        hours: 3,
        createdBy: USER
      },
      {
        companyId: f.companyId,
        locationId: f.locationId,
        workCenterId: mill,
        employeeId: USER,
        date: NEXT_DAY,
        shiftId: null,
        hours: 5,
        createdBy: USER
      }
    ])
    .returning("id")
    .execute();

  const moved = await movePeopleAssignmentCell(f.db, {
    id: moving.id,
    companyId: f.companyId,
    employeeId: USER,
    date: NEXT_DAY
  });

  expect(moved).toEqual({
    id: moving.id,
    workCenterId: lathe,
    merged: false
  });
  expect(await dayRows(f, DAY)).toEqual([]);
  expect(await dayRows(f, NEXT_DAY)).toEqual(
    byStation([
      { workCenterId: lathe, hours: 3 },
      { workCenterId: mill, hours: 5 }
    ])
  );
});

test("a week move keeps the overtime of the row it merges away", async ({
  db
}) => {
  const { f, lathe, mill } = await peopleFixture(db);
  // overtime set for one department only stamps that department's station
  await f.db
    .insertInto("peopleAssignment")
    .values(
      [
        { workCenterId: lathe, overtimeHours: 2 },
        { workCenterId: mill, overtimeHours: 0 }
      ].map((row) => ({
        ...row,
        companyId: f.companyId,
        locationId: f.locationId,
        employeeId: USER,
        date: DAY,
        shiftId: null,
        hours: 4,
        createdBy: USER
      }))
    )
    .execute();

  const result = await movePeopleWeek(f.db, {
    companyId: f.companyId,
    employeeId: USER,
    fromWorkCenterId: lathe,
    workCenterId: mill,
    weekStart: DAY,
    shiftId: null
  });

  expect(result).toEqual({ moved: 0, merged: 1 });
  const rows = await f.db
    .selectFrom("peopleAssignment")
    .select(["workCenterId", "hours", "overtimeHours"])
    .where("companyId", "=", f.companyId)
    .where("employeeId", "=", USER)
    .where("date", "=", DAY)
    .execute();
  expect(
    rows.map((row) => ({
      workCenterId: row.workCenterId,
      hours: Number(row.hours),
      overtimeHours: Number(row.overtimeHours)
    }))
  ).toEqual([{ workCenterId: mill, hours: 8, overtimeHours: 2 }]);
});

test("a person still holds one row per station, day and shift", async ({
  db
}) => {
  const { f, lathe } = await peopleFixture(db);
  const row = {
    companyId: f.companyId,
    locationId: f.locationId,
    workCenterId: lathe,
    employeeId: USER,
    date: DAY,
    shiftId: null,
    createdBy: USER
  };
  await f.db.insertInto("peopleAssignment").values(row).execute();
  await expect(
    f.db.insertInto("peopleAssignment").values(row).execute()
  ).rejects.toMatchObject({ code: "23505" });
});

// Undo of an unassign: the removed rows go back with their own ids.
function removedRow(
  f: Company,
  workCenterId: string,
  date: string,
  hours: number | null
) {
  return {
    id: `${f.prefix}-${workCenterId}-${date}`,
    workCenterId,
    employeeId: USER,
    locationId: f.locationId,
    date,
    shiftId: null,
    hours,
    note: "kept by undo",
    overtimeHours: 1.5
  };
}

test("undo puts a removed row back as it was, and a repeat is a no-op", async ({
  db
}) => {
  const { f, lathe } = await peopleFixture(db);
  const row = removedRow(f, lathe, DAY, 4);

  expect(
    await restorePeopleAssignments(f.db, f.companyId, USER, [row])
  ).toEqual({ restored: 1 });
  // a retried undo (double click, network retry) changes nothing
  expect(
    await restorePeopleAssignments(f.db, f.companyId, USER, [row])
  ).toEqual({ restored: 0 });

  const rows = await f.db
    .selectFrom("peopleAssignment")
    .select(["id", "hours", "note", "overtimeHours"])
    .where("companyId", "=", f.companyId)
    .execute();
  expect(rows.map((r) => ({ ...r, hours: Number(r.hours) }))).toEqual([
    {
      id: row.id,
      hours: 4,
      note: "kept by undo",
      overtimeHours: expect.anything()
    }
  ]);
  expect(Number(rows[0].overtimeHours)).toBe(1.5);
});

test("undo is refused, and writes nothing, once a day is booked since", async ({
  db
}) => {
  const { f, lathe, mill } = await peopleFixture(db);
  // after the unassign, the person was given NEXT_DAY's whole shift elsewhere
  await upsertPeopleAssignment(f.db, {
    companyId: f.companyId,
    locationId: f.locationId,
    workCenterId: mill,
    employeeId: USER,
    date: NEXT_DAY,
    shiftId: null,
    createdBy: USER
  });

  const result = await restorePeopleAssignments(f.db, f.companyId, USER, [
    removedRow(f, lathe, DAY, null),
    removedRow(f, lathe, NEXT_DAY, null)
  ]);

  expect(result).toEqual({ conflict: NEXT_DAY });
  // all or nothing: DAY was free, but is not restored on its own
  expect(await dayRows(f, DAY)).toEqual([]);
  expect(await dayRows(f, NEXT_DAY)).toEqual([
    { workCenterId: mill, hours: null }
  ]);
});

test("a whole-shift row is not restored beside part-day bookings", async ({
  db
}) => {
  const { f, lathe, mill } = await peopleFixture(db);
  await upsertPeopleAssignment(f.db, {
    companyId: f.companyId,
    locationId: f.locationId,
    workCenterId: mill,
    employeeId: USER,
    date: DAY,
    shiftId: null,
    hours: 2,
    createdBy: USER
  });

  expect(
    await restorePeopleAssignments(f.db, f.companyId, USER, [
      removedRow(f, lathe, DAY, null)
    ])
  ).toEqual({ conflict: DAY });
  expect(await dayRows(f, DAY)).toEqual([{ workCenterId: mill, hours: 2 }]);
});

test("undo is refused when a newer row holds the same station and day", async ({
  db
}) => {
  const { f, lathe } = await peopleFixture(db);
  // after the unassign, the person was put back at the same station for 2h
  await upsertPeopleAssignment(f.db, {
    companyId: f.companyId,
    locationId: f.locationId,
    workCenterId: lathe,
    employeeId: USER,
    date: DAY,
    shiftId: null,
    hours: 2,
    createdBy: USER
  });

  expect(
    await restorePeopleAssignments(f.db, f.companyId, USER, [
      removedRow(f, lathe, DAY, 4)
    ])
  ).toEqual({ conflict: DAY });
  expect(await dayRows(f, DAY)).toEqual([{ workCenterId: lathe, hours: 2 }]);
});
