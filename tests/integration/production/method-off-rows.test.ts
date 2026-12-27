// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An operation or step that is off stays on the item's method and is left off
// every job and quote made from it, with the parts, tools and rework triggers
// that hang only on it. A copy of the method to another method keeps it, off.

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
import { addPart } from "@tests/helpers/method";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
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
let sourceMethodId: string;
let targetMethodId: string;
const ids = {
  /** On a step that is on and a step that is off. */
  onAndOffStep: "",
  /** Linked only to the step that is off. */
  offStepOnly: "",
  /** Listed on the operation that is off. */
  offOperation: "",
  pressTool: "",
  jigTool: "",
  paintTool: ""
};
const quoteId = () => `${f.prefix}-quote`;

/**
 * The assembly's Active method: "Cut" is on, with step "Measure" (on) and
 * "Old check" (off); "Paint" is off. Parts: one linked to both Cut steps, one
 * linked only to "Old check", one listed on Paint. Tools: the press on Cut
 * with no step, the jig on Cut linked only to "Old check", the gun on Paint.
 * Rework: a trigger on each Cut step, both sending the unit back to Paint.
 */
test.beforeEach(async ({ db }) => {
  f = await createCompany(db);
  ids.onAndOffStep = await addPart(f, "bolt");
  ids.offStepOnly = await addPart(f, "gauge");
  ids.offOperation = await addPart(f, "primer");
  ids.pressTool = `${f.prefix}-press`;
  ids.jigTool = `${f.prefix}-jig`;
  ids.paintTool = `${f.prefix}-gun`;
  const processId = `${f.prefix}-process`;
  const targetItemId = `${f.prefix}-target`;
  const child = { companyId: f.companyId, createdBy: USER };
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values([
        ...[ids.pressTool, ids.jigTool, ids.paintTool].map((id) => ({
          ...child,
          id,
          readableId: id,
          name: id,
          type: "Tool" as const,
          itemTrackingType: "Inventory" as const,
          replenishmentSystem: "Buy" as const
        })),
        {
          ...child,
          id: targetItemId,
          readableId: targetItemId,
          name: "Target",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make"
        }
      ])
      .execute();
    await trx
      .insertInto("process")
      .values({
        ...child,
        id: processId,
        name: "Work",
        defaultStandardFactor: "Hours/Piece"
      })
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "quote",
        name: "quote",
        prefix: "Q-",
        companyId: f.companyId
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
    targetMethodId = (
      await trx
        .updateTable("makeMethod")
        .set({ status: "Active" })
        .where("itemId", "=", targetItemId)
        .where("companyId", "=", f.companyId)
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

    const [cut, paint] = await trx
      .insertInto("methodOperation")
      .values([
        {
          ...child,
          makeMethodId: sourceMethodId,
          processId,
          description: "Cut",
          order: 1
        },
        {
          ...child,
          makeMethodId: sourceMethodId,
          processId,
          description: "Paint",
          order: 2,
          active: false
        }
      ])
      .returning("id")
      .execute();
    const [measure, oldCheck] = await trx
      .insertInto("methodOperationStep")
      .values([
        {
          ...child,
          operationId: cut!.id,
          name: "Measure",
          type: "List",
          listValues: ["Pass", "Fail"]
        },
        {
          ...child,
          operationId: cut!.id,
          name: "Old check",
          type: "List",
          listValues: ["Pass", "Fail"],
          active: false
        }
      ])
      .returning("id")
      .execute();
    await trx
      .insertInto("methodOperationStep")
      .values({ ...child, operationId: paint!.id, name: "Prime", type: "Task" })
      .execute();
    const line = (itemId: string, operationId: string) => ({
      ...child,
      makeMethodId: sourceMethodId,
      methodOperationId: operationId,
      itemId,
      itemType: "Part" as const,
      methodType: "Pull from Inventory" as const,
      quantity: 1,
      unitOfMeasureCode: "EA"
    });
    const [bolt, gauge] = await trx
      .insertInto("methodMaterial")
      .values([
        line(ids.onAndOffStep, cut!.id),
        line(ids.offStepOnly, cut!.id),
        line(ids.offOperation, paint!.id)
      ])
      .returning("id")
      .execute();
    await trx
      .insertInto("methodMaterialStep")
      .values([
        { methodMaterialId: bolt!.id, methodOperationStepId: measure!.id },
        { methodMaterialId: bolt!.id, methodOperationStepId: oldCheck!.id },
        { methodMaterialId: gauge!.id, methodOperationStepId: oldCheck!.id }
      ])
      .execute();
    const [, jig] = await trx
      .insertInto("methodOperationTool")
      .values([
        { ...child, operationId: cut!.id, toolId: ids.pressTool, quantity: 1 },
        { ...child, operationId: cut!.id, toolId: ids.jigTool, quantity: 1 },
        { ...child, operationId: paint!.id, toolId: ids.paintTool, quantity: 1 }
      ])
      .returning("id")
      .execute();
    await trx
      .insertInto("methodOperationToolStep")
      .values({
        methodOperationToolId: jig!.id,
        methodOperationStepId: oldCheck!.id
      })
      .execute();

    const correctionId = `${f.prefix}-corr`;
    await trx
      .insertInto("methodCorrection")
      .values({
        ...child,
        id: correctionId,
        makeMethodId: sourceMethodId,
        name: "Repaint",
        returnTo: "Earlier Operation",
        targetMethodOperationId: paint!.id
      })
      .execute();
    await trx
      .insertInto("methodCorrectionTrigger")
      .values(
        [measure!.id, oldCheck!.id].map((stepId) => ({
          ...child,
          methodCorrectionId: correctionId,
          methodOperationStepId: stepId,
          listValue: "Fail"
        }))
      )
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

async function itemToJob() {
  const { jobId } = await createJob(f, "off");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  return jobId;
}

/** A job's or quote line's operations, steps, parts and tools, by name. */
async function copied(kind: "job" | "quote", scope: string, value: string) {
  const operation = `${kind}Operation` as const;
  const operations = await f.db
    .selectFrom(operation)
    .select(["id", "description"])
    .where(scope as "id", "=", value)
    .where("companyId", "=", f.companyId)
    .orderBy("order")
    .execute();
  const operationIds = operations.map((op) => op.id);
  const steps = operationIds.length
    ? await f.db
        .selectFrom(`${kind}OperationStep`)
        .select("name")
        .where("operationId", "in", operationIds)
        .orderBy("name")
        .execute()
    : [];
  const tools = operationIds.length
    ? await f.db
        .selectFrom(`${kind}OperationTool`)
        .select("toolId")
        .where("operationId", "in", operationIds)
        .orderBy("toolId")
        .execute()
    : [];
  const parts = await f.db
    .selectFrom(`${kind}Material`)
    .select("itemId")
    .where(scope as "id", "=", value)
    .where("companyId", "=", f.companyId)
    .orderBy("itemId")
    .execute();
  return {
    operations: operations.map((op) => op.description),
    steps: steps.map((step) => step.name),
    tools: tools.map((tool) => tool.toolId),
    parts: parts.map((part) => part.itemId)
  };
}

/** A method's operations and steps with their flags, and its parts. */
async function methodRows(makeMethodId: string) {
  const operations = await f.db
    .selectFrom("methodOperation")
    .select(["id", "description", "active"])
    .where("makeMethodId", "=", makeMethodId)
    .where("methodCorrectionId", "is", null)
    .orderBy("order")
    .execute();
  const steps = await f.db
    .selectFrom("methodOperationStep")
    .innerJoin(
      "methodOperation",
      "methodOperation.id",
      "methodOperationStep.operationId"
    )
    .select([
      "methodOperation.description as operation",
      "methodOperationStep.name",
      "methodOperationStep.active"
    ])
    .where("methodOperation.makeMethodId", "=", makeMethodId)
    .orderBy("methodOperationStep.name")
    .execute();
  const parts = await f.db
    .selectFrom("methodMaterial")
    .leftJoin(
      "methodOperation",
      "methodOperation.id",
      "methodMaterial.methodOperationId"
    )
    .select(["methodMaterial.itemId", "methodOperation.description"])
    .where("methodMaterial.makeMethodId", "=", makeMethodId)
    .orderBy("methodMaterial.itemId")
    .execute();
  return {
    operations: operations.map(({ description, active }) => ({
      description,
      active
    })),
    steps,
    parts
  };
}

const keptOffRows = () => ({
  operations: [
    { description: "Cut", active: true },
    { description: "Paint", active: false }
  ],
  steps: [
    { operation: "Cut", name: "Measure", active: true },
    { operation: "Cut", name: "Old check", active: false },
    { operation: "Paint", name: "Prime", active: true }
  ],
  parts: [
    { itemId: ids.onAndOffStep, description: "Cut" },
    { itemId: ids.offStepOnly, description: "Cut" },
    { itemId: ids.offOperation, description: "Paint" }
  ].sort((a, b) => a.itemId.localeCompare(b.itemId))
});

test("a job made from a method with an operation that is off has neither the operation nor its parts and tools", async () => {
  const jobId = await itemToJob();
  const job = await copied("job", "jobId", jobId);
  expect(job.operations).toEqual(["Cut"]);
  expect(job.parts).not.toContain(ids.offOperation);
  expect(job.tools).not.toContain(ids.paintTool);
  expect(job.steps).not.toContain("Prime");
});

test("a step that is off is left off a job, and so are a part and a tool linked only to it, while a part linked to a step that is on stays", async () => {
  const jobId = await itemToJob();
  expect(await copied("job", "jobId", jobId)).toEqual({
    operations: ["Cut"],
    steps: ["Measure"],
    tools: [ids.pressTool],
    parts: [ids.onAndOffStep]
  });
  const links = await f.db
    .selectFrom("jobMaterialStep")
    .innerJoin(
      "jobOperationStep",
      "jobOperationStep.id",
      "jobMaterialStep.jobOperationStepId"
    )
    .innerJoin("jobMaterial", "jobMaterial.id", "jobMaterialStep.jobMaterialId")
    .select(["jobMaterial.itemId", "jobOperationStep.name"])
    .where("jobMaterial.jobId", "=", jobId)
    .execute();
  expect(links).toEqual([{ itemId: ids.onAndOffStep, name: "Measure" }]);
});

test("a quote line leaves the rows that are off out", async () => {
  await getMethod(context(), {
    type: "itemToQuoteLine",
    sourceId: f.assemblyId,
    targetId: `${quoteId()}:${quoteId()}-a`,
    parts: ALL_PARTS
  });
  expect(await copied("quote", "quoteLineId", `${quoteId()}-a`)).toEqual({
    operations: ["Cut"],
    steps: ["Measure"],
    tools: [ids.pressTool],
    parts: [ids.onAndOffStep]
  });
});

test("a new version and a copy onto another item keep the rows that are off, still off", async ({
  db
}) => {
  const version = await createMakeMethodVersion(client, db, {
    copyFromId: sourceMethodId,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(version.error).toBeNull();
  expect(await methodRows(version.data!.id)).toEqual(keptOffRows());

  // A copy writes into no Active version: the other item's method is a Draft.
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Draft" })
    .where("id", "=", targetMethodId)
    .execute();
  await getMethod(context(), {
    type: "itemToItem",
    sourceId: f.assemblyId,
    targetId: `${f.prefix}-target`,
    parts: ALL_PARTS
  });
  expect(await methodRows(targetMethodId)).toEqual(keptOffRows());
});

test("a job saved back to its item keeps the item's rows that are off", async () => {
  const jobId = await itemToJob();
  const before = await f.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", sourceMethodId)
    .where("description", "=", "Cut")
    .executeTakeFirstOrThrow();
  // A save-back writes into no Active version: the item's method is a Draft.
  await f.db
    .updateTable("makeMethod")
    .set({ status: "Draft" })
    .where("id", "=", sourceMethodId)
    .execute();

  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: sourceMethodId,
    parts: ALL_PARTS
  });

  expect(await methodRows(sourceMethodId)).toEqual(keptOffRows());
  // The operation that is on was replaced by the job's.
  const cut = await f.db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", sourceMethodId)
    .where("description", "=", "Cut")
    .executeTakeFirstOrThrow();
  expect(cut.id).not.toBe(before.id);
  // The tool linked only to the step that is off went with that step.
  const tools = await f.db
    .selectFrom("methodOperationTool")
    .select("toolId")
    .where("operationId", "=", cut.id)
    .orderBy("toolId")
    .execute();
  expect(tools.map((tool) => tool.toolId).sort()).toEqual(
    [ids.jigTool, ids.pressTool].sort()
  );
});

test("a rework trigger on a step that is off is not on the job, and a rework path back to an operation that is off has no target", async () => {
  const jobId = await itemToJob();
  const correction = await f.db
    .selectFrom("jobCorrection")
    .select(["id", "returnTo", "targetJobOperationId"])
    .where("jobId", "=", jobId)
    .executeTakeFirstOrThrow();
  expect(correction).toMatchObject({
    returnTo: "Earlier Operation",
    targetJobOperationId: null
  });
  const triggers = await f.db
    .selectFrom("jobCorrectionTrigger")
    .innerJoin(
      "jobOperationStep",
      "jobOperationStep.id",
      "jobCorrectionTrigger.jobOperationStepId"
    )
    .select("jobOperationStep.name")
    .where("jobCorrectionTrigger.jobCorrectionId", "=", correction.id)
    .execute();
  expect(triggers).toEqual([{ name: "Measure" }]);
});
