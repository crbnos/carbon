// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A method row keeps its lineage through every copy (a new version, a quote
// line, a job), so the editor, the diff and a job upgrade pair "op 20 in v5"
// with "op 20 in v6" and "op 20 on J-104". Each copy is one commit of the
// root it writes, and a kit part's point of use follows its line and step.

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
import { sql } from "kysely";
import {
  createMakeMethodVersion,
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
let sourceMethodId: string;
const quoteId = () => `${f.prefix}-quote`;

test.beforeEach(async ({ db }) => {
  f = await createCompany(db);
  const toolId = `${f.prefix}-tool`;
  const processId = `${f.prefix}-process`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: toolId,
        readableId: `${f.prefix}-TOOL`,
        name: "Press",
        type: "Tool",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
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
    sourceMethodId = (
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
        makeMethodId: sourceMethodId,
        processId,
        description: "Assemble"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const step = await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        operationId: operation.id,
        name: "Fit the bracket",
        type: "Task"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperationStepSlide")
      .values({ ...child, stepId: step.id, imagePath: "bracket.png" })
      .execute();
    await trx
      .insertInto("methodOperationTool")
      .values({ ...child, operationId: operation.id, toolId, quantity: 1 })
      .execute();
    await trx
      .insertInto("methodOperationParameter")
      .values({ ...child, operationId: operation.id, key: "Force", value: "1" })
      .execute();
    const material = await trx
      .insertInto("methodMaterial")
      .values({
        ...child,
        makeMethodId: sourceMethodId,
        methodOperationId: operation.id,
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodMaterialUse")
      .values({
        ...child,
        kitMaterialId: material.id,
        itemId: f.partId,
        methodOperationStepId: step.id,
        quantity: 1
      })
      .execute();

    await trx
      .insertInto("quote")
      .values({
        ...child,
        id: quoteId(),
        quoteId: `${f.prefix}-Q`,
        customerId: f.customerId,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id: quoteId(), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id: quoteId(), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        ...child,
        id: `${quoteId()}-a`,
        quoteId: quoteId(),
        itemId: f.assemblyId,
        description: "Assembly",
        methodType: "Make to Order",
        unitOfMeasureCode: "EA",
        quantity: [1]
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

/**
 * The lineage ids of one method, job or quote line, by entity, and its points
 * of use as (line lineage, step lineage) pairs.
 */
async function lineages(
  kind: "method" | "job" | "quote",
  scope: string,
  value: string
) {
  const table = (name: string) => sql.table(`${kind}${name}`);
  const where = (alias: string) =>
    sql`${sql.ref(`${alias}.${scope}`)} = ${value} AND ${sql.ref(`${alias}.companyId`)} = ${f.companyId}`;
  const { rows } = await sql<{ entity: string; lineageId: string }>`
    SELECT 'operation' AS entity, o."lineageId" FROM ${table("Operation")} o WHERE ${where("o")}
    UNION ALL SELECT 'step', s."lineageId" FROM ${table("OperationStep")} s
      JOIN ${table("Operation")} o ON o.id = s."operationId" WHERE ${where("o")}
    UNION ALL SELECT 'slide', sl."lineageId" FROM ${table("OperationStepSlide")} sl
      JOIN ${table("OperationStep")} s ON s.id = sl."stepId"
      JOIN ${table("Operation")} o ON o.id = s."operationId" WHERE ${where("o")}
    UNION ALL SELECT 'tool', t."lineageId" FROM ${table("OperationTool")} t
      JOIN ${table("Operation")} o ON o.id = t."operationId" WHERE ${where("o")}
    UNION ALL SELECT 'parameter', p."lineageId" FROM ${table("OperationParameter")} p
      JOIN ${table("Operation")} o ON o.id = p."operationId" WHERE ${where("o")}
    UNION ALL SELECT 'material', m."lineageId" FROM ${table("Material")} m WHERE ${where("m")}
    UNION ALL SELECT 'use', m."lineageId" || '@' || s."lineageId" FROM ${table("MaterialUse")} u
      JOIN ${table("Material")} m ON m.id = u."kitMaterialId"
      JOIN ${table("OperationStep")} s ON s.id = ${sql.ref(`u.${kind}OperationStepId`)}
      WHERE ${where("m")}
    ORDER BY 1, 2
  `.execute(f.db);
  return rows;
}

/** The copies recorded on a root: their source and the revision each made. */
async function copyCommits(
  column: "makeMethodId" | "jobMakeMethodId" | "quoteMakeMethodId",
  rootId: string
) {
  return f.db
    .selectFrom("methodRevision")
    .select(["revision", "source"])
    .where(column, "=", rootId)
    .where("companyId", "=", f.companyId)
    .orderBy("revision")
    .execute();
}

test("a job made from an item keeps each row's lineage and its points of use, as one commit", async () => {
  const source = await lineages("method", "makeMethodId", sourceMethodId);
  expect(source.map((row) => row.entity)).toEqual([
    "material",
    "operation",
    "parameter",
    "slide",
    "step",
    "tool",
    "use"
  ]);
  const { jobId } = await createJob(f, "copy");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });

  expect(await lineages("job", "jobId", jobId)).toEqual(source);
  const root = await f.db
    .selectFrom("jobMakeMethod")
    .select(["id", "revision"])
    .where("jobId", "=", jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  expect(root.revision).toBe(1);
  expect(await copyCommits("jobMakeMethodId", root.id)).toEqual([
    { revision: 1, source: "Copy" }
  ]);
});

test("a new make method version keeps every lineage and point of use", async ({
  db
}) => {
  const result = await createMakeMethodVersion(client, db, {
    copyFromId: sourceMethodId,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(result.error).toBeNull();
  expect(await lineages("method", "makeMethodId", result.data!.id)).toEqual(
    await lineages("method", "makeMethodId", sourceMethodId)
  );
  expect(await copyCommits("makeMethodId", result.data!.id)).toEqual([
    { revision: 1, source: "Copy" }
  ]);
});

test("a quote line made from an item, and a job made from the line, keep the item's lineage", async () => {
  const source = await lineages("method", "makeMethodId", sourceMethodId);
  await getMethod(context(), {
    type: "itemToQuoteLine",
    sourceId: f.assemblyId,
    targetId: `${quoteId()}:${quoteId()}-a`,
    parts: ALL_PARTS
  });
  expect(await lineages("quote", "quoteLineId", `${quoteId()}-a`)).toEqual(
    source
  );

  const { jobId } = await createJob(f, "quote");
  await getMethod(context(), {
    type: "quoteLineToJob",
    sourceId: `${quoteId()}:${quoteId()}-a`,
    targetId: jobId,
    parts: ALL_PARTS
  });
  expect(await lineages("job", "jobId", jobId)).toEqual(source);
});

test("a copy names the released version it came from, and a copy of the copy keeps it", async () => {
  const sourceSnapshotOf = (
    table: "jobMakeMethod" | "quoteMakeMethod",
    column: "jobId" | "quoteLineId",
    id: string
  ) =>
    f.db
      .selectFrom(table)
      .select("sourceSnapshotId")
      .where(column, "=", id)
      .where("parentMaterialId", "is", null)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();

  // Before the version has a snapshot, a job made from it has no upgrade base.
  const { jobId: unbased } = await createJob(f, "unbased");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: unbased,
    parts: ALL_PARTS
  });
  expect(await sourceSnapshotOf("jobMakeMethod", "jobId", unbased)).toEqual({
    sourceSnapshotId: null
  });

  await snapshotMakeMethod(f.db, {
    makeMethodId: sourceMethodId,
    companyId: f.companyId,
    userId: USER
  });
  const { id: snapshotId } = await f.db
    .selectFrom("methodVersionSnapshot")
    .select("id")
    .where("makeMethodId", "=", sourceMethodId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

  await getMethod(context(), {
    type: "itemToQuoteLine",
    sourceId: f.assemblyId,
    targetId: `${quoteId()}:${quoteId()}-a`,
    parts: ALL_PARTS
  });
  const { jobId } = await createJob(f, "based");
  await getMethod(context(), {
    type: "quoteLineToJob",
    sourceId: `${quoteId()}:${quoteId()}-a`,
    targetId: jobId,
    parts: ALL_PARTS
  });

  expect(
    await sourceSnapshotOf("quoteMakeMethod", "quoteLineId", `${quoteId()}-a`)
  ).toEqual({ sourceSnapshotId: snapshotId });
  expect(await sourceSnapshotOf("jobMakeMethod", "jobId", jobId)).toEqual({
    sourceSnapshotId: snapshotId
  });
});
