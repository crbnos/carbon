// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A correction travels with its method: a job made from the method, a new
// version of it and a job saved back to it each carry the correction, its own
// operations, steps, parts, tools and parameters, and the result that
// triggers it, onto their own copy of the step.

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
import { createMakeMethodVersion } from "~/modules/items/items.service";
import {
  getMethod,
  type JobCorrectionDefinition
} from "~/modules/production/production.service";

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
let method = "";
const ids = { correction: "", tool: "" };

/**
 * The assembly's method: "Rough", then "Inspect" with step "Check the fit"
 * (Pass or Fail). Correction "Redo from Rough": its own operation "Grind" with
 * a step, a tool, a parameter and a part, triggered by Fail, going back to
 * "Rough".
 */
test.beforeAll(async ({ db }) => {
  f = await createCompany(db);
  ids.correction = `${f.prefix}-corr`;
  ids.tool = `${f.prefix}-file`;
  const child = { companyId: f.companyId, createdBy: USER };
  const processId = `${f.prefix}-process`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        ...child,
        id: ids.tool,
        readableId: ids.tool,
        name: "File",
        type: "Tool",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Buy"
      })
      .execute();
    await trx
      .insertInto("process")
      .values({
        ...child,
        id: processId,
        name: "Machine",
        defaultStandardFactor: "Hours/Piece"
      })
      .execute();
    method = (
      await trx
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", f.assemblyId)
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).id;
    const routing = await trx
      .insertInto("methodOperation")
      .values(
        ["Rough", "Inspect"].map((description, i) => ({
          ...child,
          makeMethodId: method,
          processId,
          description,
          order: i + 1
        }))
      )
      .returning(["id", "description"])
      .execute();
    const opOf = (description: string) =>
      routing.find((op) => op.description === description)!.id;
    const check = await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        operationId: opOf("Inspect"),
        name: "Check the fit",
        type: "List",
        listValues: ["Pass", "Fail"]
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const roughStep = await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        operationId: opOf("Rough"),
        name: "Face the part",
        type: "Task",
        sortOrder: 2
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodCorrection")
      .values({
        ...child,
        id: ids.correction,
        makeMethodId: method,
        name: "Redo from Rough",
        returnTo: "Earlier Operation",
        targetMethodOperationId: opOf("Rough"),
        targetMethodOperationStepId: roughStep.id
      })
      .execute();
    const grind = await trx
      .insertInto("methodOperation")
      .values({
        ...child,
        makeMethodId: method,
        methodCorrectionId: ids.correction,
        processId,
        description: "Grind",
        order: 1
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        operationId: grind.id,
        name: "Grind the burr",
        type: "Task"
      })
      .execute();
    await trx
      .insertInto("methodOperationTool")
      .values({
        ...child,
        operationId: grind.id,
        toolId: ids.tool,
        quantity: 1
      })
      .execute();
    await trx
      .insertInto("methodOperationParameter")
      .values({ ...child, operationId: grind.id, key: "Grit", value: "120" })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        ...child,
        makeMethodId: method,
        methodCorrectionId: ids.correction,
        methodOperationId: grind.id,
        itemId: f.partId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 1,
        unitOfMeasureCode: "EA"
      })
      .execute();
    await trx
      .insertInto("methodCorrectionTrigger")
      .values({
        ...child,
        methodOperationStepId: check.id,
        methodCorrectionId: ids.correction,
        listValue: "Fail"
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

/** A make method's corrections, each with its own rows and its triggers. */
async function correctionsOf(makeMethodId: string) {
  const corrections = await f.db
    .selectFrom("methodCorrection as c")
    .leftJoin(
      "methodOperation as target",
      "target.id",
      "c.targetMethodOperationId"
    )
    .leftJoin(
      "methodOperationStep as targetStep",
      "targetStep.id",
      "c.targetMethodOperationStepId"
    )
    .leftJoin(
      "methodOperation as stepOperation",
      "stepOperation.id",
      "targetStep.operationId"
    )
    .select([
      "c.id",
      "c.name",
      "c.returnTo",
      "target.description as target",
      "targetStep.name as targetStep",
      "stepOperation.makeMethodId as targetStepMethodId"
    ])
    .where("c.makeMethodId", "=", makeMethodId)
    .execute();
  return Promise.all(
    corrections.map(async ({ id, ...correction }) => {
      const operations = await f.db
        .selectFrom("methodOperation")
        .select(["id", "description", "lineageId"])
        .where("methodCorrectionId", "=", id)
        .execute();
      const operationIds = operations.map((op) => op.id);
      const [steps, tools, parameters, materials, triggers] = await Promise.all(
        [
          f.db
            .selectFrom("methodOperationStep")
            .select(["name", "lineageId"])
            .where("operationId", "in", operationIds)
            .execute(),
          f.db
            .selectFrom("methodOperationTool")
            .select(["toolId", "lineageId"])
            .where("operationId", "in", operationIds)
            .execute(),
          f.db
            .selectFrom("methodOperationParameter")
            .select(["key", "value", "lineageId"])
            .where("operationId", "in", operationIds)
            .execute(),
          f.db
            .selectFrom("methodMaterial")
            .select(["itemId", "lineageId", "methodOperationId"])
            .where("methodCorrectionId", "=", id)
            .execute(),
          f.db
            .selectFrom("methodCorrectionTrigger as t")
            .innerJoin(
              "methodOperationStep as s",
              "s.id",
              "t.methodOperationStepId"
            )
            .innerJoin("methodOperation as o", "o.id", "s.operationId")
            .select(["t.listValue", "s.name as step", "o.makeMethodId"])
            .where("t.methodCorrectionId", "=", id)
            .execute()
        ]
      );
      return {
        ...correction,
        operations: operations.map(({ description, lineageId }) => ({
          description,
          lineageId
        })),
        steps,
        tools,
        parameters,
        materials: materials.map((material) => ({
          itemId: material.itemId,
          lineageId: material.lineageId,
          atOwnOperation: operationIds.includes(material.methodOperationId!)
        })),
        triggers
      };
    })
  );
}

test("a job made from a method with a correction has the correction, its own rows, its trigger on the job's step and its target on the job's operation", async () => {
  const { jobId } = await createJob(f, "copy");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });

  const correction = await f.db
    .selectFrom("jobCorrection as c")
    .leftJoin("jobOperation as target", "target.id", "c.targetJobOperationId")
    .leftJoin(
      "jobOperationStep as targetStep",
      "targetStep.id",
      "c.targetJobOperationStepId"
    )
    .select([
      "c.id",
      "c.name",
      "c.returnTo",
      "c.definition",
      "target.jobId as targetJobId",
      "target.description as target",
      "targetStep.name as targetStep"
    ])
    .where("c.jobId", "=", jobId)
    .where("c.methodCorrectionId", "=", ids.correction)
    .executeTakeFirstOrThrow();
  expect(correction).toMatchObject({
    name: "Redo from Rough",
    returnTo: "Earlier Operation",
    targetJobId: jobId,
    target: "Rough",
    targetStep: "Face the part"
  });
  const definition = (
    typeof correction.definition === "string"
      ? JSON.parse(correction.definition)
      : correction.definition
  ) as JobCorrectionDefinition;
  expect(
    definition.operations.map((operation) => ({
      description: operation.operation.description,
      steps: operation.steps.map((step) => step.row.name),
      tools: operation.tools.map((tool) => tool.toolId),
      parameters: operation.parameters
    }))
  ).toEqual([
    {
      description: "Grind",
      steps: ["Grind the burr"],
      tools: [ids.tool],
      parameters: [{ key: "Grit", value: "120" }]
    }
  ]);
  expect(
    definition.materials.map((material) => ({
      itemId: material.itemId,
      atGrind: material.operationKey === definition.operations[0]!.key
    }))
  ).toEqual([{ itemId: f.partId, atGrind: true }]);

  const triggers = await f.db
    .selectFrom("jobCorrectionTrigger as t")
    .innerJoin("jobOperationStep as s", "s.id", "t.jobOperationStepId")
    .innerJoin("jobOperation as o", "o.id", "s.operationId")
    .select(["t.listValue", "s.name", "o.jobId"])
    .where("t.jobCorrectionId", "=", correction.id)
    .execute();
  expect(triggers).toEqual([
    { listValue: "Fail", name: "Check the fit", jobId }
  ]);
});

test("a new version has the method's corrections, their own rows with their lineage, and the trigger on its own step", async () => {
  const source = await correctionsOf(method);
  const version = await createMakeMethodVersion(client, f.db, {
    copyFromId: method,
    version: 2,
    companyId: f.companyId,
    createdBy: USER
  });
  expect(version.error).toBeNull();

  const copied = await correctionsOf(version.data!.id);
  expect(copied).toEqual(
    source.map((correction) => ({
      ...correction,
      targetStepMethodId: version.data!.id,
      triggers: correction.triggers.map((trigger) => ({
        ...trigger,
        makeMethodId: version.data!.id
      }))
    }))
  );
  expect(copied[0]).toMatchObject({
    target: "Rough",
    targetStep: "Face the part",
    operations: [{ description: "Grind" }],
    tools: [{ toolId: ids.tool }],
    parameters: [{ key: "Grit", value: "120" }],
    materials: [{ itemId: f.partId, atOwnOperation: true }],
    triggers: [{ listValue: "Fail", step: "Check the fit" }]
  });
});

test("a job saved back to its item keeps the item's corrections, their triggers and their targets", async () => {
  const { jobId } = await createJob(f, "save-back");
  await getMethod(context(), {
    type: "itemToJob",
    sourceId: f.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  const before = await correctionsOf(method);

  await getMethod(context(), {
    type: "jobToItem",
    sourceId: jobId,
    targetId: method,
    parts: ALL_PARTS
  });

  expect(await correctionsOf(method)).toEqual(before);
});
