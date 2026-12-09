// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A released version rolls out to the open jobs of its item: each job is read
// against the version it was copied from, so the rollout shows which jobs an
// upgrade can apply to as they are and which need a person to choose.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import {
  type Company,
  createCompany,
  createJob,
  seed,
  USER
} from "@tests/helpers/company";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  createMakeMethodVersion,
  getMethodRollout,
  snapshotMakeMethod
} from "~/modules/items/items.service";
import { getMethod } from "~/modules/production/production.service";

const client = getTestServiceRoleClient();
const SYSTEM: Actor = { type: "system", onBehalfOf: USER };
const ALL_PARTS = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

let f: Company;
let v1: string;
let v2: string;

const context = () =>
  createServiceContext({
    actor: SYSTEM,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => f.db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

/** A job of the assembly, copied from its Active version. */
async function jobFromItem(key: string) {
  const { jobId } = await createJob(f, key);
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  return jobId;
}

/** The id of the named step on a job's method. */
async function jobStep(jobId: string, name: string) {
  const { id } = await f.db
    .selectFrom("jobOperationStep as s")
    .innerJoin("jobOperation as o", (join) =>
      join
        .onRef("o.id", "=", "s.operationId")
        .onRef("o.companyId", "=", "s.companyId")
    )
    .select("s.id")
    .where("o.jobId", "=", jobId)
    .where("s.name", "=", name)
    .where("s.companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return id;
}

const snapshot = (makeMethodId: string) =>
  snapshotMakeMethod(f.db, {
    makeMethodId,
    companyId: f.companyId,
    userId: USER
  });

// v1: one operation with two steps. v2 renames one step and adds another.
test.beforeEach(async ({ db }) => {
  f = await createCompany(db);
  const processId = `${f.prefix}-process`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    v1 = (
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("itemId", "=", f.assemblyId)
        .where("companyId", "=", f.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const child = { companyId: f.companyId, createdBy: USER };
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        ...child,
        makeMethodId: v1,
        processId,
        description: "Assemble"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperationStep")
      .values([
        {
          ...child,
          operationId: operation.id,
          name: "Fit the bracket",
          type: "Task",
          sortOrder: 1
        },
        {
          ...child,
          operationId: operation.id,
          name: "Inspect",
          type: "Task",
          sortOrder: 2
        }
      ])
      .execute();
  });

  const version = await createMakeMethodVersion(client, f.db, {
    copyFromId: v1,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(version.error).toBeNull();
  v2 = version.data!.id;
  await seed(f, async (trx) => {
    const operation = await trx
      .selectFrom("methodOperation")
      .select("id")
      .where("makeMethodId", "=", v2)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("methodOperationStep")
      .set({ name: "Fit the new bracket" })
      .where("operationId", "=", operation.id)
      .where("name", "=", "Fit the bracket")
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .insertInto("methodOperationStep")
      .values({
        operationId: operation.id,
        name: "Deburr",
        type: "Task",
        sortOrder: 3,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
});

const rollout = (limit = 25, after?: string) =>
  getMethodRollout(f.db, f.companyId, { makeMethodId: v2, limit, after });

test("each open job of an older version shows what an upgrade would do to it", async () => {
  const unbased = await jobFromItem("unbased");
  await snapshot(v1);
  const fresh = await jobFromItem("fresh");
  const recorded = await jobFromItem("recorded");
  const edited = await jobFromItem("edited");
  const completed = await jobFromItem("completed");
  const recordedStep = await jobStep(recorded, "Inspect");
  const editedStep = await jobStep(edited, "Fit the bracket");
  await seed(f, async (trx) => {
    await trx
      .insertInto("jobOperationStepRecord")
      .values({
        jobOperationStepId: recordedStep,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("jobOperationStep")
      .set({ name: "Fit and torque the bracket" })
      .where("id", "=", editedStep)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", completed)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  await snapshot(v2);

  const result = await rollout();
  const byJob = new Map(result!.jobs.map((job) => [job.jobId, job]));
  expect(result!.target).toEqual({
    makeMethodId: v2,
    itemId: f.assemblyId,
    version: 2
  });
  expect(
    [unbased, fresh, recorded, edited, completed].map((id) => {
      const job = byJob.get(id);
      return job && [job.state, job.fromVersion, job.changeCount];
    })
  ).toEqual([
    ["no_base", null, 0],
    // The rename and the new step.
    ["ready_unstarted", 1, 2],
    ["ready", 1, 2],
    // The new step only: the rename meets the job's own.
    ["needs_review", 1, 1],
    undefined
  ]);
  expect(
    byJob
      .get(edited)!
      .conflicts.map(({ entity, field, reason, theirs, ours }) => ({
        entity,
        field,
        reason,
        theirs,
        ours
      }))
  ).toEqual([
    {
      entity: "step",
      field: "name",
      reason: "both_changed",
      theirs: "Fit the new bracket",
      ours: "Fit and torque the bracket"
    }
  ]);
});

test("a job already on the version is not listed, and pages do not overlap", async () => {
  await snapshot(v1);
  const jobs = [
    await jobFromItem("a"),
    await jobFromItem("b"),
    await jobFromItem("c")
  ];
  await snapshot(v2);
  await seed(f, async (trx) => {
    await trx
      .updateTable("makeMethod")
      .set({ status: "Archived" })
      .where("id", "=", v1)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("id", "=", v2)
      .where("companyId", "=", f.companyId)
      .execute();
  });
  await jobFromItem("current");

  const first = await rollout(2);
  const second = await rollout(2, first!.nextAfter!);
  expect(first!.jobs).toHaveLength(2);
  expect(second!.nextAfter).toBeNull();
  expect(
    [...first!.jobs, ...second!.jobs].map((job) => job.jobId).sort()
  ).toEqual([...jobs].sort());
});

test("a version with no snapshot, or of another company, has no rollout", async ({
  db
}) => {
  expect(await rollout()).toBeNull();
  await snapshot(v2);
  const other = await createCompany(db);
  expect(
    await getMethodRollout(f.db, other.companyId, {
      makeMethodId: v2,
      limit: 25
    })
  ).toBeNull();
});
