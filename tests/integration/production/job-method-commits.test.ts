// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What the job method's per-row operations commit, read back from the rows: a
// change across make-method levels is all or nothing, a re-link keeps its
// split, and an operation added from a procedure commits with its steps.

import { type Company, createJob, seed, USER } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";

const JOBS = { "production.jobs": "all" } as const;

/**
 * A job with an operation on its top level and one on a sub-assembly's level.
 * The top one carries no part: deleting the job's first operation deletes its
 * part, and with it the sub-assembly's level.
 */
async function twoLevelJob(company: Company) {
  const job = await createJob(company, "levels", 2);
  const first = await company.db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "processId"])
    .where("id", "=", job.operationId)
    .executeTakeFirstOrThrow();
  return seed(company, async (trx) => {
    const level = await trx
      .insertInto("jobMakeMethod")
      .values({
        jobId: job.jobId,
        parentMaterialId: job.materialId,
        itemId: company.partId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const [top, sub] = await trx
      .insertInto("jobOperation")
      .values(
        [first.jobMakeMethodId!, level.id].map((jobMakeMethodId) => ({
          jobId: job.jobId,
          jobMakeMethodId,
          processId: first.processId,
          description: "Weld",
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .returning("id")
      .execute();
    return {
      jobId: job.jobId,
      first: job.operationId,
      top: top!.id,
      sub: sub!.id
    };
  });
}

const operationsOf = async (company: Company, jobId: string) =>
  (
    await company.db
      .selectFrom("jobOperation")
      .select("id")
      .where("jobId", "=", jobId)
      .where("companyId", "=", company.companyId)
      .orderBy("id")
      .execute()
  ).map((row) => row.id);

describe("deleting operations across make-method levels", () => {
  test("an operation with production events refuses the delete on every level", async ({
    as,
    company
  }) => {
    const job = await twoLevelJob(company);
    await company.db
      .insertInto("productionEvent")
      .values({
        jobOperationId: job.sub,
        type: "Labor",
        startTime: "2026-11-02T08:00:00Z",
        endTime: "2026-11-02T09:00:00Z",
        employeeId: USER,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    const result = await production.deleteJobOperations(as.employee(JOBS), {
      jobId: job.jobId,
      ids: [job.top, job.sub]
    });

    expect(result.error?.category).toBe("rule");
    expect(await operationsOf(company, job.jobId)).toEqual(
      [job.first, job.top, job.sub].sort()
    );
  });

  test("operations on two levels are deleted together", async ({
    as,
    company
  }) => {
    const job = await twoLevelJob(company);

    const result = await production.deleteJobOperations(as.employee(JOBS), {
      jobId: job.jobId,
      ids: [job.top, job.sub]
    });

    expect(result.error).toBeNull();
    expect(await operationsOf(company, job.jobId)).toEqual([job.first]);
  });
});

describe("linking a part to a step", () => {
  const linkOf = (company: Company, materialId: string, stepId: string) =>
    company.db
      .selectFrom("jobMaterialStep")
      .select("quantity")
      .where("jobMaterialId", "=", materialId)
      .where("jobOperationStepId", "=", stepId)
      .executeTakeFirst();

  test("re-linking without a quantity keeps the link's split", async ({
    as,
    company
  }) => {
    const job = await createJob(company, "split", 1);
    const step = await company.db
      .insertInto("jobOperationStep")
      .values({
        operationId: job.operationId,
        name: "Fit bracket",
        type: "Task",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const ctx = as.employee(JOBS);
    const link = {
      jobMaterialId: job.materialId,
      jobOperationStepId: step.id,
      linked: true
    };

    expect(
      await production.setJobMaterialStepLink(ctx, { ...link, quantity: 1 })
    ).toMatchObject({ error: null });
    expect(
      await production.setJobMaterialStepLink(ctx, { ...link })
    ).toMatchObject({ error: null });

    expect(
      Number((await linkOf(company, job.materialId, step.id))?.quantity)
    ).toBe(1);
  });

  // The floor reads null as the line's whole quantity, which follows a later
  // change to the line; a number copied at link time would not.
  test("a new link without a quantity takes the line's whole quantity", async ({
    as,
    company
  }) => {
    const job = await createJob(company, "whole", 1);
    const step = await company.db
      .insertInto("jobOperationStep")
      .values({
        operationId: job.operationId,
        name: "Fit bracket",
        type: "Task",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();

    expect(
      await production.setJobMaterialStepLink(as.employee(JOBS), {
        jobMaterialId: job.materialId,
        jobOperationStepId: step.id,
        linked: true
      })
    ).toMatchObject({ error: null });

    expect(await linkOf(company, job.materialId, step.id)).toEqual({
      quantity: null
    });
  });
});

describe("adding an operation from a procedure", () => {
  async function procedureOf(company: Company, processId: string) {
    return seed(company, async (trx) => {
      const row = await trx
        .insertInto("procedure")
        .values({
          name: `${company.prefix} fit`,
          processId,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("procedureStep")
        .values({
          procedureId: row.id,
          name: "Torque bolts",
          type: "Task",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      return row.id;
    });
  }

  async function operationInput(company: Company, key: string) {
    const job = await createJob(company, key, 1);
    const top = await company.db
      .selectFrom("jobOperation")
      .select(["jobMakeMethodId", "processId"])
      .where("id", "=", job.operationId)
      .executeTakeFirstOrThrow();
    return {
      job,
      processId: top.processId,
      input: {
        jobId: job.jobId,
        jobMakeMethodId: top.jobMakeMethodId!,
        processId: top.processId,
        description: "Fit",
        order: 2,
        operationOrder: "After Previous" as const,
        operationType: "Process" as const
      }
    };
  }

  const stepsOf = (company: Company, jobId: string) =>
    company.db
      .selectFrom("jobOperationStep")
      .innerJoin(
        "jobOperation",
        "jobOperation.id",
        "jobOperationStep.operationId"
      )
      .select("jobOperationStep.name")
      .where("jobOperation.jobId", "=", jobId)
      .execute();

  test("copies the procedure's steps onto the new operation", async ({
    as,
    company
  }) => {
    const { job, processId, input } = await operationInput(company, "proc");
    const procedureId = await procedureOf(company, processId);

    const result = await production.createJobOperation(as.employee(JOBS), {
      ...input,
      procedureId
    });

    expect(result.error).toBeNull();
    expect(await stepsOf(company, job.jobId)).toEqual([
      { name: "Torque bolts" }
    ]);
  });

  test("a procedure copy that fails leaves no operation", async ({
    as,
    company
  }) => {
    const { job, processId, input } = await operationInput(company, "failed");
    const procedureId = await procedureOf(company, processId);
    await company.db
      .insertInto("procedureParameter")
      .values({
        procedureId,
        key: "torque",
        value: "12",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    // The copy writes the procedure's parameters after the operation is made.
    const result = await withRefusedWrites(
      company.db,
      "jobOperationParameter",
      sql`true`,
      () =>
        production.createJobOperation(as.employee(JOBS), {
          ...input,
          procedureId
        })
    );

    expect(result.error?.category).toBe("internal");
    expect(await operationsOf(company, job.jobId)).toEqual([job.operationId]);
  });

  test("needs Edit on jobs to copy a procedure", async ({ as, company }) => {
    const { job, processId, input } = await operationInput(company, "edit");
    const procedureId = await procedureOf(company, processId);

    const result = await production.createJobOperation(
      as.employee({ "production.jobs": ["view", "create"] }),
      { ...input, procedureId }
    );

    expect(result.error?.category).toBe("forbidden");
    expect(await operationsOf(company, job.jobId)).toEqual([job.operationId]);
  });
});
