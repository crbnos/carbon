// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An item's method is a release line: one draft of unreleased work, released
// versions that never change state backwards, and named trials beside the
// draft. A release raises the version of each operation it changed.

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
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import * as items from "~/modules/items/items.server";
import {
  commitMethodChange,
  upgradeJobMethod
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

const activate = (id: string) => items.activateMethodVersion(context(), { id });

/** A Draft or trial a person starts from `from`, as the editor's menu does. */
const start = (from: string, version: number, trialName?: string) =>
  items.createMethodVersion(context(), {
    copyFromId: from,
    version,
    trialName
  });

/** Each version of the assembly: its number, status, label and trial name. */
async function versions() {
  const rows = await f.db
    .selectFrom("makeMethod")
    .select(["version", "status", "versionLabel", "trialName"])
    .where("itemId", "=", f.assemblyId)
    .where("companyId", "=", f.companyId)
    .orderBy("version")
    .execute();
  return rows.map((row) => [
    Number(row.version),
    row.status,
    row.versionLabel,
    row.trialName
  ]);
}

/** Each operation's version on a method, by its description. */
async function operationVersions(makeMethodId: string) {
  const rows = await f.db
    .selectFrom("methodOperation")
    .select(["description", "operationVersion"])
    .where("makeMethodId", "=", makeMethodId)
    .where("companyId", "=", f.companyId)
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.description, row.operationVersion])
  );
}

/** Renames the one step of the operation `description` on a Draft. */
async function renameStep(
  makeMethodId: string,
  description: string,
  name: string
) {
  const step = await f.db
    .selectFrom("methodOperationStep as s")
    .innerJoin("methodOperation as o", "o.id", "s.operationId")
    .select("s.lineageId")
    .where("o.makeMethodId", "=", makeMethodId)
    .where("o.description", "=", description)
    .where("s.companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const { revision } = await f.db
    .selectFrom("makeMethod")
    .select("revision")
    .where("id", "=", makeMethodId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const result = await commitMethodChange(f.db, {
    root: { type: "make", id: makeMethodId },
    baseRevision: revision,
    changes: [
      {
        op: "update",
        entity: "step",
        lineageId: step.lineageId!,
        fields: { name }
      }
    ],
    message: "Edit",
    source: "Editor",
    idempotencyKey: `${makeMethodId}:${revision}`,
    userId: USER,
    companyId: f.companyId
  });
  expect(result).toMatchObject({ ok: true });
}

/** A job of the assembly with its method copied from `versionId`, or the default. */
async function jobFrom(key: string, versionId?: string) {
  const { jobId } = await createJob(f, key);
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    versionId,
    parts: ALL_PARTS
  });
  return jobId;
}

// v1, a Draft: Cut then Join, one step each.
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
    for (const [order, description] of [
      [1, "Cut"],
      [2, "Join"]
    ] as const) {
      const operation = await trx
        .insertInto("methodOperation")
        .values({ ...child, makeMethodId: v1, processId, description, order })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("methodOperationStep")
        .values({
          ...child,
          operationId: operation.id,
          name: `${description} it`,
          type: "Task",
          sortOrder: 1
        })
        .execute();
    }
  });
});

test("an item has one draft at a time: a second is refused until the first is released or discarded", async () => {
  // v1 is the draft.
  expect(await start(v1, 2)).toBeRefused({
    category: "rule",
    message:
      "This item already has a draft. Release it or discard it before starting another."
  });

  unwrap(await activate(v1));
  const v2 = unwrap(await start(v1, 2)).id;
  expect(await start(v1, 3)).toBeRefused({ category: "rule" });

  expect(
    unwrap(await items.discardMethodVersion(context(), { id: v2 }))
  ).toEqual({ id: v2, fallbackId: v1 });
  expect(await versions()).toEqual([[1, "Active", "1.0.0", null]]);
  unwrap(await start(v1, 2));
});

test("only a draft is discarded, and never the item's only version", async () => {
  expect(await items.discardMethodVersion(context(), { id: v1 })).toBeRefused({
    category: "rule",
    message: "This is the item's only method, so it cannot be discarded."
  });

  unwrap(await activate(v1));
  expect(await items.discardMethodVersion(context(), { id: v1 })).toBeRefused({
    category: "rule",
    message: "Only a draft can be discarded. A released version is kept."
  });
});

test("a discarded draft leaves the lines that pulled it pointed at the release", async () => {
  unwrap(await activate(v1));
  const v2 = unwrap(await start(v1, 2)).id;
  // Another item's method pulls the draft as a sub-assembly.
  const parent = await seed(f, async (trx) => {
    const item = await trx
      .insertInto("item")
      .values({
        readableId: `${f.prefix}-TOP`,
        name: "Top assembly",
        type: "Part",
        replenishmentSystem: "Make",
        defaultMethodType: "Make to Order",
        itemTrackingType: "Inventory",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const method = await trx
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", item.id)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    const line = await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: method.id,
        itemId: f.assemblyId,
        itemType: "Part",
        methodType: "Make to Order",
        materialMakeMethodId: v2,
        quantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return line.id;
  });

  unwrap(await items.discardMethodVersion(context(), { id: v2 }));

  const line = await f.db
    .selectFrom("methodMaterial")
    .select("materialMakeMethodId")
    .where("id", "=", parent)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(line.materialMakeMethodId).toBe(v1);
});

test("an archived version is never made Active again: reverting to it starts a draft, released under the next label", async () => {
  unwrap(await activate(v1));
  const v2 = unwrap(await start(v1, 2)).id;
  await renameStep(v2, "Join", "Join and clamp");
  unwrap(await activate(v2));

  expect(await activate(v1)).toBeRefused({});
  expect(await versions()).toEqual([
    [1, "Archived", "1.0.0", null],
    [2, "Active", "1.0.1", null]
  ]);

  const reverted = unwrap(await start(v1, 3)).id;
  unwrap(await activate(reverted));
  // The draft was copied with v1's numbers; the release counts on from v2's.
  expect(await operationVersions(reverted)).toEqual({ Cut: 1, Join: 3 });
  expect(await versions()).toEqual([
    [1, "Archived", "1.0.0", null],
    [2, "Archived", "1.0.1", null],
    [3, "Active", "1.0.2", null]
  ]);
});

test("a release raises the version of the operation it changed, and a job made from it carries the numbers", async () => {
  unwrap(await activate(v1));
  expect(await operationVersions(v1)).toEqual({ Cut: 1, Join: 1 });

  const v2 = unwrap(await start(v1, 2)).id;
  await renameStep(v2, "Join", "Join and clamp");
  // Unreleased, the draft still shows what its source was released with.
  expect(await operationVersions(v2)).toEqual({ Cut: 1, Join: 1 });
  unwrap(await activate(v2));
  expect(await operationVersions(v2)).toEqual({ Cut: 1, Join: 2 });

  const jobId = await jobFrom("1");
  const copied = await f.db
    .selectFrom("jobOperation")
    .select(["description", "operationVersion"])
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    Object.fromEntries(copied.map((o) => [o.description, o.operationVersion]))
  ).toEqual({ Cut: 1, Join: 2 });
});

test("a trial needs a released version, sits beside the draft, and is released only once promoted", async () => {
  expect(await start(v1, 2, "Torque at 28")).toBeRefused({
    category: "rule",
    message: "Release this item's method before starting a trial of it."
  });

  unwrap(await activate(v1));
  const draft = unwrap(await start(v1, 2)).id;
  const trial = unwrap(await start(v1, 3, "Torque at 28")).id;
  unwrap(await start(v1, 4, "No sealant"));
  expect(await versions()).toEqual([
    [1, "Active", "1.0.0", null],
    [2, "Draft", null, null],
    [3, "Draft", null, "Torque at 28"],
    [4, "Draft", null, "No sealant"]
  ]);

  expect(await activate(trial)).toBeRefused({
    category: "rule",
    message:
      "A trial is not released as it is. Promote it to the draft, then release the draft."
  });
  expect(await items.promoteMethodTrial(context(), { id: trial })).toBeRefused({
    category: "rule",
    message:
      "This item already has a draft. Release it or discard it before promoting a trial."
  });
  expect(await items.promoteMethodTrial(context(), { id: draft })).toBeRefused({
    category: "rule",
    message: "Only a trial can be promoted."
  });

  unwrap(await activate(draft));
  unwrap(await items.promoteMethodTrial(context(), { id: trial }));
  expect(await versions()).toEqual([
    [1, "Archived", "1.0.0", null],
    [2, "Active", "1.0.1", null],
    [3, "Draft", null, null],
    [4, "Draft", null, "No sealant"]
  ]);
});

test("a job is marked with the trial it was made from, 'Draft' for the draft, and nothing for a release", async () => {
  unwrap(await activate(v1));
  const draft = unwrap(await start(v1, 2)).id;
  const trial = unwrap(await start(v1, 3, "Torque at 28")).id;

  const marks = await Promise.all(
    (
      [
        ["1", undefined],
        ["2", draft],
        ["3", trial]
      ] as const
    ).map(async ([key, versionId]) => {
      const jobId = await jobFrom(key, versionId);
      const job = await f.db
        .selectFrom("job")
        .select("trialName")
        .where("id", "=", jobId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow();
      return job.trialName;
    })
  );
  expect(marks).toEqual([null, "Draft", "Torque at 28"]);
});

test("an upgraded job takes the released version's number and its operations' versions", async () => {
  unwrap(await activate(v1));
  const jobId = await jobFrom("1");
  const v2 = unwrap(await start(v1, 2)).id;
  await renameStep(v2, "Join", "Join and clamp");
  unwrap(await activate(v2));

  const root = () =>
    f.db
      .selectFrom("jobMakeMethod")
      .select(["revision", "version"])
      .where("jobId", "=", jobId)
      .where("parentMaterialId", "is", null)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
  const upgraded = await upgradeJobMethod(f.db, {
    jobId,
    makeMethodId: v2,
    expectedRevision: (await root()).revision,
    keepJobOnConflict: false,
    userId: USER,
    companyId: f.companyId
  });
  expect(upgraded).toMatchObject({ ok: true });

  expect(Number((await root()).version)).toBe(2);
  const operations = await f.db
    .selectFrom("jobOperation")
    .select(["description", "operationVersion"])
    .where("jobId", "=", jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    Object.fromEntries(
      operations.map((o) => [o.description, o.operationVersion])
    )
  ).toEqual({ Cut: 1, Join: 2 });
});
