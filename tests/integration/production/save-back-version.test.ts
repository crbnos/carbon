// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job saved back to its item writes its operations and BOM lines into the
// same method, the target, even when the job was made from an older version.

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
import type { Db } from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import { createMakeMethodVersion } from "~/modules/items/items.service";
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
let version1: string;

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
    version1 = (
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("itemId", "=", f.assemblyId)
        .where("companyId", "=", f.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await addRouting(trx, version1, "Cut", {
      itemId: f.partId,
      methodType: "Pull from Inventory",
      quantity: 2
    });
  });
});

/** One operation on a make method, with one BOM line consumed at it. */
async function addRouting(
  trx: Parameters<Parameters<typeof seed>[1]>[0],
  makeMethodId: string,
  description: string,
  line: {
    itemId: string;
    methodType: "Pull from Inventory" | "Make to Order";
    quantity: number;
    materialMakeMethodId?: string;
  }
) {
  const child = { companyId: f.companyId, createdBy: USER };
  const operation = await trx
    .insertInto("methodOperation")
    .values({
      ...child,
      makeMethodId,
      processId: `${f.prefix}-cut`,
      description
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await trx
    .insertInto("methodMaterial")
    .values({
      ...child,
      ...line,
      makeMethodId,
      methodOperationId: operation.id,
      itemType: "Part",
      unitOfMeasureCode: "EA"
    })
    .execute();
}

const context = (db: Db = f.db) =>
  createServiceContext({
    actor: SYSTEM,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => db,
    kv: () => {
      throw new Error("No operation here reads the cache");
    }
  });

/** A method's operations, and its BOM lines with whether each is consumed
 *  at one of the method's own operations. */
async function contents(makeMethodId: string) {
  const { rows: operations } = await sql<{ description: string }>`
    SELECT "description" FROM "methodOperation"
    WHERE "makeMethodId" = ${makeMethodId}
    ORDER BY "description"
  `.execute(f.db);
  const { rows: materials } = await sql<{
    itemId: string;
    quantity: number;
    atOwnOperation: boolean;
  }>`
    SELECT m."itemId", m."quantity"::float AS "quantity",
      op."makeMethodId" IS NOT DISTINCT FROM m."makeMethodId" AS "atOwnOperation"
    FROM "methodMaterial" m
    LEFT JOIN "methodOperation" op ON op."id" = m."methodOperationId"
    WHERE m."makeMethodId" = ${makeMethodId}
    ORDER BY m."itemId"
  `.execute(f.db);
  return {
    operations: operations.map((operation) => operation.description),
    materials
  };
}

test("a job made from version 1 saves back into the active version 2", async ({
  db
}) => {
  const { jobId } = await createJob(f, "v1");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  const before = await contents(version1);
  expect(before).toEqual({
    operations: ["Cut"],
    materials: [{ itemId: f.partId, quantity: 2, atOwnOperation: true }]
  });

  const version2 = await createMakeMethodVersion(client, db, {
    copyFromId: version1,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(version2.error).toBeNull();
  // As activating version 2 does: the old Active version is archived.
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Archived" })
    .where("id", "=", version1)
    .execute();
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", version2.data!.id)
    .execute();

  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: version2.data!.id,
    parts: ALL_PARTS
  });

  expect(await contents(version2.data!.id)).toEqual(before);
  expect(await contents(version1)).toEqual(before);
});

test("a sub-assembly saves into its own item's active method, with its job or alone", async ({
  db
}) => {
  const subId = `${f.prefix}-sub`;
  const topId = `${f.prefix}-top`;
  const jobId = `${f.prefix}-job-top`;
  let subVersion1 = "";
  let topMethod = "";
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        [
          { id: subId, name: "Bracket" },
          { id: topId, name: "Frame" }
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
    const activate = async (itemId: string) =>
      (
        await trx
          .updateTable("makeMethod")
          .set({ status: "Active" })
          .where("itemId", "=", itemId)
          .where("companyId", "=", f.companyId)
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    subVersion1 = await activate(subId);
    topMethod = await activate(topId);
    await addRouting(trx, subVersion1, "Weld", {
      itemId: f.partId,
      methodType: "Pull from Inventory",
      quantity: 3
    });
    await addRouting(trx, topMethod, "Assemble", {
      itemId: subId,
      methodType: "Make to Order",
      quantity: 1,
      materialMakeMethodId: subVersion1
    });
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: "J-top",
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
  const top = await contents(topMethod);
  const sub = await contents(subVersion1);
  expect(top).toEqual({
    operations: ["Assemble"],
    materials: [{ itemId: subId, quantity: 1, atOwnOperation: true }]
  });
  expect(sub).toEqual({
    operations: ["Weld"],
    materials: [{ itemId: f.partId, quantity: 3, atOwnOperation: true }]
  });

  const subVersion2 = await createMakeMethodVersion(client, db, {
    copyFromId: subVersion1,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(subVersion2.error).toBeNull();
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Archived" })
    .where("id", "=", subVersion1)
    .execute();
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Active" })
    .where("id", "=", subVersion2.data!.id)
    .execute();

  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: topMethod,
    parts: ALL_PARTS
  });
  expect(await contents(topMethod)).toEqual(top);
  expect(await contents(subVersion2.data!.id)).toEqual(sub);
  expect(await contents(subVersion1)).toEqual(sub);

  // Saved on its own, the sub-assembly brings only its own operations.
  const subLevel = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("itemId", "=", subId)
    .executeTakeFirstOrThrow();
  await getMethod(context(), {
    type: "jobMakeMethodToItem",
    sourceId: subLevel.id,
    targetId: subVersion2.data!.id,
    parts: ALL_PARTS
  });
  expect(await contents(subVersion2.data!.id)).toEqual(sub);
  expect(await contents(topMethod)).toEqual(top);
});

test("a sub-assembly with no make method left fails the save-back only when its BOM is saved", async () => {
  const subId = `${f.prefix}-arch-sub`;
  const topId = `${f.prefix}-arch-top`;
  const jobId = `${f.prefix}-job-arch`;
  let subMethod = "";
  let topMethod = "";
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        [
          { id: subId, name: "Hinge" },
          { id: topId, name: "Door" }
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
    const activate = async (itemId: string) =>
      (
        await trx
          .updateTable("makeMethod")
          .set({ status: "Active" })
          .where("itemId", "=", itemId)
          .where("companyId", "=", f.companyId)
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    subMethod = await activate(subId);
    topMethod = await activate(topId);
    // The sub-assembly has BOM lines but no operations.
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: subMethod,
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 4,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await addRouting(trx, topMethod, "Assemble", {
      itemId: subId,
      methodType: "Make to Order",
      quantity: 1,
      materialMakeMethodId: subMethod
    });
    await trx
      .insertInto("job")
      .values({
        id: jobId,
        jobId: "J-arch",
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
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Archived" })
    .where("id", "=", subMethod)
    .execute();

  // The routing alone has nothing to write at the sub-assembly's level.
  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: topMethod,
    parts: { ...ALL_PARTS, billOfMaterial: false }
  });
  const saved = await contents(topMethod);
  expect(saved.operations).toEqual(["Assemble"]);

  await expect(
    getMethod(context(), {
      type: "jobToItem",
      sourceId: jobId,
      targetId: topMethod,
      parts: ALL_PARTS
    })
  ).rejects.toThrow(`${subId.toUpperCase()} has no make method`);
  expect(await contents(topMethod)).toEqual(saved);
  expect(await contents(subMethod)).toEqual({
    operations: [],
    materials: [{ itemId: f.partId, quantity: 4, atOwnOperation: false }]
  });
});

test("concurrent saves replace an empty method with one complete routing and BOM", async ({
  connect
}) => {
  const { jobId } = await createJob(f, "concurrent-save");
  const target = await f.db
    .insertInto("makeMethod")
    .values({
      itemId: f.assemblyId,
      version: 101,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const holder = await connect();
  const writers = await Promise.all([connect(), connect()]);
  const pids = await Promise.all(writers.map(backendPid));
  const saves: Promise<unknown>[] = [];

  try {
    await holder.transaction().execute(async (trx) => {
      // Both saves start before either can insert into the empty target.
      await trx
        .selectFrom("makeMethod")
        .select("id")
        .where("id", "=", target.id)
        .where("companyId", "=", f.companyId)
        .forUpdate()
        .execute();
      saves.push(
        ...writers.map((db) =>
          getMethod(context(db), {
            type: "jobToItem",
            sourceId: jobId,
            targetId: target.id,
            parts: ALL_PARTS
          })
        )
      );
      void Promise.allSettled(saves);
      await vi.waitUntil(
        async () => {
          const { rows } = await sql<{ count: number }>`
            SELECT count(*)::int AS count FROM pg_stat_activity
            WHERE pid = ANY(${pids}) AND wait_event_type = 'Lock'
          `.execute(trx);
          return rows[0]?.count === writers.length;
        },
        { timeout: 15_000, interval: 20 }
      );
    });
    await Promise.all(saves);
    expect(await contents(target.id)).toEqual({
      operations: ["Assemble"],
      materials: [{ itemId: f.partId, quantity: 2, atOwnOperation: true }]
    });
  } finally {
    await Promise.allSettled(saves);
  }
});

test("a save keeps material quantities and step splits from the same source snapshot", async ({
  connect
}) => {
  const { jobId, operationId, materialId } = await createJob(
    f,
    "snapshot-save"
  );
  const step = await f.db
    .insertInto("jobOperationStep")
    .values({
      operationId,
      name: "Fit the bracket",
      type: "Task",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("jobMaterialStep")
    .values({
      jobMaterialId: materialId,
      jobOperationStepId: step.id,
      quantity: 1
    })
    .execute();
  const target = await f.db
    .insertInto("makeMethod")
    .values({
      itemId: f.assemblyId,
      version: 102,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const holder = await connect();
  const writer = await connect();
  const holderPid = await backendPid(holder);
  const writerPid = await backendPid(writer);
  let save: Promise<unknown> | undefined;

  try {
    await holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("makeMethod")
        .select("id")
        .where("id", "=", target.id)
        .where("companyId", "=", f.companyId)
        .forUpdate()
        .execute();
      save = getMethod(context(writer), {
        type: "jobToItem",
        sourceId: jobId,
        targetId: target.id,
        parts: ALL_PARTS
      });
      void Promise.allSettled([save]);
      await waitUntilBlocked(trx, holderPid, writerPid);

      // Editing the source during a save must not splice the new step split
      // onto a BOM quantity the save already read.
      await f.db.transaction().execute(async (edit) => {
        await edit
          .updateTable("jobMaterial")
          .set({ quantity: 6, estimatedQuantity: 6 })
          .where("id", "=", materialId)
          .where("companyId", "=", f.companyId)
          .execute();
        await edit
          .updateTable("jobMaterialStep")
          .set({ quantity: 3 })
          .where("jobMaterialId", "=", materialId)
          .where("jobOperationStepId", "=", step.id)
          .execute();
      });
    });
    await save;
    const { rows } = await sql<{ quantity: number; stepQuantity: number }>`
      SELECT m."quantity"::float AS quantity, s."quantity"::float AS "stepQuantity"
      FROM "methodMaterial" m
      JOIN "methodMaterialStep" s ON s."methodMaterialId" = m.id
      WHERE m."makeMethodId" = ${target.id} AND m."companyId" = ${f.companyId}
    `.execute(f.db);
    expect(rows).toEqual([{ quantity: 2, stepQuantity: 1 }]);
  } finally {
    if (save) await Promise.allSettled([save]);
  }
});
