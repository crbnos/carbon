// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A commit records how far it moves the method (Patch, Minor or Major); a
// version made Active takes a label bumped by that size from the one it
// replaces; and a Patch release upgrades the open jobs that take it as they are.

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
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";
import {
  commitMethodChange,
  createMakeMethodVersion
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

const activate = async (id: string) =>
  unwrap(await items.activateMethodVersion(context(), { id }));

const labelOf = async (id: string) =>
  (
    await f.db
      .selectFrom("makeMethod")
      .select("versionLabel")
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).versionLabel;

/** A Draft copy of `from`, numbered `version`. */
async function newVersion(from: string, version: number) {
  const made = await createMakeMethodVersion(client, f.db, {
    copyFromId: from,
    version,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(made.error).toBeNull();
  return made.data!.id;
}

/** The lineage of a method's row: its operation, or its step by name. */
async function lineageOf(makeMethodId: string, step?: string) {
  const lineageId = await rowLineageOf(makeMethodId, step);
  if (!lineageId) throw new Error("A method row has no lineage");
  return lineageId;
}

async function rowLineageOf(makeMethodId: string, step?: string) {
  const operation = await f.db
    .selectFrom("methodOperation")
    .select(["id", "lineageId"])
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  if (!step) return operation.lineageId;
  return (
    await f.db
      .selectFrom("methodOperationStep")
      .select("lineageId")
      .where("operationId", "=", operation.id)
      .where("name", "=", step)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow()
  ).lineageId;
}

/** One commit to a Draft, as the editor makes it. */
async function commit(
  makeMethodId: string,
  change: {
    entity: "operation" | "step";
    lineageId: string;
    fields: Record<string, unknown>;
  }
) {
  const { revision } = await f.db
    .selectFrom("makeMethod")
    .select("revision")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const result = await commitMethodChange(f.db, {
    root: { type: "make", id: makeMethodId },
    baseRevision: revision,
    changes: [{ op: "update", ...change }],
    message: "Edit",
    source: "Editor",
    idempotencyKey: `${makeMethodId}:${revision}`,
    userId: USER,
    companyId: f.companyId
  });
  expect(result).toMatchObject({ ok: true });
  return revision + 1;
}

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

// v1, a Draft: one operation with two steps.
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
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", f.assemblyId)
        .where("companyId", "=", f.companyId)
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
});

test("a commit records its size: words are a Patch, values Minor, a step turned off Major", async () => {
  const operation = await lineageOf(v1);
  const inspect = await lineageOf(v1, "Inspect");
  await commit(v1, {
    entity: "step",
    lineageId: inspect,
    fields: { name: "Inspect the bracket" }
  });
  await commit(v1, {
    entity: "operation",
    lineageId: operation,
    fields: { setupTime: 5 }
  });
  await commit(v1, {
    entity: "step",
    lineageId: inspect,
    fields: { active: false }
  });

  const sizes = await f.db
    .selectFrom("methodRevision")
    .select(["revision", "changeSize"])
    .where("makeMethodId", "=", v1)
    .where("companyId", "=", f.companyId)
    .where("source", "=", "Editor")
    .orderBy("revision")
    .execute();
  expect(sizes.map((row) => row.changeSize)).toEqual([
    "Patch",
    "Minor",
    "Major"
  ]);
});

test("the first release is 1.0.0, and each next one is bumped by the size of its change", async () => {
  expect((await activate(v1)).release).toMatchObject({
    versionLabel: "1.0.0",
    replaced: null
  });
  expect(await labelOf(v1)).toBe("1.0.0");

  const v2 = await newVersion(v1, 2);
  await commit(v2, {
    entity: "step",
    lineageId: await lineageOf(v2, "Inspect"),
    fields: { name: "Inspect the bracket" }
  });
  expect((await activate(v2)).release).toMatchObject({
    versionLabel: "1.0.1",
    changeSize: "Patch"
  });

  const v3 = await newVersion(v2, 3);
  await commit(v3, {
    entity: "operation",
    lineageId: await lineageOf(v3),
    fields: { setupTime: 5 }
  });
  expect((await activate(v3)).release).toMatchObject({
    versionLabel: "1.1.0",
    changeSize: "Minor"
  });

  const v4 = await newVersion(v3, 4);
  await commit(v4, {
    entity: "step",
    lineageId: await lineageOf(v4, "Inspect the bracket"),
    fields: { active: false }
  });
  expect((await activate(v4)).release).toMatchObject({
    versionLabel: "2.0.0",
    changeSize: "Major"
  });
  expect(await labelOf(v1)).toBe("1.0.0");
});

test("a Patch release upgrades a job that takes it as it is, and leaves one that needs review", async () => {
  await activate(v1);
  const ready = await jobFromItem("ready");
  const review = await jobFromItem("review");
  // The job renamed the step the release renames: a person picks.
  await seed(f, async (trx) => {
    await trx
      .updateTable("jobOperationStep")
      .set({ name: "Inspect twice" })
      .where("name", "=", "Inspect")
      .where("operationId", "in", (eb) =>
        eb.selectFrom("jobOperation").select("id").where("jobId", "=", review)
      )
      .where("companyId", "=", f.companyId)
      .execute();
  });

  const v2 = await newVersion(v1, 2);
  await commit(v2, {
    entity: "step",
    lineageId: await lineageOf(v2, "Inspect"),
    fields: { name: "Inspect the bracket" }
  });
  expect(await activate(v2)).toMatchObject({
    release: { versionLabel: "1.0.1", changeSize: "Patch" },
    rollout: { upgraded: 1, needsReview: 1 }
  });
  expect(
    receivedEvents({ companyId: f.companyId, jobId: ready }).map(
      ({ name, data }) => [name, data.makeMethodId]
    )
  ).toEqual([["carbon/method-upgrade", v2]]);
  expect(receivedEvents({ companyId: f.companyId, jobId: review })).toEqual([]);
});

test("a Minor release upgrades no job", async () => {
  await activate(v1);
  const jobId = await jobFromItem("open");
  const v2 = await newVersion(v1, 2);
  await commit(v2, {
    entity: "operation",
    lineageId: await lineageOf(v2),
    fields: { setupTime: 5 }
  });
  expect(await activate(v2)).toMatchObject({
    release: { versionLabel: "1.1.0", changeSize: "Minor" },
    rollout: { upgraded: 0, needsReview: 0 }
  });
  expect(receivedEvents({ companyId: f.companyId, jobId })).toEqual([]);
});
