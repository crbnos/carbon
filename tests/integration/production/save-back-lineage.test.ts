// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job saved back to its item keeps the lineage of the rows it replaces, so a
// release compares the new version with the old one row by row. A sub-assembly
// a locked change notice holds refuses the save, naming the item and notice.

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
  readMakeMethodSnapshot
} from "~/modules/items/items.service";
import {
  changeSizeBetween,
  snapshotChanges
} from "~/modules/items/items.utils";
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

test.beforeAll(async ({ db }) => {
  f = await createCompany(db);
  await seed(f, async (trx) => {
    await trx
      .updateTable("item")
      .set({ unitOfMeasureCode: "EA" })
      .where("id", "=", f.partId)
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: `${f.prefix}-cut`,
        name: "Cut",
        defaultStandardFactor: "Hours/Piece",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
});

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

/** Each row of a method by what names it, with its lineage. */
async function lineages(makeMethodId: string) {
  const operations = await f.db
    .selectFrom("methodOperation")
    .select(["id", "description", "lineageId"])
    .where("makeMethodId", "=", makeMethodId)
    .orderBy("order")
    .execute();
  const operationIds = operations.map((operation) => operation.id);
  const named = (rows: { name: string; lineageId: string | null }[]) =>
    Object.fromEntries(rows.map((row) => [row.name, row.lineageId]));
  return {
    operations: named(
      operations.map((operation) => ({
        name: operation.description ?? "",
        lineageId: operation.lineageId
      }))
    ),
    materials: named(
      (
        await f.db
          .selectFrom("methodMaterial")
          .select(["itemId as name", "lineageId"])
          .where("makeMethodId", "=", makeMethodId)
          .execute()
      ).map((row) => ({ name: row.name ?? "", lineageId: row.lineageId }))
    ),
    steps: named(
      await f.db
        .selectFrom("methodOperationStep")
        .select(["name", "lineageId"])
        .where("operationId", "in", operationIds)
        .execute()
    ),
    parameters: named(
      await f.db
        .selectFrom("methodOperationParameter")
        .select(["key as name", "lineageId"])
        .where("operationId", "in", operationIds)
        .execute()
    )
  };
}

test("a job saved back into a Draft keeps the lineage of the version's rows, so a release compares them row by row", async ({
  db
}) => {
  const child = { companyId: f.companyId, createdBy: USER };
  let version1 = "";
  await seed(f, async (trx) => {
    version1 = (
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("itemId", "=", f.assemblyId)
        .where("companyId", "=", f.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const [cut, weld] = await trx
      .insertInto("methodOperation")
      .values(
        ["Cut", "Weld"].map((description, i) => ({
          ...child,
          makeMethodId: version1,
          processId: `${f.prefix}-cut`,
          description,
          order: i + 1,
          customFields: {}
        }))
      )
      .returning("id")
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        ...child,
        makeMethodId: version1,
        methodOperationId: cut!.id,
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA",
        customFields: {}
      })
      .execute();
    await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        operationId: weld!.id,
        name: "Bead width",
        type: "Value"
      })
      .execute();
    await trx
      .insertInto("methodOperationParameter")
      .values({ ...child, operationId: weld!.id, key: "Amps", value: "120" })
      .execute();
  });
  const v1 = await lineages(version1);

  const { jobId } = await createJob(f, "lineage");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  // The job changes one operation and adds another.
  const weld = await db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "processId"])
    .where("jobId", "=", jobId)
    .where("description", "=", "Weld")
    .executeTakeFirstOrThrow();
  await db
    .updateTable("jobOperation")
    .set({ description: "Weld and grind" })
    .where("jobId", "=", jobId)
    .where("description", "=", "Weld")
    .execute();
  await db
    .insertInto("jobOperation")
    .values({
      ...child,
      jobId,
      jobMakeMethodId: weld.jobMakeMethodId,
      processId: weld.processId,
      description: "Deburr",
      order: 3
    })
    .execute();

  const version2 = await createMakeMethodVersion(client, db, {
    copyFromId: version1,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(version2.error).toBeNull();
  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: version2.data!.id,
    parts: ALL_PARTS
  });

  const v2 = await lineages(version2.data!.id);
  expect(v2.operations.Cut).toBe(v1.operations.Cut);
  expect(v2.operations["Weld and grind"]).toBe(v1.operations.Weld);
  expect(Object.values(v1.operations)).not.toContain(v2.operations.Deburr);
  expect(v2.materials).toEqual(v1.materials);
  expect(v2.steps).toEqual(v1.steps);
  expect(v2.parameters).toEqual(v1.parameters);

  const base = await readMakeMethodSnapshot(db, version1, f.companyId);
  const next = await readMakeMethodSnapshot(db, version2.data!.id, f.companyId);
  const changes = snapshotChanges(base!, next!);
  expect(changes.filter((change) => change.op === "delete")).toEqual([]);
  expect(
    changes
      .filter((change) => change.entity === "operation")
      .map(({ lineageId, op }) => ({ lineageId, op }))
      .sort((a, b) => a.op.localeCompare(b.op))
  ).toEqual([
    { lineageId: v2.operations.Deburr, op: "create" },
    { lineageId: v1.operations.Weld, op: "update" }
  ]);
  // A new operation in the routing.
  expect(changeSizeBetween(base!, next!)).toEqual("Major");
});

test("a sub-assembly held by a locked change notice refuses save-back naming the item and the notice", async ({
  db
}) => {
  const subId = `${f.prefix}-held-sub`;
  const topId = `${f.prefix}-held-top`;
  const jobId = `${f.prefix}-job-held`;
  const noticeId = `${f.prefix}-co`;
  let subMethod = "";
  await seed(f, async (trx) => {
    await trx
      .insertInto("changeOrder")
      .values({
        id: noticeId,
        changeOrderId: `${f.prefix}-EC`,
        name: "Held notice",
        status: "Start",
        openDate: "2026-01-01",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("item")
      .values(
        [
          { id: subId, name: "Shelf" },
          { id: topId, name: "Rack" }
        ].map((item) => ({
          ...item,
          readableId: item.id.toUpperCase(),
          type: "Part" as const,
          itemTrackingType: "Inventory" as const,
          replenishmentSystem: "Make" as const,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
    const methodOf = async (itemId: string) =>
      (
        await trx
          .selectFrom("makeMethod")
          .select("id")
          .where("itemId", "=", itemId)
          .where("companyId", "=", f.companyId)
          .executeTakeFirstOrThrow()
      ).id;
    // The sub-assembly's only version is a Draft the notice holds.
    subMethod = await methodOf(subId);
    await trx
      .updateTable("makeMethod")
      .set({ changeOrderId: noticeId })
      .where("id", "=", subMethod)
      .execute();
    const topMethod = await methodOf(topId);
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: topMethod,
        itemId: subId,
        itemType: "Part",
        methodType: "Make to Order",
        materialMakeMethodId: subMethod,
        quantity: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: "J-held",
        itemId: topId,
        quantity: 1,
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: topId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  await db
    .updateTable("changeOrder")
    .set({ status: "Implementation" })
    .where("id", "=", noticeId)
    .execute();
  const topMethod = await db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", topId)
    .executeTakeFirstOrThrow();

  await expect(
    getMethod(context(), {
      type: "jobToItem",
      sourceId: jobId,
      targetId: topMethod.id,
      parts: ALL_PARTS
    })
  ).rejects.toThrow(
    `Sub-assembly ${subId.toUpperCase()} is held by change notice ${f.prefix}-EC (Implementation); release or reopen it first`
  );
  // No Draft was made for the sub-assembly.
  expect(
    (
      await db
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", subId)
        .execute()
    ).map(({ id }) => id)
  ).toEqual([subMethod]);
});
