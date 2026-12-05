// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { expectOk, valueIn } from "@carbon/testing/result";
import {
  createProjectCompany,
  PROJECT_TEST_USER as USER
} from "@tests/helpers/project";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { approveTimesheetEntries } from "~/modules/projects/projects.server";

test("time whose post fails goes back to wait for approval", async ({ db }) => {
  const f = await createProjectCompany(db, { costTreatment: "Contract" });
  const client = getTestServiceRoleClient();
  if (!client) throw new Error("This test needs the local stack");
  const entry = await f.db
    .insertInto("timesheetEntry")
    .values({
      employeeId: USER,
      entryDate: "2026-10-05",
      projectId: f.projectId,
      projectElementId: f.elementId,
      laborCategoryId: f.laborCategoryId,
      hours: 6,
      status: "Submitted",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // A project on hold takes no new time, so the post refuses.
  await f.db
    .updateTable("project")
    .set({ status: "On Hold" })
    .where("id", "=", f.projectId)
    .execute();

  const result = await approveTimesheetEntries(
    createServiceContext({
      actor: { type: "system", onBehalfOf: USER },
      company: { id: f.companyId, groupId: f.groupId },
      caller: client as never,
      system: () => client as never,
      pg: () => f.db,
      kv: () => {
        throw new Error("The operation takes no kv");
      }
    }),
    { ids: [entry.id] }
  );

  expectOk(result);
  expect(valueIn(result)?.postingError).toMatch(
    /is On Hold\. Only a Released project takes new charges\.$/
  );
  const row = await f.db
    .selectFrom("timesheetEntry")
    .select(["status", "approvedBy", "approvedAt"])
    .where("id", "=", entry.id)
    .executeTakeFirstOrThrow();
  expect(row).toEqual({
    status: "Submitted",
    approvedBy: null,
    approvedAt: null
  });
});
