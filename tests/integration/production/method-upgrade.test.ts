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
  unwrap,
  USER
} from "@tests/helpers/company";
import { systemServiceOf } from "@tests/helpers/handles";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import {
  createMakeMethodVersion,
  getMethodRollout,
  snapshotMakeMethod,
  upgradeJobMethod
} from "~/modules/items/items.service";
import * as production from "~/modules/production/production.server";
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
    version: 2,
    // Set by an activation; this test snapshots the version itself.
    versionLabel: null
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

/** A job's method as the upgrade sees it: step ids and names, and its revision and version. */
async function jobMethod(jobId: string) {
  const root = await f.db
    .selectFrom("jobMakeMethod as jm")
    .leftJoin("methodVersionSnapshot as s", "s.id", "jm.sourceSnapshotId")
    .select(["jm.revision", "s.version"])
    .where("jm.jobId", "=", jobId)
    .where("jm.parentMaterialId", "is", null)
    .where("jm.companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const steps = await f.db
    .selectFrom("jobOperationStep as s")
    .innerJoin("jobOperation as o", "o.id", "s.operationId")
    .select(["s.id", "s.name"])
    .where("o.jobId", "=", jobId)
    .where("s.companyId", "=", f.companyId)
    .orderBy("s.sortOrder")
    .execute();
  return { revision: root.revision, version: root.version, steps };
}

const upgrade = (
  jobId: string,
  expectedRevision: number,
  keepJobOnConflict = false
) =>
  upgradeJobMethod(f.db, {
    jobId,
    makeMethodId: v2,
    expectedRevision,
    keepJobOnConflict,
    userId: USER,
    companyId: f.companyId
  });

const upgradeCommits = (jobId: string) =>
  f.db
    .selectFrom("methodRevision as r")
    .innerJoin("jobMakeMethod as jm", "jm.id", "r.jobMakeMethodId")
    .select(["r.source", "r.message", "r.exceptions"])
    .where("jm.jobId", "=", jobId)
    .where("r.source", "=", "Upgrade")
    .where("r.companyId", "=", f.companyId)
    .execute();

test("an upgrade takes the version's changes onto the job's own rows, once", async () => {
  await snapshot(v1);
  const jobId = await jobFromItem("up");
  await snapshot(v2);
  const before = await jobMethod(jobId);

  const first = await upgrade(jobId, before.revision);
  const again = await upgrade(jobId, before.revision);
  const after = await jobMethod(jobId);

  expect([first.ok, again.ok && again.replayed]).toEqual([true, true]);
  // The renamed step is the same row; the new step is added after it.
  expect(after.steps).toEqual([
    { id: before.steps[0]!.id, name: "Fit the new bracket" },
    { id: before.steps[1]!.id, name: "Inspect" },
    { id: expect.any(String), name: "Deburr" }
  ]);
  expect([after.revision, after.version]).toEqual([before.revision + 1, 2]);
  expect(await upgradeCommits(jobId)).toEqual([
    { source: "Upgrade", message: "Upgrade to version 2", exceptions: [] }
  ]);
  expect((await rollout())!.jobs.map((job) => job.jobId)).not.toContain(jobId);
});

test("a job that moved since the rollout, or whose recorded step the version removes, is not upgraded unless the job's side is kept", async () => {
  await snapshot(v1);
  const jobId = await jobFromItem("held");
  const inspect = await jobStep(jobId, "Inspect");
  await seed(f, async (trx) => {
    await trx
      .insertInto("jobOperationStepRecord")
      .values({
        jobOperationStepId: inspect,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .deleteFrom("methodOperationStep")
      .where("name", "=", "Inspect")
      .where("operationId", "in", (eb) =>
        eb
          .selectFrom("methodOperation")
          .select("id")
          .where("makeMethodId", "=", v2)
      )
      .where("companyId", "=", f.companyId)
      .execute();
  });
  await snapshot(v2);
  const { revision } = await jobMethod(jobId);

  expect(await upgrade(jobId, revision + 1)).toEqual({
    ok: false,
    error: "stale",
    head: revision
  });
  const held = await upgrade(jobId, revision);
  expect(
    held.ok === false && held.error === "needs_review"
      ? held.conflicts.map((c) => [c.entity, c.reason])
      : held
  ).toEqual([["step", "step_has_records"]]);
  expect(await upgradeCommits(jobId)).toEqual([]);

  expect((await upgrade(jobId, revision, true)).ok).toBe(true);
  expect((await jobMethod(jobId)).steps.map((step) => step.name)).toEqual([
    "Fit the new bracket",
    "Inspect",
    "Deburr"
  ]);
  expect(await upgradeCommits(jobId)).toEqual([
    {
      source: "Upgrade",
      message: "Upgrade to version 2",
      exceptions: [expect.any(String)]
    }
  ]);
});

test("the upgrade operation queues each job of the version's item, and names the others", async () => {
  await snapshot(v1);
  const jobId = await jobFromItem("queued");
  await snapshot(v2);
  const ctx = systemServiceOf(
    { db: f.db, companyId: f.companyId, userId: USER },
    f.groupId
  );

  expect(
    unwrap(
      await production.upgradeJobMethods(ctx, {
        makeMethodId: v2,
        jobs: [
          { jobId, expectedRevision: 1 },
          { jobId: "job_elsewhere", expectedRevision: 0 }
        ],
        keepJobOnConflict: false
      })
    )
  ).toEqual({ queued: [jobId], notFound: ["job_elsewhere"] });
  expect(
    receivedEvents({ companyId: f.companyId, jobId }).map(({ name, data }) => [
      name,
      data.makeMethodId
    ])
  ).toEqual([["carbon/method-upgrade", v2]]);
});
