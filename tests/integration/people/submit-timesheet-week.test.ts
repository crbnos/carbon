// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { locationOf } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import {
  PROJECT_TEST_USER,
  createProjectCompany
} from "@tests/helpers/project";
import { expect, test } from "@tests/helpers/test";
import {
  submitTimesheetWeek,
  TIMESHEET_REVIEW_PENDING
} from "~/modules/projects/projects.service";
import { invokePosting } from "~/modules/shared/shared.service";

const WEEK_START = "2026-09-07"; // a Monday
const EXEMPT_TEXT = "I certify this week's hours, exempt.";
const NON_EXEMPT_TEXT = "I certify this week's hours, non-exempt.";

/**
 * The fixture with 5 Draft entries of 7.6 h (38 h) in the week, 5 timecards
 * of 8 h (40 h), an Exempt employee job and the two certification texts.
 */
async function createWeek(
  db: Db,
  settings: {
    timekeepingControls: "Standard" | "DCAA";
    timesheetTimecardCheck?: "Off" | "Warn" | "Block";
  }
) {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const locationId = `${f.prefix}-location`;
  const days = [0, 1, 2, 3, 4].map((offset) =>
    parseDate(WEEK_START).add({ days: offset }).toString()
  );

  await f.db.transaction().execute(async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({
        timekeepingControls: settings.timekeepingControls,
        timesheetTimecardCheck: settings.timesheetTimecardCheck ?? "Warn",
        timeCardEnabled: true,
        certificationTextExempt: EXEMPT_TEXT,
        certificationTextNonExempt: NON_EXEMPT_TEXT
      })
      .where("id", "=", f.companyId)
      .execute();
    await trx
      .insertInto("location")
      .values(locationOf({ companyId: f.companyId }, locationId, "Plant"))
      .execute();
    await trx
      .insertInto("employeeJob")
      .values({
        id: PROJECT_TEST_USER,
        companyId: f.companyId,
        locationId,
        flsaStatus: "Exempt"
      })
      .execute();
    await trx
      .insertInto("timesheetEntry")
      .values(
        days.map((entryDate) => ({
          companyId: f.companyId,
          employeeId: PROJECT_TEST_USER,
          entryDate,
          projectId: f.projectId,
          projectElementId: f.elementId,
          laborCategoryId: f.laborCategoryId,
          hours: 7.6,
          status: "Draft" as const,
          createdBy: PROJECT_TEST_USER
        }))
      )
      .execute();
    // 9:00 to 17:00 in New York (EDT, UTC−4).
    await trx
      .insertInto("timeCardEntry")
      .values(
        days.map((date) => ({
          companyId: f.companyId,
          employeeId: PROJECT_TEST_USER,
          clockIn: `${date}T13:00:00Z`,
          clockOut: `${date}T21:00:00Z`,
          createdBy: PROJECT_TEST_USER
        }))
      )
      .execute();
  });

  const entries = () =>
    f.db
      .selectFrom("timesheetEntry")
      .select(["id", "status", "submittedAt"])
      .where("companyId", "=", f.companyId)
      .orderBy("entryDate")
      .execute();
  const certifications = () =>
    f.db
      .selectFrom("timesheetCertification")
      .selectAll()
      .where("companyId", "=", f.companyId)
      .execute();
  return { ...f, entries, certifications };
}

test("Standard mode: Draft entries become Submitted, with no certification", async ({
  db
}) => {
  const f = await createWeek(db, { timekeepingControls: "Standard" });
  const result = await invokePosting(
    handlesOf(f.ctx),
    "submit-timesheet-week",
    {
      employeeId: PROJECT_TEST_USER,
      weekStart: WEEK_START
    },
    submitTimesheetWeek
  );
  expect(result.error).toBeNull();
  expect(result.data?.entryIds).toHaveLength(5);
  expect(result.data?.warnings).toEqual([]);
  const entries = await f.entries();
  expect(entries.every((entry) => entry.status === "Submitted")).toBe(true);
  expect(entries.every((entry) => entry.submittedAt !== null)).toBe(true);
  expect(await f.certifications()).toHaveLength(0);
});

test("DCAA, check Block: 38 h of entries against 40 h of timecards are refused", async ({
  db
}) => {
  const f = await createWeek(db, {
    timekeepingControls: "DCAA",
    timesheetTimecardCheck: "Block"
  });
  const result = await invokePosting(
    handlesOf(f.ctx),
    "submit-timesheet-week",
    {
      employeeId: PROJECT_TEST_USER,
      weekStart: WEEK_START,
      certificationText: EXEMPT_TEXT
    },
    submitTimesheetWeek
  );
  expect(result.error?.status).toEqual(422);
  expect(result.error?.message).toMatch(/38 h of 40 h/);
  expect((await f.entries()).every((entry) => entry.status === "Draft")).toBe(
    true
  );
  expect(await f.certifications()).toHaveLength(0);
});

test("DCAA, check Warn: the week submits with one warning", async ({ db }) => {
  const f = await createWeek(db, {
    timekeepingControls: "DCAA",
    timesheetTimecardCheck: "Warn"
  });
  const result = await invokePosting(
    handlesOf(f.ctx),
    "submit-timesheet-week",
    {
      employeeId: PROJECT_TEST_USER,
      weekStart: WEEK_START,
      certificationText: EXEMPT_TEXT
    },
    submitTimesheetWeek
  );
  expect(result.error).toBeNull();
  expect(result.data?.entryIds).toHaveLength(5);
  expect(result.data?.warnings).toEqual([
    "Your entries account for 38 h of 40 h on your timecards"
  ]);
});

test("DCAA: an exempt employee's certification stores the hash of the exempt text", async ({
  db
}) => {
  const f = await createWeek(db, {
    timekeepingControls: "DCAA",
    timesheetTimecardCheck: "Off"
  });
  const stale = await invokePosting(
    handlesOf(f.ctx),
    "submit-timesheet-week",
    {
      employeeId: PROJECT_TEST_USER,
      weekStart: WEEK_START,
      certificationText: NON_EXEMPT_TEXT
    },
    submitTimesheetWeek
  );
  expect(stale.error?.status).toEqual(422);

  const result = await invokePosting(
    handlesOf(f.ctx),
    "submit-timesheet-week",
    {
      employeeId: PROJECT_TEST_USER,
      weekStart: WEEK_START,
      certificationText: EXEMPT_TEXT
    },
    submitTimesheetWeek
  );
  expect(result.error).toBeNull();
  const certifications = await f.certifications();
  expect(certifications).toHaveLength(1);
  expect(certifications[0]).toMatchObject({
    employeeId: PROJECT_TEST_USER,
    weekStart: WEEK_START,
    textHash:
      "5e436243419c179cb45f658695aa845169dd1d41481b732415bd6e47f608237a",
    flsaStatus: "Exempt"
  });
});

test("DCAA: a week with a Pending Employee Review entry is refused", async ({
  db
}) => {
  const f = await createWeek(db, {
    timekeepingControls: "DCAA",
    timesheetTimecardCheck: "Off"
  });
  const [first] = await f.entries();
  await f.db
    .updateTable("timesheetEntry")
    .set({ status: "Pending Employee Review" })
    .where("id", "=", first!.id)
    .where("companyId", "=", f.companyId)
    .execute();
  const result = await invokePosting(
    handlesOf(f.ctx),
    "submit-timesheet-week",
    {
      employeeId: PROJECT_TEST_USER,
      weekStart: WEEK_START,
      certificationText: EXEMPT_TEXT
    },
    submitTimesheetWeek
  );
  expect(result.error?.message).toEqual(TIMESHEET_REVIEW_PENDING);
});
