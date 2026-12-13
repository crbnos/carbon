// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A change request opens as a Draft with a baseline of the plan it starts
// from. Approved with no approval rule, it applies to the live plan; an
// apply that fails leaves it Approved, so it can be tried again.

import { unwrap, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  createProjectChangeRequest,
  updateProjectChangeRequestStatus
} from "~/modules/projects/projects.server";

const changeRequestsOf = (f: ProjectCompany) =>
  f.db
    .selectFrom("projectChangeRequest")
    .select([
      "id",
      "readableId",
      "title",
      "status",
      "baseBaselineId",
      "appliedBaselineId"
    ])
    .where("projectId", "=", f.projectId)
    .where("companyId", "=", f.companyId)
    .execute();

const baselineNamesOf = (f: ProjectCompany) =>
  f.db
    .selectFrom("projectBaseline")
    .select(["name", "source"])
    .where("projectId", "=", f.projectId)
    .where("companyId", "=", f.companyId)
    .orderBy("sequence")
    .execute();

/** A change request of the fixture's project, In Review. */
async function inReview(
  f: ProjectCompany,
  client: Parameters<typeof operationContext>[1]
) {
  const { id } = unwrap(
    await createProjectChangeRequest(operationContext(f, client, USER), {
      projectId: f.projectId,
      title: "Add a test phase"
    })
  );
  await seedBatch(f, (trx) =>
    trx
      .updateTable("projectChangeRequest")
      .set({ status: "In Review", submittedAt: sql<string>`NOW()` })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  return id;
}

test("opens a Draft change request numbered from the project's identifier, with a baseline of the plan before it", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);

  const result = await createProjectChangeRequest(
    operationContext(f, client, USER),
    { projectId: f.projectId, title: "Add a test phase" }
  );

  expect(result).toBeOk({ id: expect.any(String), readableId: "TP-CR-1" });
  const [changeRequest] = await changeRequestsOf(f);
  expect(changeRequest).toEqual({
    id: unwrap(result).id,
    readableId: "TP-CR-1",
    title: "Add a test phase",
    status: "Draft",
    baseBaselineId: expect.any(String),
    appliedBaselineId: null
  });
  expect(await baselineNamesOf(f)).toEqual([
    { name: "Before TP-CR-1", source: "Change Request" }
  ]);
});

test("opens nothing when the baseline cannot be written", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);

  const result = await withRefusedWrites(
    db,
    "projectBaseline",
    sql`"companyId" = ${sql.lit(f.companyId)}`,
    () =>
      createProjectChangeRequest(operationContext(f, client, USER), {
        projectId: f.projectId,
        title: "Add a test phase"
      })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to open the change request"
  });
  expect(await changeRequestsOf(f)).toEqual([]);
});

test("approving with no approval rule applies the change request and baselines the plan after it", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const changeRequestId = await inReview(f, client);

  const result = await updateProjectChangeRequestStatus(
    operationContext(f, client, USER),
    { projectId: f.projectId, changeRequestId, intent: "approve" }
  );

  expect(result).toBeOk({ message: "TP-CR-1 applied" });
  expect(await changeRequestsOf(f)).toMatchObject([
    { status: "Applied", appliedBaselineId: expect.any(String) }
  ]);
  expect(await baselineNamesOf(f)).toEqual([
    { name: "Before TP-CR-1", source: "Change Request" },
    { name: "After TP-CR-1", source: "Change Request" }
  ]);
});

test("an approved change request whose apply fails stays Approved", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const changeRequestId = await inReview(f, client);

  // The apply's closing baseline is refused, after the approval is recorded.
  const result = await withRefusedWrites(
    db,
    "projectBaseline",
    sql`"companyId" = ${sql.lit(f.companyId)} AND "name" = 'After TP-CR-1'`,
    () =>
      updateProjectChangeRequestStatus(operationContext(f, client, USER), {
        projectId: f.projectId,
        changeRequestId,
        intent: "approve"
      })
  );

  expect(result).toBeRefused({
    category: "internal",
    message: "TP-CR-1 is approved but failed to apply"
  });
  expect(await changeRequestsOf(f)).toMatchObject([
    { status: "Approved", appliedBaselineId: null }
  ]);
  expect(await baselineNamesOf(f)).toEqual([
    { name: "Before TP-CR-1", source: "Change Request" }
  ]);
});
