// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An Earlier Operation correction sends the unit back: after the correction's
// own operations the job runs copies of every operation from the target
// through the one that found the problem, and the routing after it waits for
// the last copy. A target that is not upstream is refused before any write.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import { getCorrectionSuggestion } from "@packages/lib/src/production/step-record";
import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  getMethod,
  triggerCorrection
} from "~/modules/production/production.service";

/**
 * A job of four operations, Op 1 → Op 4, each waiting for the one before;
 * Op 3 has a step whose "Fail" result maps to an Earlier Operation correction
 * that repairs, then goes back to `target`.
 */
async function fourOperationJob(f: Company, target: "op2" | "op4" | null) {
  const job = await createJob(f, "earlier");
  const child = { companyId: f.companyId, createdBy: USER };
  const ids = {
    op1: job.operationId,
    op2: `${f.prefix}-op2`,
    op3: `${f.prefix}-op3`,
    op4: `${f.prefix}-op4`,
    step: `${f.prefix}-op3-step`,
    correction: `${f.prefix}-corr`
  };
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "In Progress" })
      .where("id", "=", job.jobId)
      .execute();
    const op1 = await trx
      .updateTable("jobOperation")
      .set({ order: 1, description: "Op 1" })
      .where("id", "=", job.operationId)
      .returning("processId")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobOperation")
      .values(
        (["op2", "op3", "op4"] as const).map((key, i) => ({
          ...child,
          id: ids[key],
          jobId: job.jobId,
          jobMakeMethodId: makeMethod.id,
          processId: op1.processId,
          description: `Op ${i + 2}`,
          order: i + 2
        }))
      )
      .execute();
    await trx
      .insertInto("jobOperationDependency")
      .values(
        [
          [ids.op2, ids.op1],
          [ids.op3, ids.op2],
          [ids.op4, ids.op3]
        ].map(([operationId, dependsOnId]) => ({
          operationId: operationId!,
          dependsOnId: dependsOnId!,
          jobId: job.jobId,
          companyId: f.companyId
        }))
      )
      .execute();
    await trx
      .insertInto("jobOperationStep")
      .values({
        ...child,
        id: ids.step,
        operationId: ids.op3,
        name: "Check the fit",
        type: "List",
        listValues: ["Pass", "Fail"]
      })
      .execute();
    await trx
      .insertInto("jobCorrection")
      .values({
        ...child,
        id: ids.correction,
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        name: "Repair and redo",
        returnTo: "Earlier Operation",
        targetJobOperationId: target ? ids[target] : null,
        definition: {
          version: 1,
          operations: [
            {
              key: "repair",
              operation: { description: "Repair", processId: op1.processId },
              steps: [],
              tools: [],
              parameters: []
            }
          ],
          materials: []
        }
      })
      .execute();
    await trx
      .insertInto("jobCorrectionTrigger")
      .values({
        ...child,
        jobOperationStepId: ids.step,
        jobCorrectionId: ids.correction,
        listValue: "Fail"
      })
      .execute();
  });
  return { jobId: job.jobId, ...ids };
}

const correctAtOp3 = (
  f: Company,
  job: { jobId: string; op3: string; correction: string }
) =>
  triggerCorrection(systemServiceOf(f.ctx, f.groupId), {
    jobId: job.jobId,
    triggeredAtJobOperationId: job.op3,
    jobCorrectionId: job.correction,
    reason: "Fail",
    quantity: 1
  });

test("an Earlier Operation correction runs the repair, then copies of Op 2 and Op 3, and Op 4 waits for the last copy", async ({
  company,
  db
}) => {
  const job = await fourOperationJob(company, "op2");

  const result = await correctAtOp3(company, job);

  const added = await db
    .selectFrom("jobOperation")
    .select(["id", "description", "order", "status"])
    .where("reworkId", "=", result.reworkId)
    .orderBy("order", "asc")
    .execute();
  expect(added.map((op) => op.description)).toEqual(["Repair", "Op 2", "Op 3"]);
  expect(added.map((op) => op.id)).toEqual(result.operationIds);
  // Between the operation that found the problem and the next one.
  for (const op of added) {
    expect(Number(op.order)).toBeGreaterThan(3);
    expect(Number(op.order)).toBeLessThan(4);
  }
  expect(added.map((op) => op.status)).toEqual(["Ready", "Waiting", "Waiting"]);
  const [repair, op2Copy, op3Copy] = added.map((op) => op.id);

  const edges = await db
    .selectFrom("jobOperationDependency")
    .select(["operationId", "dependsOnId"])
    .where("jobId", "=", job.jobId)
    .where((eb) =>
      eb.or([
        eb("operationId", "in", [...result.operationIds, job.op4]),
        eb("dependsOnId", "in", result.operationIds)
      ])
    )
    .execute();
  expect(edges).toEqual(
    expect.arrayContaining([
      { operationId: op2Copy, dependsOnId: repair },
      { operationId: op3Copy, dependsOnId: op2Copy },
      { operationId: job.op4, dependsOnId: op3Copy }
    ])
  );
  expect(edges).not.toContainEqual({
    operationId: job.op4,
    dependsOnId: repair
  });

  const rework = await db
    .selectFrom("rework")
    .select(["targetJobOperationId", "triggeredAtJobOperationId"])
    .where("id", "=", result.reworkId)
    .executeTakeFirstOrThrow();
  expect(rework).toEqual({
    targetJobOperationId: job.op2,
    triggeredAtJobOperationId: job.op3
  });

  // The copy of Op 3 keeps its step's mapping: a second Fail suggests the
  // correction again.
  const mappings = await db
    .selectFrom("jobCorrectionTrigger")
    .innerJoin(
      "jobOperationStep",
      "jobOperationStep.id",
      "jobCorrectionTrigger.jobOperationStepId"
    )
    .select(["jobOperationStep.operationId", "jobCorrectionTrigger.listValue"])
    .where("jobCorrectionTrigger.jobCorrectionId", "=", job.correction)
    .execute();
  expect(mappings).toEqual(
    expect.arrayContaining([{ operationId: op3Copy, listValue: "Fail" }])
  );
});

test("a correction that goes back to an operation after the one that found the problem is refused", async ({
  company,
  db
}) => {
  const job = await fourOperationJob(company, "op4");

  await expect(correctAtOp3(company, job)).rejects.toThrow(
    "does not come before this one"
  );
  expect(
    await db
      .selectFrom("rework")
      .select("id")
      .where("jobId", "=", job.jobId)
      .execute()
  ).toEqual([]);
});

/** The correction keeps its return rule but has no operations of its own. */
const emptyCorrection = (
  f: Company,
  correction: string,
  returnTo: "Earlier Operation" | "Continue"
) =>
  f.db
    .updateTable("jobCorrection")
    .set({
      returnTo,
      targetJobOperationId: returnTo === "Continue" ? null : `${f.prefix}-op2`,
      definition: { version: 1, operations: [], materials: [] }
    })
    .where("id", "=", correction)
    .execute();

test("an Earlier Operation correction with no operations of its own runs copies of Op 2 and Op 3, the first at once", async ({
  company,
  db
}) => {
  const job = await fourOperationJob(company, "op2");
  await emptyCorrection(company, job.correction, "Earlier Operation");

  const result = await correctAtOp3(company, job);

  const added = await db
    .selectFrom("jobOperation")
    .select(["id", "description", "status"])
    .where("reworkId", "=", result.reworkId)
    .orderBy("order", "asc")
    .execute();
  expect(added.map((op) => [op.description, op.status])).toEqual([
    ["Op 2", "Ready"],
    ["Op 3", "Waiting"]
  ]);
  const [op2Copy, op3Copy] = added.map((op) => op.id);
  const edges = await db
    .selectFrom("jobOperationDependency")
    .select(["operationId", "dependsOnId"])
    .where("jobId", "=", job.jobId)
    .where("operationId", "in", [op2Copy!, op3Copy!, job.op4])
    .execute();
  expect(edges).toEqual(
    expect.arrayContaining([
      { operationId: op3Copy, dependsOnId: op2Copy },
      { operationId: job.op4, dependsOnId: op3Copy }
    ])
  );
  expect(edges.filter((e) => e.operationId === op2Copy)).toEqual([]);
});

test("a correction that continues with no operations of its own would run nothing: it is refused, and a result is not offered it", async ({
  company: f
}) => {
  const job = await fourOperationJob(f, "op2");
  const suggest = () =>
    getCorrectionSuggestion(getTestServiceRoleClient(), {
      jobOperationStepId: job.step,
      index: 0,
      value: "Fail",
      companyId: f.companyId
    });

  await emptyCorrection(f, job.correction, "Earlier Operation");
  expect(await suggest()).toMatchObject({
    suggestedJobCorrectionId: job.correction
  });

  await emptyCorrection(f, job.correction, "Continue");
  expect(await suggest()).toBeNull();
  await expect(correctAtOp3(f, job)).rejects.toThrow(
    "The correction has no operations"
  );
});

test("a correction whose earlier operation is gone is refused", async ({
  company
}) => {
  const job = await fourOperationJob(company, null);

  await expect(correctAtOp3(company, job)).rejects.toThrow(
    "no longer on the job"
  );
});

test("getting an item's method onto a job points an Earlier Operation correction at the job's copy of its target", async ({
  company: f
}) => {
  const client = getTestServiceRoleClient();
  const actor: Actor = { type: "system", onBehalfOf: USER };
  const child = { companyId: f.companyId, createdBy: USER };
  const processId = `${f.prefix}-snapshot-process`;
  const correctionId = `${f.prefix}-snapshot-corr`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        ...child,
        id: processId,
        name: "Machine",
        defaultStandardFactor: "Hours/Piece"
      })
      .execute();
    const method = await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("itemId", "=", f.assemblyId)
      .where("companyId", "=", f.companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
    const routing = await trx
      .insertInto("methodOperation")
      .values(
        ["Rough", "Finish"].map((description, i) => ({
          ...child,
          makeMethodId: method.id,
          processId,
          description,
          order: i + 1
        }))
      )
      .returning(["id", "description"])
      .execute();
    await trx
      .insertInto("methodCorrection")
      .values({
        ...child,
        id: correctionId,
        makeMethodId: method.id,
        name: "Redo from Rough",
        returnTo: "Earlier Operation",
        targetMethodOperationId: routing.find(
          (op) => op.description === "Rough"
        )!.id
      })
      .execute();
    await trx
      .insertInto("methodOperation")
      .values({
        ...child,
        makeMethodId: method.id,
        methodCorrectionId: correctionId,
        processId,
        description: "Deburr",
        order: 1
      })
      .execute();
  });
  const { jobId } = await createJob(f, "snapshot");

  await getMethod(
    createServiceContext({
      actor,
      company: { id: f.companyId, groupId: f.groupId },
      caller: client,
      system: () => client,
      pg: () => f.db,
      kv: () => {
        throw new Error("No operation here reads the cache");
      }
    }),
    {
      type: "itemToJob",
      sourceId: f.assemblyId,
      targetId: jobId,
      parts: {
        billOfMaterial: true,
        billOfProcess: true,
        parameters: true,
        tools: true,
        steps: true,
        workInstructions: true
      }
    }
  );

  const snapshot = await f.db
    .selectFrom("jobCorrection")
    .innerJoin(
      "jobOperation",
      "jobOperation.id",
      "jobCorrection.targetJobOperationId"
    )
    .select([
      "jobCorrection.returnTo",
      "jobOperation.jobId",
      "jobOperation.description"
    ])
    .where("jobCorrection.jobId", "=", jobId)
    .where("jobCorrection.methodCorrectionId", "=", correctionId)
    .executeTakeFirstOrThrow();
  expect(snapshot).toEqual({
    returnTo: "Earlier Operation",
    jobId,
    description: "Rough"
  });
});

test("a unit that fails again on the repeated operation goes back again, from the job's own operations", async ({
  company,
  db
}) => {
  const job = await fourOperationJob(company, "op2");
  const first = await correctAtOp3(company, job);

  const second = await correctAtOp3(company, {
    ...job,
    op3: first.operationIds.at(-1)!
  });

  const added = await db
    .selectFrom("jobOperation")
    .select("description")
    .where("reworkId", "=", second.reworkId)
    .orderBy("order", "asc")
    .execute();
  expect(added.map((op) => op.description)).toEqual(["Repair", "Op 2", "Op 3"]);
  const waits = await db
    .selectFrom("jobOperationDependency")
    .select("dependsOnId")
    .where("operationId", "=", job.op4)
    .execute();
  expect(waits.map((edge) => edge.dependsOnId)).toContain(
    second.operationIds.at(-1)
  );
});

/** Op 2 has three steps, Op 3 two before its check; each named with its place. */
async function withSteps(f: Company, job: { op2: string; op3: string }) {
  const child = {
    companyId: f.companyId,
    createdBy: USER,
    type: "Task" as const
  };
  await f.db
    .updateTable("jobOperationStep")
    .set({ sortOrder: 3 })
    .where("operationId", "=", job.op3)
    .execute();
  const rows = [
    ...[1, 2, 3].map((n) => ({ operationId: job.op2, name: `2.${n}`, n })),
    ...[1, 2].map((n) => ({ operationId: job.op3, name: `3.${n}`, n }))
  ].map(({ n, ...row }) => ({
    ...child,
    ...row,
    id: `${row.operationId}-s${n}`,
    sortOrder: n
  }));
  await f.db.insertInto("jobOperationStep").values(rows).execute();
}

/** The steps of each operation a correction added, in order. */
async function stepsOf(f: Company, operationIds: string[]) {
  const steps = await f.db
    .selectFrom("jobOperationStep")
    .select(["operationId", "name"])
    .where("operationId", "in", operationIds)
    .orderBy("sortOrder", "asc")
    .execute();
  return operationIds.map((id) =>
    steps.filter((s) => s.operationId === id).map((s) => s.name)
  );
}

test("a correction that goes back to a step repeats that step and every one after it, again on a second failure, and the operator is told the step", async ({
  company: f
}) => {
  const job = await fourOperationJob(f, "op2");
  await withSteps(f, job);
  await f.db
    .updateTable("jobCorrection")
    .set({ targetJobOperationStepId: `${job.op2}-s2` })
    .where("id", "=", job.correction)
    .execute();
  const repeated = [[], ["2.2", "2.3"], ["3.1", "3.2", "Check the fit"]];

  const first = await correctAtOp3(f, job);
  expect(await stepsOf(f, first.operationIds)).toEqual(repeated);
  const second = await correctAtOp3(f, {
    ...job,
    op3: first.operationIds.at(-1)!
  });
  expect(await stepsOf(f, second.operationIds)).toEqual(repeated);

  const suggestion = await getCorrectionSuggestion(getTestServiceRoleClient(), {
    jobOperationStepId: job.step,
    index: 0,
    value: "Fail",
    companyId: f.companyId
  });
  expect(suggestion?.corrections).toMatchObject([
    { targetOperationPosition: 2, targetStepPosition: 2 }
  ]);
});

test("a Re-inspect from a step repeats the operation from it, on the repeat too", async ({
  company: f
}) => {
  const job = await fourOperationJob(f, "op2");
  await withSteps(f, job);
  await f.db
    .updateTable("jobCorrection")
    .set({
      returnTo: "Re-inspect",
      targetJobOperationId: null,
      targetJobOperationStepId: `${job.op3}-s2`
    })
    .where("id", "=", job.correction)
    .execute();

  const first = await correctAtOp3(f, job);
  const second = await correctAtOp3(f, {
    ...job,
    op3: first.operationIds.at(-1)!
  });

  for (const run of [first, second])
    expect(await stepsOf(f, run.operationIds)).toEqual([
      [],
      ["3.2", "Check the fit"]
    ]);
});
