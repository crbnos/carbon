// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A job made after one of its components was superseded takes the successor in
// its place, from the day the successor may be used.

import type { Database } from "@carbon/database";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { addPart, jobMethodsOf, setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { createJob } from "~/modules/production/production.server";

const EFFECTIVE = "2027-03-01";

/** `itemId` is superseded by `to`, `factor` of them for each one, from
 *  `EFFECTIVE` on. */
function supersede(
  company: Company,
  itemId: string,
  {
    to,
    mode = "Prefer New",
    factor = 1
  }: {
    to: string;
    mode?: Database["public"]["Enums"]["supersessionMode"];
    factor?: number;
  }
) {
  return seedBatch(company, (trx) =>
    trx
      .insertInto("itemSupersession")
      .values({
        itemId,
        successorItemId: to,
        supersessionMode: mode,
        successorEffectivityDate: EFFECTIVE,
        conversionFactor: factor,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
}

/** Puts `quantity` of the item in stock where the job is made. */
function stock(
  company: Company,
  itemId: string,
  quantity: number,
  locationId = company.locationId
) {
  return seedBatch(company, (trx) =>
    trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        itemId,
        quantity,
        locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
}

/** A table that takes three of `itemId`. */
async function tableOf(
  company: Company,
  itemId: string,
  methodType: "Pull from Inventory" | "Make to Order" = "Pull from Inventory"
) {
  const tableId = await addPart(company, "table", { make: true });
  await setMethod(company, tableId, {
    operation: "Assemble",
    uses: [{ itemId, quantity: 3, methodType }]
  });
  return tableId;
}

/** A job for ten of the item, as a new job's form asks for it. */
const tenOf = (company: Company, itemId: string, startDate = EFFECTIVE) => ({
  itemId,
  jobId: "J-1",
  quantity: 10,
  scrapQuantity: 0,
  unitOfMeasureCode: "EA",
  locationId: company.locationId,
  deadlineType: "Hard Deadline" as const,
  startDate,
  dueDate: "2027-06-01"
});

/** Every line of the job, whichever of its methods uses it. */
async function linesOf(company: Company, jobId: string) {
  return company.db
    .selectFrom("jobMaterial")
    .select([
      "itemId",
      "methodType",
      "description",
      "quantity",
      "estimatedQuantity",
      "scrapQuantity",
      "substitutedFromItemId",
      "substitutionFactor"
    ])
    .where("jobId", "=", jobId)
    .execute();
}

/** Three legs for each of ten tables, as the table's method says. */
const legsLine = (legId: string) => ({
  itemId: legId,
  methodType: "Pull from Inventory",
  description: "leg",
  quantity: 3,
  estimatedQuantity: 30,
  scrapQuantity: 0,
  substitutedFromItemId: null,
  substitutionFactor: null
});

/** Two halves for each leg, and the halves' own scrap: 10 % of 60. */
const halvesLine = (halfId: string, legId: string) => ({
  itemId: halfId,
  methodType: "Pull from Inventory",
  description: "half leg",
  quantity: 6,
  estimatedQuantity: 66,
  scrapQuantity: 6,
  substitutedFromItemId: legId,
  substitutionFactor: 2
});

test.for(["Prefer New", "Stock Only", "Consume First"] as const)(
  "with nothing in stock, a %s component is replaced by its successor, as many as the factor says",
  async (mode, { as, company }) => {
    const legId = await addPart(company, "leg");
    const halfId = await addPart(company, "half leg", { scrap: 0.1 });
    await supersede(company, legId, { to: halfId, mode, factor: 2 });
    const tableId = await tableOf(company, legId);

    const settled = await createJob(as.system(), tenOf(company, tableId));
    const data = settled.isOk() ? settled.value : null;

    expect(await linesOf(company, data!.jobId)).toEqual([
      halvesLine(halfId, legId)
    ]);
  }
);

test("a No Stock component stays on the job", async ({ as, company }) => {
  const legId = await addPart(company, "leg");
  const halfId = await addPart(company, "half leg");
  await supersede(company, legId, { to: halfId, mode: "No Stock", factor: 2 });
  const tableId = await tableOf(company, legId);

  const settled = await createJob(as.system(), tenOf(company, tableId));
  const data = settled.isOk() ? settled.value : null;

  expect(await linesOf(company, data!.jobId)).toEqual([legsLine(legId)]);
});

test("a job that starts before the successor may be used keeps the old component", async ({
  as,
  company
}) => {
  const legId = await addPart(company, "leg");
  const halfId = await addPart(company, "half leg");
  await supersede(company, legId, { to: halfId, factor: 2 });
  const tableId = await tableOf(company, legId);

  const settled = await createJob(
    as.system(),
    tenOf(company, tableId, "2027-02-28")
  );
  const data = settled.isOk() ? settled.value : null;

  expect(await linesOf(company, data!.jobId)).toEqual([legsLine(legId)]);
});

test("a chain of successors ends at the last one, with the factors multiplied", async ({
  as,
  company
}) => {
  const legId = await addPart(company, "leg");
  const halfId = await addPart(company, "half leg");
  const slatId = await addPart(company, "slat");
  await supersede(company, legId, { to: halfId, factor: 2 });
  await supersede(company, halfId, { to: slatId, factor: 5 });
  const tableId = await tableOf(company, legId);

  const settled = await createJob(as.system(), tenOf(company, tableId));
  const data = settled.isOk() ? settled.value : null;

  expect(await linesOf(company, data!.jobId)).toEqual([
    {
      itemId: slatId,
      methodType: "Pull from Inventory",
      description: "slat",
      quantity: 30,
      estimatedQuantity: 300,
      scrapQuantity: 0,
      substitutedFromItemId: legId,
      substitutionFactor: 10
    }
  ]);
});

test("a component to be consumed first stays while one whole assembly's worth is in stock", async ({
  as,
  company
}) => {
  const legId = await addPart(company, "leg");
  const halfId = await addPart(company, "half leg", { scrap: 0.1 });
  await supersede(company, legId, {
    to: halfId,
    mode: "Consume First",
    factor: 2
  });
  const tableId = await tableOf(company, legId);

  await stock(company, legId, 2);
  const short = await createJob(as.system(), tenOf(company, tableId));
  expect(await linesOf(company, short.unwrap()!.jobId)).toEqual([
    halvesLine(halfId, legId)
  ]);

  await stock(company, legId, 1);
  const enough = await createJob(as.system(), {
    ...tenOf(company, tableId),
    jobId: "J-2"
  });
  expect(await linesOf(company, enough.unwrap()!.jobId)).toEqual([
    legsLine(legId)
  ]);
});

test("stock at another location does not keep a component to be consumed first", async ({
  as,
  company
}) => {
  const legId = await addPart(company, "leg");
  const halfId = await addPart(company, "half leg", { scrap: 0.1 });
  await supersede(company, legId, {
    to: halfId,
    mode: "Consume First",
    factor: 2
  });
  const tableId = await tableOf(company, legId);
  await stock(company, legId, 100, company.otherLocationId);

  const settled = await createJob(as.system(), tenOf(company, tableId));
  const data = settled.isOk() ? settled.value : null;

  expect(await linesOf(company, data!.jobId)).toEqual([
    halvesLine(halfId, legId)
  ]);
});

/** Two made frames and the method of each: four of one part or the other. */
async function frames(company: Company) {
  const oldRodId = await addPart(company, "old rod");
  const rodId = await addPart(company, "rod");
  const oldFrameId = await addPart(company, "old frame", { make: true });
  const frameId = await addPart(company, "frame", { make: true });
  await setMethod(company, oldFrameId, {
    operation: "Bolt",
    uses: [{ itemId: oldRodId, quantity: 4 }]
  });
  await setMethod(company, frameId, {
    operation: "Weld",
    uses: [{ itemId: rodId, quantity: 4 }]
  });
  return { rodId, oldFrameId, frameId };
}

test("a made component is replaced by its made successor, which is made by its own method", async ({
  as,
  company
}) => {
  const { rodId, oldFrameId, frameId } = await frames(company);
  await supersede(company, oldFrameId, { to: frameId, factor: 2 });
  const tableId = await tableOf(company, oldFrameId, "Make to Order");

  const settled = await createJob(as.system(), tenOf(company, tableId));
  const data = settled.isOk() ? settled.value : null;

  const [table, frame, ...others] = await jobMethodsOf(company, data!.jobId);
  expect(others).toEqual([]);
  expect(table!.materials).toEqual([
    {
      itemId: frameId,
      methodType: "Make to Order",
      quantity: 6,
      estimatedQuantity: 60,
      scrapQuantity: 0,
      usedAt: "Assemble"
    }
  ]);
  expect(frame).toEqual({
    itemId: frameId,
    version: 1,
    madeFor: frameId,
    operations: [
      {
        description: "Weld",
        laborTime: 0.5,
        targetQuantity: 60,
        operationQuantity: 60
      }
    ],
    materials: [
      {
        itemId: rodId,
        methodType: "Pull from Inventory",
        quantity: 4,
        estimatedQuantity: 240,
        scrapQuantity: 0,
        usedAt: "Weld"
      }
    ]
  });
  expect(await linesOf(company, data!.jobId)).toContainEqual({
    itemId: frameId,
    methodType: "Make to Order",
    description: "frame",
    quantity: 6,
    estimatedQuantity: 60,
    scrapQuantity: 0,
    substitutedFromItemId: oldFrameId,
    substitutionFactor: 2
  });
});

test("a made component whose successor is bought is pulled from stock, and nothing is made for it", async ({
  as,
  company
}) => {
  const { oldFrameId } = await frames(company);
  const boughtFrameId = await addPart(company, "bought frame");
  await supersede(company, oldFrameId, { to: boughtFrameId, factor: 2 });
  const tableId = await tableOf(company, oldFrameId, "Make to Order");

  const settled = await createJob(as.system(), tenOf(company, tableId));
  const data = settled.isOk() ? settled.value : null;

  expect(await linesOf(company, data!.jobId)).toEqual([
    {
      itemId: boughtFrameId,
      methodType: "Pull from Inventory",
      description: "bought frame",
      quantity: 6,
      estimatedQuantity: 60,
      scrapQuantity: 0,
      substitutedFromItemId: oldFrameId,
      substitutionFactor: 2
    }
  ]);
  expect(
    (await jobMethodsOf(company, data!.jobId)).map((method) => method.itemId)
  ).toEqual([tableId]);
});

test("a made component to be consumed first is pulled while it is in stock, and not made again", async ({
  as,
  company
}) => {
  const { oldFrameId, frameId } = await frames(company);
  await supersede(company, oldFrameId, { to: frameId, mode: "Consume First" });
  const tableId = await tableOf(company, oldFrameId, "Make to Order");
  await stock(company, oldFrameId, 30);

  const settled = await createJob(as.system(), tenOf(company, tableId));
  const data = settled.isOk() ? settled.value : null;

  expect(await linesOf(company, data!.jobId)).toEqual([
    { ...legsLine(oldFrameId), description: "old frame" }
  ]);
  expect(
    (await jobMethodsOf(company, data!.jobId)).map((method) => method.itemId)
  ).toEqual([tableId]);
});
