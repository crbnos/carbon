// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Missing Time report's reminder: each chosen employee with days missing
// in the range is notified once, the days read again from the database.

import { NotificationEvent } from "@packages/notifications/src";
import { withoutTriggers } from "@tests/helpers/database";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sendMissingTimeReminders } from "~/modules/projects/projects.server";

// 2024-01-08 and 2024-01-15 are the range's Mondays, the shift's only day.
const RANGE = { startDate: "2024-01-08", endDate: "2024-01-21" };

/** Two employees on a Monday shift who entered no time. */
async function twoEmployees(f: ProjectCompany) {
  const employeeIds = [`${f.prefix}-ann`, `${f.prefix}-bob`];
  // No triggers: an employee type and a location would want rows of their own.
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("employee")
      .values(
        employeeIds.map((id) => ({
          id,
          employeeTypeId: "none",
          companyId: f.companyId,
          active: true
        }))
      )
      .execute();
    const shift = await trx
      .insertInto("shift")
      .values({
        name: "Mondays",
        startTime: "08:00",
        endTime: "16:00",
        locationId: "none",
        monday: true,
        tuesday: false,
        wednesday: false,
        thursday: false,
        friday: false,
        saturday: false,
        sunday: false,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("employeeShift")
      .values(
        employeeIds.map((employeeId) => ({
          employeeId,
          shiftId: shift.id,
          companyId: f.companyId
        }))
      )
      .execute();
  });
  return employeeIds as [string, string];
}

const reminders = (f: ProjectCompany) =>
  receivedEvents({
    companyId: f.companyId,
    event: NotificationEvent.TimesheetMissing
  }).map(({ data }) => ({
    documentId: data.documentId,
    recipient: data.recipient
  }));

test("reminds each chosen employee once, on their last missing day", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const [ann] = await twoEmployees(f);

  const result = await sendMissingTimeReminders(
    operationContext(f, client, USER),
    { employeeIds: [ann], ...RANGE }
  );

  expect(result).toBeOk({ sent: 1 });
  expect(reminders(f)).toEqual([
    {
      documentId: "2024-01-15",
      recipient: { type: "users", userIds: [ann] }
    }
  ]);
});

test("is refused when the reminders cannot be sent", async ({ db, client }) => {
  const f = await createProjectCompany(db);
  const employeeIds = await twoEmployees(f);

  const result = await refusingEvents({ companyId: f.companyId }, () =>
    sendMissingTimeReminders(operationContext(f, client, USER), {
      employeeIds,
      ...RANGE
    })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to send the reminders"
  });
  expect(reminders(f)).toEqual([]);
});
