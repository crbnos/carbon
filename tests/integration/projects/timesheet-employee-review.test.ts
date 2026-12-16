// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// DCAA: an employee accepts the changes another user made to their timesheet.
// Each entry returns to Draft with one revision saying so; an entry that is
// not waiting for the employee's review is refused, and nothing changes.

import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { acceptTimesheetReview } from "~/modules/projects/projects.server";

type EntryStatus = "Pending Employee Review" | "Submitted";

/** A timesheet entry of USER, the caller. */
const addEntry = (f: ProjectCompany, status: EntryStatus) =>
  f.db
    .insertInto("timesheetEntry")
    .values({
      employeeId: USER,
      entryDate: "2026-10-05",
      projectId: f.projectId,
      projectElementId: f.elementId,
      laborCategoryId: f.laborCategoryId,
      hours: 6,
      status,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

const statusOf = async (f: ProjectCompany, id: string) =>
  (
    await f.db
      .selectFrom("timesheetEntry")
      .select("status")
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).status;

const revisionsOf = (f: ProjectCompany, id: string) =>
  f.db
    .selectFrom("timesheetEntryRevision")
    .select(["employeeId", "revisedBy", "reason"])
    .where("timesheetEntryId", "=", id)
    .where("companyId", "=", f.companyId)
    .execute();

test("returns an entry in Pending Employee Review to Draft, with a revision", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const entry = await addEntry(f, "Pending Employee Review");

  const result = await acceptTimesheetReview(
    operationContext(f, client, USER),
    { ids: [entry.id] }
  );

  expect(result).toBeOk({ acceptedIds: [entry.id] });
  expect(await statusOf(f, entry.id)).toBe("Draft");
  expect(await revisionsOf(f, entry.id)).toEqual([
    { employeeId: USER, revisedBy: USER, reason: "Accepted by employee" }
  ]);
});

test("refuses an entry that is not waiting for the employee's review, and changes nothing", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const pending = await addEntry(f, "Pending Employee Review");
  const submitted = await addEntry(f, "Submitted");

  const result = await acceptTimesheetReview(
    operationContext(f, client, USER),
    { ids: [pending.id, submitted.id] }
  );

  expect(result).toBeRefused({
    category: "rule",
    message: "Only an entry in Pending Employee Review can be accepted"
  });
  expect(await statusOf(f, pending.id)).toBe("Pending Employee Review");
  expect(await statusOf(f, submitted.id)).toBe("Submitted");
  expect(await revisionsOf(f, pending.id)).toEqual([]);
});
