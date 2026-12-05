// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Get Method: one method's bill of materials and process are replaced by
// another's, as much of them as its flags say.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { copyMethod } from "~/modules/items/items.server";

const ALL_PARTS = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

const PIN_INSTRUCTION = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Press the pin" }] }
  ]
};

/**
 * The assembly's method takes two parts at its one operation, which has a
 * tool, a parameter, a step and a work instruction, and no services. The
 * housing's Draft takes nine services at an operation of its own.
 */
async function twoMethods(company: Company) {
  const { companyId, prefix, assemblyId, partId, serviceId } = company;
  const housingId = `${prefix}-housing`;
  const toolId = `${prefix}-tool`;
  const processId = `${prefix}-process`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("item")
      .values([
        {
          id: housingId,
          readableId: `${prefix}-HOUSING`,
          name: "Housing",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          companyId,
          createdBy: USER
        },
        {
          id: toolId,
          readableId: `${prefix}-TOOL`,
          name: "Press",
          type: "Tool",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const methodOf = async (itemId: string) =>
    (
      await company.db
        .selectFrom("makeMethod")
        .select("id")
        .where("itemId", "=", itemId)
        .executeTakeFirstOrThrow()
    ).id;
  const sourceId = await methodOf(assemblyId);
  const targetId = await methodOf(housingId);

  await seed(company, async (trx) => {
    const operation = async (
      makeMethodId: string,
      description: string,
      workInstruction = {}
    ) =>
      (
        await trx
          .insertInto("methodOperation")
          .values({
            makeMethodId,
            processId,
            description,
            laborTime: 0.5,
            workInstruction: JSON.stringify(workInstruction),
            companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    const material = (
      makeMethodId: string,
      methodOperationId: string,
      itemId: string,
      quantity: number
    ) => ({
      makeMethodId,
      methodOperationId,
      itemId,
      itemType: "Part",
      quantity,
      unitOfMeasureCode: "EA",
      companyId,
      createdBy: USER
    });
    const press = await operation(sourceId, "Press", PIN_INSTRUCTION);
    const old = await operation(targetId, "Old");
    await trx
      .insertInto("methodMaterial")
      .values([
        material(sourceId, press, partId, 2),
        material(sourceId, press, serviceId, 0),
        material(targetId, old, serviceId, 9)
      ])
      .execute();
    const child = { operationId: press, companyId, createdBy: USER };
    await trx
      .insertInto("methodOperationTool")
      .values({ ...child, toolId, quantity: 3 })
      .execute();
    await trx
      .insertInto("methodOperationParameter")
      .values({ ...child, key: "Force", value: "12 kN" })
      .execute();
    await trx
      .insertInto("methodOperationStep")
      .values({ ...child, name: "Check the pin", type: "Task" })
      .execute();
  });
  return { sourceId, targetId, housingId, toolId };
}

/** A method's lines, each with the operation of the same method that uses it,
 *  and its operations with what hangs on them. */
async function method(company: Company, makeMethodId: string) {
  const { db } = company;
  const operations = await db
    .selectFrom("methodOperation")
    .select(["id", "description", "laborTime", "workInstruction"])
    .where("makeMethodId", "=", makeMethodId)
    .execute();
  const materials = await db
    .selectFrom("methodMaterial")
    .select(["itemId", "quantity", "methodOperationId"])
    .where("makeMethodId", "=", makeMethodId)
    .orderBy("quantity", "desc")
    .execute();
  const usedAt = (operationId: string | null) =>
    operationId === null
      ? null
      : operations.find(({ id }) => id === operationId)?.description;
  return {
    materials: materials.map(({ methodOperationId, ...material }) => ({
      ...material,
      usedAt: usedAt(methodOperationId)
    })),
    operations: await Promise.all(
      operations.map(async ({ id, ...operation }) => ({
        ...operation,
        tools: await db
          .selectFrom("methodOperationTool")
          .select(["toolId", "quantity"])
          .where("operationId", "=", id)
          .execute(),
        parameters: await db
          .selectFrom("methodOperationParameter")
          .select(["key", "value"])
          .where("operationId", "=", id)
          .execute(),
        steps: await db
          .selectFrom("methodOperationStep")
          .select(["name", "type"])
          .where("operationId", "=", id)
          .execute()
      }))
    )
  };
}

type Methods = Awaited<ReturnType<typeof twoMethods>>;

const pressOperation = ({ toolId }: Methods) => ({
  description: "Press",
  laborTime: 0.5,
  workInstruction: PIN_INSTRUCTION,
  tools: [{ toolId, quantity: 3 }],
  parameters: [{ key: "Force", value: "12 kN" }],
  steps: [{ name: "Check the pin", type: "Task" }]
});

const sourceMethod = (company: Company, methods: Methods) => ({
  materials: [
    { itemId: company.partId, quantity: 2, usedAt: "Press" },
    { itemId: company.serviceId, quantity: 0, usedAt: "Press" }
  ],
  operations: [pressOperation(methods)]
});

const targetMethod = (company: Company) => ({
  materials: [{ itemId: company.serviceId, quantity: 9, usedAt: "Old" }],
  operations: [
    {
      description: "Old",
      laborTime: 0.5,
      workInstruction: {},
      tools: [],
      parameters: [],
      steps: []
    }
  ]
});

test("a method takes another's lines in place of its own, without those of quantity zero", async ({
  as,
  company
}) => {
  const methods = await twoMethods(company);
  const { sourceId, targetId } = methods;

  const result = await copyMethod(as.system(), {
    sourceId,
    targetId,
    ...ALL_PARTS
  });

  expect(expectOk(result)).toEqual({ targetId, notice: undefined });
  expect(await method(company, targetId)).toEqual({
    materials: [{ itemId: company.partId, quantity: 2, usedAt: "Press" }],
    operations: [pressOperation(methods)]
  });
  expect(await method(company, sourceId)).toEqual(
    sourceMethod(company, methods)
  );
});

test("an item's active method is copied onto another item's", async ({
  as,
  company
}) => {
  const methods = await twoMethods(company);

  const result = await copyMethod(as.system(), {
    sourceId: company.assemblyId,
    targetId: methods.housingId,
    ...ALL_PARTS
  });

  expectOk(result);
  expect(await method(company, methods.targetId)).toEqual({
    materials: [{ itemId: company.partId, quantity: 2, usedAt: "Press" }],
    operations: [pressOperation(methods)]
  });
  expect(await method(company, methods.sourceId)).toEqual(
    sourceMethod(company, methods)
  );
});

test.for([
  ["tools", { tools: [] }],
  ["parameters", { parameters: [] }],
  ["steps", { steps: [] }],
  ["workInstructions", { workInstruction: {} }]
] as const)(
  "the operations come without their %s when not asked for",
  async ([part, without], { as, company }) => {
    const methods = await twoMethods(company);
    const { sourceId, targetId } = methods;

    const result = await copyMethod(as.system(), {
      sourceId,
      targetId,
      ...ALL_PARTS,
      [part]: false
    });

    expectOk(result);
    expect((await method(company, targetId)).operations).toEqual([
      { ...pressOperation(methods), ...without }
    ]);
  }
);

test("the bill of materials alone leaves the operations, and none of them uses the new lines", async ({
  as,
  company
}) => {
  const { sourceId, targetId } = await twoMethods(company);

  const result = await copyMethod(as.system(), {
    sourceId,
    targetId,
    ...ALL_PARTS,
    billOfProcess: false
  });

  expectOk(result);
  expect(await method(company, targetId)).toEqual({
    materials: [{ itemId: company.partId, quantity: 2, usedAt: null }],
    operations: targetMethod(company).operations
  });
});

test("the bill of process alone leaves the lines, used by none of the new operations", async ({
  as,
  company
}) => {
  const methods = await twoMethods(company);
  const { sourceId, targetId } = methods;

  const result = await copyMethod(as.system(), {
    sourceId,
    targetId,
    ...ALL_PARTS,
    billOfMaterial: false
  });

  expectOk(result);
  expect(await method(company, targetId)).toEqual({
    materials: [{ itemId: company.serviceId, quantity: 9, usedAt: null }],
    operations: [pressOperation(methods)]
  });
});

async function releaseHousing(
  company: Company,
  { housingId }: Methods,
  releaseControl: "enforce" | "warn" | "off"
) {
  await seed(company, async (trx) => {
    await trx
      .updateTable("item")
      .set({ revisionStatus: "Production" })
      .where("id", "=", housingId)
      .execute();
    await trx
      .updateTable("companySettings")
      .set({ plmReleaseControl: releaseControl })
      .where("id", "=", company.companyId)
      .execute();
  });
}

test("a released revision keeps its method while release control is enforced", async ({
  as,
  company
}) => {
  const methods = await twoMethods(company);
  await releaseHousing(company, methods, "enforce");

  for (const targetId of [methods.targetId, methods.housingId]) {
    const result = await copyMethod(as.system(), {
      sourceId: methods.sourceId,
      targetId,
      ...ALL_PARTS
    });
    expect(expectRefusal(result).category).toBe("rule");
  }

  expect(await method(company, methods.targetId)).toEqual(
    targetMethod(company)
  );
});

test("a released revision takes the method with a warning while release control only warns", async ({
  as,
  company
}) => {
  const methods = await twoMethods(company);
  const { sourceId, targetId } = methods;
  await releaseHousing(company, methods, "warn");

  const result = await copyMethod(as.system(), {
    sourceId,
    targetId,
    ...ALL_PARTS
  });

  expect(result.unwrap()).toEqual({ targetId, notice: expect.any(String) });
  expect((await method(company, targetId)).operations).toEqual([
    pressOperation(methods)
  ]);
});

test("a draft keeps its method once its change notice is being implemented, whatever release control says", async ({
  as,
  company
}) => {
  const methods = await twoMethods(company);
  const { sourceId, targetId } = methods;
  await seed(company, async (trx) => {
    const notice = await trx
      .insertInto("changeOrder")
      .values({
        changeOrderId: `${company.prefix}-CN`,
        name: "Press the pin",
        status: "Implementation",
        openDate: "2026-10-22",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("makeMethod")
      .set({ changeOrderId: notice.id })
      .where("id", "=", targetId)
      .execute();
  });
  await releaseHousing(company, methods, "off");

  const result = await copyMethod(as.system(), {
    sourceId,
    targetId,
    ...ALL_PARTS
  });

  expect(expectRefusal(result).category).toBe("rule");
  expect(await method(company, targetId)).toEqual(targetMethod(company));
});

test("a method is not copied from another company", async ({
  as,
  company,
  otherCompany
}) => {
  const { targetId } = await twoMethods(company);
  const others = await twoMethods(otherCompany);

  const result = await copyMethod(as.system(), {
    sourceId: others.sourceId,
    targetId,
    ...ALL_PARTS
  });

  // The source is not among this company's make methods.
  expect(expectRefusal(result)).toMatchObject({
    message: "Failed to copy method",
    reason: { values: { text: "Failed to get make methods" } }
  });
  expect(await method(company, targetId)).toEqual(targetMethod(company));
});
