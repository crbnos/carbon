// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Creating a project, saving its details and releasing it: a capital project
// needs its assets under construction, made from a Construction in Progress
// class, before it takes charges.

import { unwrap } from "@tests/helpers/company";
import {
  type ProjectCompany,
  PROJECT_TEST_USER as USER,
  createProjectCompany
} from "@tests/helpers/project";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  createProject,
  updateProject,
  updateProjectStatus
} from "~/modules/projects/projects.server";

const projectOf = (f: ProjectCompany, id: string) =>
  f.db
    .selectFrom("project")
    .select([
      "name",
      "identifier",
      "status",
      "costTreatment",
      "fixedAssetClassId",
      "fixedAssetId"
    ])
    .where("id", "=", id)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

const projectIdsOf = async (f: ProjectCompany) =>
  (
    await f.db
      .selectFrom("project")
      .select("id")
      .where("companyId", "=", f.companyId)
      .execute()
  ).map((row) => row.id);

test("creates a Draft project with the identifier it is given", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);

  const result = await createProject(operationContext(f, client, USER), {
    name: "Test rig",
    identifier: "RIG",
    costTreatment: "Expense"
  });

  expect(result).toBeOk({ projectId: expect.any(String) });
  expect(await projectOf(f, unwrap(result).projectId)).toMatchObject({
    name: "Test rig",
    identifier: "RIG",
    status: "Draft",
    costTreatment: "Expense"
  });
});

test("refuses an identifier another project of the company has, and creates nothing", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);

  // The fixture's project is TP.
  const result = await createProject(operationContext(f, client, USER), {
    name: "Second project",
    identifier: "TP",
    costTreatment: "Expense"
  });

  // The unique index refuses it; the gate names it a conflict, titled by the
  // operation's own message.
  expect(result).toBeRefused({
    category: "conflict",
    message: expect.stringContaining(
      "Failed to create the project. Check that its identifier is not in use"
    )
  });
  expect(await projectIdsOf(f)).toEqual([f.projectId]);
});

test("saves a released project that becomes Capitalize, and warns when its assets under construction cannot be made", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  // The Machinery class is an in-service class, not Construction in Progress.
  const { classId } = await f.addCapitalAsset({ status: "Active" });

  const result = await updateProject(operationContext(f, client, USER), {
    id: f.projectId,
    name: "Renamed project",
    costTreatment: "Capitalize",
    fixedAssetClassId: classId
  });

  expect(result).toBeOk({
    id: f.projectId,
    warning: "Failed to create the assets under construction"
  });
  expect(await projectOf(f, f.projectId)).toMatchObject({
    name: "Renamed project",
    costTreatment: "Capitalize",
    fixedAssetClassId: classId
  });
});

test("releasing a capital project creates its asset under construction", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const { cipClassId } = await f.addCapitalAsset({ status: "Active" });
  const ctx = operationContext(f, client, USER);
  const { projectId } = unwrap(
    await createProject(ctx, {
      name: "Rig",
      identifier: "RIG",
      costTreatment: "Capitalize",
      fixedAssetClassId: cipClassId
    })
  );

  const result = await updateProjectStatus(ctx, {
    projectId,
    status: "Released"
  });

  expect(result).toBeOk({ projectId, status: "Released" });
  const project = await projectOf(f, projectId);
  expect(project.status).toBe("Released");
  expect(
    await f.db
      .selectFrom("fixedAsset")
      .select(["name", "status", "fixedAssetClassId"])
      .where("id", "=", project.fixedAssetId ?? "")
      .where("companyId", "=", f.companyId)
      .execute()
  ).toEqual([
    {
      name: "RIG Rig",
      status: "Under Construction",
      fixedAssetClassId: cipClassId
    }
  ]);
});

test("a capital project whose class is not Construction in Progress stays Draft", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db);
  const { classId } = await f.addCapitalAsset({ status: "Active" });
  const ctx = operationContext(f, client, USER);
  const { projectId } = unwrap(
    await createProject(ctx, {
      name: "Rig",
      identifier: "RIG",
      costTreatment: "Capitalize",
      fixedAssetClassId: classId
    })
  );

  const result = await updateProjectStatus(ctx, {
    projectId,
    status: "Released"
  });

  expect(result).toBeRefused({
    category: "internal",
    message: "Failed to create the assets under construction"
  });
  expect(await projectOf(f, projectId)).toMatchObject({
    status: "Draft",
    fixedAssetId: null
  });
});
