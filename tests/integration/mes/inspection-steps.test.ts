// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Inspection steps added on the floor change the job's method, so the write
// moves the method's revision: an editor holding the older revision then gets
// a conflict instead of overwriting the new steps.

import { addInspectionSteps } from "@mes/services/inspection-steps.service";
import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";

async function jobOperation(company: Company) {
  const { jobId, operationId } = await createJob(company);
  const { jobMakeMethodId } = await company.db
    .selectFrom("jobOperation")
    .select("jobMakeMethodId")
    .where("id", "=", operationId)
    .where("companyId", "=", company.companyId)
    .$narrowType<{ jobMakeMethodId: string }>()
    .executeTakeFirstOrThrow();
  return { jobId, operationId, jobMakeMethodId };
}

function revisionsOf(company: Company, jobMakeMethodId: string) {
  return company.db
    .selectFrom("methodRevision")
    .select(["revision", "source", "message"])
    .where("jobMakeMethodId", "=", jobMakeMethodId)
    .where("companyId", "=", company.companyId)
    .execute();
}

function stepsOf(company: Company, operationId: string) {
  return company.db
    .selectFrom("jobOperationStep")
    .select(["name", "type", "createdBy"])
    .where("operationId", "=", operationId)
    .where("companyId", "=", company.companyId)
    .orderBy("name")
    .execute();
}

test("adding inspection steps records one Sync revision on the job's method", async ({
  company
}) => {
  const { operationId, jobMakeMethodId } = await jobOperation(company);

  await addInspectionSteps(company.db, {
    steps: [
      { operationId, name: "Check the bore", nonConformanceActionId: null },
      { operationId, name: "Check the face", nonConformanceActionId: null }
    ],
    companyId: company.companyId,
    userId: USER
  });

  expect(await revisionsOf(company, jobMakeMethodId)).toEqual([
    { revision: 1, source: "Sync", message: "Added inspection steps" }
  ]);
  expect(await stepsOf(company, operationId)).toEqual([
    { name: "Check the bore", type: "Inspection", createdBy: USER },
    { name: "Check the face", type: "Inspection", createdBy: USER }
  ]);
});

test("a step refused part-way leaves no steps and no revision", async ({
  company
}) => {
  const { operationId, jobMakeMethodId } = await jobOperation(company);

  await expect(
    withRefusedWrites(
      company.db,
      "jobOperationStep",
      sql`"name" = ${sql.lit("Check the face")}`,
      () =>
        addInspectionSteps(company.db, {
          steps: [
            {
              operationId,
              name: "Check the bore",
              nonConformanceActionId: null
            },
            {
              operationId,
              name: "Check the face",
              nonConformanceActionId: null
            }
          ],
          companyId: company.companyId,
          userId: USER
        })
    )
  ).rejects.toThrow();

  expect(await revisionsOf(company, jobMakeMethodId)).toEqual([]);
  expect(await stepsOf(company, operationId)).toEqual([]);
});

test("steps on two methods of one job move the job's revision once", async ({
  company
}) => {
  const { jobId, operationId, jobMakeMethodId } = await jobOperation(company);
  // A sub-assembly: a Make material of the job's method, with its own method
  // and operation.
  const childOperationId = `${company.prefix}-sub-op`;
  await seed(company, async (trx) => {
    const material = await trx
      .insertInto("jobMaterial")
      .values({
        jobId,
        jobMakeMethodId,
        itemId: company.partId,
        description: "Sub-assembly",
        methodType: "Make to Order",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const child = await trx
      .insertInto("jobMakeMethod")
      .values({
        jobId,
        parentMaterialId: material.id,
        itemId: company.partId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { processId } = await trx
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobOperation")
      .values({
        id: childOperationId,
        jobId,
        jobMakeMethodId: child.id,
        processId,
        description: "Sub-assembly op",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  await addInspectionSteps(company.db, {
    steps: [
      { operationId, name: "Check the bore", nonConformanceActionId: null },
      {
        operationId: childOperationId,
        name: "Check the weld",
        nonConformanceActionId: null
      }
    ],
    companyId: company.companyId,
    userId: USER
  });

  expect(await revisionsOf(company, jobMakeMethodId)).toEqual([
    { revision: 1, source: "Sync", message: "Added inspection steps" }
  ]);
});
