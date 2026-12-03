// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A step's parts and tools are links from its BOM lines and its operation's
// tools: every copy of a method, job or quote keeps them on the copied lines
// and steps, or the copy shows the step with no parts and no tools.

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
let toolId: string;
let sourceMethodId: string;
// The item each copy back to an item writes into.
let targetMethodId: string;
const quoteId = () => `${f.prefix}-quote`;

test.beforeAll(async ({ db }) => {
  if (!client) return;
  f = await createCompany(db);
  toolId = `${f.prefix}-tool`;
  const targetItemId = `${f.prefix}-target`;
  const processId = `${f.prefix}-process`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values([
        {
          id: toolId,
          readableId: `${f.prefix}-TOOL`,
          name: "Press",
          type: "Tool",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: targetItemId,
          readableId: `${f.prefix}-TARGET`,
          name: "Target",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .updateTable("item")
      .set({ unitOfMeasureCode: "EA" })
      .where("id", "=", f.partId)
      .execute();
    // quoteToQuote numbers its copy.
    await trx
      .insertInto("sequence")
      .values({
        table: "quote",
        name: "quote",
        prefix: "Q-",
        companyId: f.companyId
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
    const method = await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("itemId", "=", f.assemblyId)
      .where("companyId", "=", f.companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
    sourceMethodId = method.id;
    targetMethodId = (
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("itemId", "=", targetItemId)
        .where("companyId", "=", f.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

    const child = { companyId: f.companyId, createdBy: USER };
    const operation = await trx
      .insertInto("methodOperation")
      .values({
        ...child,
        makeMethodId: method.id,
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
    const material = await trx
      .insertInto("methodMaterial")
      .values({
        ...child,
        makeMethodId: method.id,
        methodOperationId: operation.id,
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 2,
        unitOfMeasureCode: "EA"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const tool = await trx
      .insertInto("methodOperationTool")
      .values({ ...child, operationId: operation.id, toolId, quantity: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodMaterialStep")
      .values({
        methodMaterialId: material.id,
        methodOperationStepId: step.id,
        quantity: 1
      })
      .execute();
    await trx
      .insertInto("methodOperationToolStep")
      .values({
        methodOperationToolId: tool.id,
        methodOperationStepId: step.id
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
    for (const line of ["a", "b"]) {
      await trx
        .insertInto("quoteLine")
        .values({
          ...child,
          id: `${quoteId()}-${line}`,
          quoteId: quoteId(),
          itemId: f.assemblyId,
          description: "Assembly",
          methodType: "Make to Order",
          unitOfMeasureCode: "EA",
          quantity: [1]
        })
        .execute();
    }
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
 * The part ↔ step and tool ↔ step links whose line, tool and step all belong
 * to one method, job or quote line, with whether the line is consumed at the
 * step's operation.
 */
async function stepLinks(
  kind: "method" | "job" | "quote",
  scope: string,
  value: string
) {
  const table = (name: string) => sql.table(`${kind}${name}`);
  const column = (alias: string, name: string) =>
    sql.ref(`${alias}.${name.replace("*", kind)}`);
  const { rows: parts } = await sql<{
    step: string;
    itemId: string;
    quantity: number;
    atOperation: boolean;
  }>`
    SELECT step."name" AS "step", m."itemId", link."quantity"::float AS "quantity",
      ${column("m", "*OperationId")} = op."id" AS "atOperation"
    FROM ${table("MaterialStep")} link
    JOIN ${table("Material")} m ON m."id" = ${column("link", "*MaterialId")}
    JOIN ${table("OperationStep")} step ON step."id" = ${column("link", "*OperationStepId")}
    JOIN ${table("Operation")} op ON op."id" = step."operationId"
    WHERE ${sql.ref(`m.${scope}`)} = ${value} AND ${sql.ref(`op.${scope}`)} = ${value}
  `.execute(f.db);
  const { rows: tools } = await sql<{ step: string; toolId: string }>`
    SELECT step."name" AS "step", tool."toolId"
    FROM ${table("OperationToolStep")} link
    JOIN ${table("OperationTool")} tool ON tool."id" = ${column("link", "*OperationToolId")}
    JOIN ${table("OperationStep")} step ON step."id" = ${column("link", "*OperationStepId")}
    JOIN ${table("Operation")} op ON op."id" = step."operationId"
    WHERE op."id" = tool."operationId" AND ${sql.ref(`op.${scope}`)} = ${value}
  `.execute(f.db);
  return { parts, tools };
}

const kept = () => ({
  parts: [
    {
      step: "Fit the bracket",
      itemId: f.partId,
      quantity: 1,
      atOperation: true
    }
  ],
  tools: [{ step: "Fit the bracket", toolId }]
});

const methodLinks = (makeMethodId: string) =>
  stepLinks("method", "makeMethodId", makeMethodId);
const quoteLineLinks = (line: "a" | "b") =>
  stepLinks("quote", "quoteLineId", `${quoteId()}-${line}`);

async function quoteMakeMethodOf(line: "a" | "b") {
  return (
    await f.db
      .selectFrom("quoteMakeMethod")
      .select("id")
      .where("quoteLineId", "=", `${quoteId()}-${line}`)
      .where("parentMaterialId", "is", null)
      .executeTakeFirstOrThrow()
  ).id;
}

test("the source method links its part and tool to the step", async () => {
  expect(await methodLinks(sourceMethodId)).toEqual(kept());
});

test("a new version keeps them", async ({ db }) => {
  const result = await createMakeMethodVersion(client, db, {
    copyFromId: sourceMethodId,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(result.error).toBeNull();
  expect(await methodLinks(result.data!.id)).toEqual(kept());
  expect(await methodLinks(sourceMethodId)).toEqual(kept());
});

test("a method copied onto another item keeps them", async () => {
  await getMethod(context(), {
    type: "itemToItem",
    sourceId: f.assemblyId,
    targetId: `${f.prefix}-target`,
    parts: ALL_PARTS
  });
  expect(await methodLinks(targetMethodId)).toEqual(kept());
});

test("a job saved back to an item keeps them", async () => {
  const { jobId } = await createJob(f, "save");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  expect(await stepLinks("job", "jobId", jobId)).toEqual(kept());

  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: targetMethodId,
    parts: ALL_PARTS
  });
  expect(await methodLinks(targetMethodId)).toEqual(kept());

  const jobMakeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", jobId)
    .where("parentMaterialId", "is", null)
    .executeTakeFirstOrThrow();
  await getMethod(context(), {
    type: "jobMakeMethodToItem",
    sourceId: jobMakeMethod.id,
    targetId: targetMethodId,
    parts: ALL_PARTS
  });
  expect(await methodLinks(targetMethodId)).toEqual(kept());
});

test("a method copied to a quote line, and on from it, keeps them", async () => {
  await getMethod(context(), {
    type: "itemToQuoteLine",
    sourceId: f.assemblyId,
    targetId: `${quoteId()}:${quoteId()}-a`,
    parts: ALL_PARTS
  });
  expect(await quoteLineLinks("a")).toEqual(kept());

  await getMethod(context(), {
    type: "quoteLineToQuoteLine",
    sourceId: `${quoteId()}:${quoteId()}-a`,
    targetId: `${quoteId()}:${quoteId()}-b`,
    parts: ALL_PARTS
  });
  expect(await quoteLineLinks("b")).toEqual(kept());

  await getMethod(context(), {
    type: "itemToQuoteMakeMethod",
    sourceId: f.assemblyId,
    targetId: await quoteMakeMethodOf("b"),
    parts: ALL_PARTS
  });
  expect(await quoteLineLinks("b")).toEqual(kept());

  const { jobId } = await createJob(f, "quote");
  await getMethod(context(), {
    type: "quoteLineToJob",
    sourceId: `${quoteId()}:${quoteId()}-a`,
    targetId: jobId,
    parts: ALL_PARTS
  });
  expect(await stepLinks("job", "jobId", jobId)).toEqual(kept());

  await getMethod(context(), {
    type: "quoteLineToItem",
    sourceId: `${quoteId()}:${quoteId()}-a`,
    targetId: targetMethodId,
    parts: ALL_PARTS
  });
  expect(await methodLinks(targetMethodId)).toEqual(kept());

  await getMethod(context(), {
    type: "quoteMakeMethodToItem",
    sourceId: await quoteMakeMethodOf("b"),
    targetId: targetMethodId,
    parts: ALL_PARTS
  });
  expect(await methodLinks(targetMethodId)).toEqual(kept());
});

test("a copied quote keeps them on its lines", async () => {
  const result = await getMethod(context(), {
    type: "quoteToQuote",
    sourceId: quoteId(),
    targetId: "",
    parts: ALL_PARTS
  });
  const newQuoteId = (result as { newQuoteId?: string }).newQuoteId;
  expect(newQuoteId).toBeTruthy();
  const lines = await f.db
    .selectFrom("quoteLine")
    .select("id")
    .where("quoteId", "=", newQuoteId!)
    .execute();
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    expect(await stepLinks("quote", "quoteLineId", line.id)).toEqual(kept());
  }
});
