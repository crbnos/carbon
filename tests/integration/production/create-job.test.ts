// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Creating a job copies the item's method onto it, all the way down the made
// sub-assemblies, sized for the job's quantity.

import { errorIn, expectRefusal, valueIn } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { addPart, jobMethodsOf, setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { createJob } from "~/modules/production/production.server";

/** A table takes two brackets and three frames; a frame, four rods. */
async function table(company: Company) {
  const rodId = await addPart(company, "rod", { scrap: 0.1 });
  const frameId = await addPart(company, "frame", { make: true, scrap: 0.05 });
  const tableId = await addPart(company, "table", { make: true, scrap: 0.1 });
  await setMethod(company, frameId, {
    operation: "Weld",
    uses: [{ itemId: rodId, quantity: 4 }]
  });
  const activeMethodId = await setMethod(company, tableId, {
    operation: "Assemble",
    uses: [
      { itemId: company.partId, quantity: 2 },
      { itemId: frameId, quantity: 3, methodType: "Make to Order" }
    ]
  });
  return { rodId, frameId, tableId, activeMethodId };
}

const jobFor = (company: Company, itemId: string) => ({
  jobId: "J-1",
  itemId,
  quantity: 10,
  scrapQuantity: 0,
  unitOfMeasureCode: "EA",
  locationId: company.locationId,
  deadlineType: "Hard Deadline" as const,
  dueDate: "2027-03-20"
});

test("a job takes the item's active method, and each made part's under it, sized for its quantity", async ({
  as,
  company
}) => {
  const { rodId, frameId, tableId } = await table(company);
  await setMethod(company, tableId, {
    version: 2,
    status: "Draft",
    operation: "Assemble faster",
    uses: [{ itemId: company.partId, quantity: 9 }]
  });

  const settled = await createJob(as.system(), jobFor(company, tableId));
  const data = valueIn(settled);
  const error = errorIn(settled);

  expect(error).toBeNull();
  expect(await jobMethodsOf(company, data!.jobId)).toEqual([
    {
      itemId: tableId,
      version: 1,
      madeFor: null,
      // Ten good tables; one in ten is scrapped, so eleven are started and
      // every line is sized for eleven.
      operations: [
        {
          description: "Assemble",
          laborTime: 0.5,
          targetQuantity: 10,
          operationQuantity: 11
        }
      ],
      materials: [
        {
          itemId: company.partId,
          methodType: "Pull from Inventory",
          quantity: 2,
          estimatedQuantity: 22,
          scrapQuantity: 0,
          usedAt: "Assemble"
        },
        // 5 % of 33 is 1.65: two whole frames more, on top of the good ones.
        {
          itemId: frameId,
          methodType: "Make to Order",
          quantity: 3,
          estimatedQuantity: 33,
          scrapQuantity: 2,
          usedAt: "Assemble"
        }
      ]
    },
    {
      itemId: frameId,
      version: 1,
      madeFor: frameId,
      operations: [
        {
          description: "Weld",
          laborTime: 0.5,
          targetQuantity: 33,
          operationQuantity: 35
        }
      ],
      // 35 frames × 4 rods = 140, and 10 % scrap, which is bought too.
      materials: [
        {
          itemId: rodId,
          methodType: "Pull from Inventory",
          quantity: 4,
          estimatedQuantity: 154,
          scrapQuantity: 14,
          usedAt: "Weld"
        }
      ]
    }
  ]);
});

test("a job starts its item's lead time before it is due, with the scrap its item expects", async ({
  as,
  company,
  db
}) => {
  const { tableId } = await table(company);
  await seed(company, (trx) =>
    trx
      .updateTable("itemReplenishment")
      .set({ leadTime: 5 })
      .where("itemId", "=", tableId)
      .execute()
  );

  const settled = await createJob(as.system(), jobFor(company, tableId));
  const data = valueIn(settled);
  const error = errorIn(settled);

  expect(error).toBeNull();
  expect(
    await db
      .selectFrom("job")
      .select([
        "jobId",
        "status",
        "quantity",
        "scrapQuantity",
        "startDate",
        "dueDate",
        "deadlineType",
        "locationId"
      ])
      .where("id", "=", data!.jobId)
      .executeTakeFirstOrThrow()
  ).toEqual({
    jobId: "J-1",
    status: "Draft",
    quantity: 10,
    scrapQuantity: 1,
    startDate: "2027-03-15",
    dueDate: "2027-03-20",
    deadlineType: "Hard Deadline",
    locationId: company.locationId
  });
});

test("a job takes the steps, parameters and tools of the operations it copies", async ({
  as,
  company,
  db
}) => {
  const { tableId, activeMethodId } = await table(company);
  const toolId = await addPart(company, "wrench");
  const { id: operationId } = await db
    .selectFrom("methodOperation")
    .select("id")
    .where("makeMethodId", "=", activeMethodId)
    .executeTakeFirstOrThrow();
  await seed(company, async (trx) => {
    const child = {
      operationId,
      companyId: company.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("methodOperationTool")
      .values({ ...child, toolId, quantity: 3 })
      .execute();
    await trx
      .insertInto("methodOperationParameter")
      .values({ ...child, key: "Torque", value: "12 Nm" })
      .execute();
    await trx
      .insertInto("methodOperationStep")
      .values({
        ...child,
        name: "Measure the gap",
        type: "Measurement",
        minValue: 1,
        maxValue: 2,
        unitOfMeasureCode: "EA"
      })
      .execute();
  });

  const settled = await createJob(as.system(), jobFor(company, tableId));
  const data = valueIn(settled);
  const error = errorIn(settled);

  expect(error).toBeNull();
  const assemble = await db
    .selectFrom("jobOperation")
    .select("id")
    .where("jobId", "=", data!.jobId)
    .where("description", "=", "Assemble")
    .executeTakeFirstOrThrow();
  expect(
    await db
      .selectFrom("jobOperationTool")
      .select(["toolId", "quantity"])
      .where("operationId", "=", assemble.id)
      .execute()
  ).toEqual([{ toolId, quantity: 3 }]);
  expect(
    await db
      .selectFrom("jobOperationParameter")
      .select(["key", "value"])
      .where("operationId", "=", assemble.id)
      .execute()
  ).toEqual([{ key: "Torque", value: "12 Nm" }]);
  expect(
    await db
      .selectFrom("jobOperationStep")
      .select(["name", "type", "minValue", "maxValue", "unitOfMeasureCode"])
      .where("operationId", "=", assemble.id)
      .execute()
  ).toEqual([
    {
      name: "Measure the gap",
      type: "Measurement",
      minValue: 1,
      maxValue: 2,
      unitOfMeasureCode: "EA"
    }
  ]);
});

test("a job is not created for another company's item", async ({
  as,
  company,
  otherCompany,
  db
}) => {
  const result = await createJob(
    as.system(),
    jobFor(company, otherCompany.assemblyId)
  );

  expect(expectRefusal(result)).toMatchObject({
    category: "notFound",
    message:
      "The item could not be found. It may have been deleted, or it belongs to another company."
  });
  expect(
    await db
      .selectFrom("job")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([]);
});
