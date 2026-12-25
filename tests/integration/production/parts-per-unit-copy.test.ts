// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A method line can say how many parts one unit of its material makes (parts
// per unit, as for parts nested on a sheet): its quantity is 1 / parts per
// unit. Every copy keeps it, or the copy shows a bare fraction no one typed;
// a copy that rescales the quantity drops it, or the trigger would undo the
// rescale.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import {
  type Company,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { addPart } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { getMethod } from "~/modules/production/production.service";
import * as sales from "~/modules/sales/sales.server";

const ALL_PARTS = {
  billOfMaterial: true,
  billOfProcess: true,
  parameters: true,
  tools: true,
  steps: true,
  workInstructions: true
};

const EFFECTIVE = "2027-03-01";

/** Rounds away the last digits of a numeric fraction read back as a float. */
const exact = (value: number | string | null) =>
  value === null ? null : Number(Number(value).toFixed(10));

/**
 * The company's assembly made from a sheet of material, 26 parts to the
 * sheet, with 10 % scrap on the sheet; another made item to copy the method
 * onto; and a Draft quote with two lines of the assembly.
 */
async function sheetMethod(company: Company) {
  const { companyId, prefix } = company;
  const sheetId = `${prefix}-sheet`;
  const targetId = `${prefix}-target`;
  const quoteId = `${prefix}-quote`;
  const line = (key: "a" | "b") => `${quoteId}-${key}`;
  const methodIds = await seedBatch(company, async (trx) => {
    await trx
      .insertInto("item")
      .values([
        {
          id: sheetId,
          readableId: sheetId,
          name: "Sheet",
          type: "Material",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          defaultMethodType: "Pull from Inventory",
          unitOfMeasureCode: "EA",
          companyId,
          createdBy: USER
        },
        {
          id: targetId,
          readableId: targetId,
          name: "Target",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Make",
          unitOfMeasureCode: "EA",
          companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .updateTable("itemReplenishment")
      .set({ scrapPercentage: 0.1 })
      .where("itemId", "=", sheetId)
      .execute();
    await trx
      .updateTable("item")
      .set({ unitOfMeasureCode: "EA" })
      .where("id", "=", company.assemblyId)
      .execute();
    const source = await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("itemId", "=", company.assemblyId)
      .where("companyId", "=", companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
    const target = await trx
      .updateTable("makeMethod")
      .set({ status: "Active" })
      .where("itemId", "=", targetId)
      .where("companyId", "=", companyId)
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: source.id,
        itemId: sheetId,
        itemType: "Material",
        methodType: "Pull from Inventory",
        quantity: 1,
        partsPerUnit: 26,
        unitOfMeasureCode: "EA",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quote")
      .values({
        id: quoteId,
        quoteId: "Q-1",
        customerId: company.customerId,
        status: "Draft",
        currencyCode: "USD",
        exchangeRate: 1,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id: quoteId, companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id: quoteId, companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values(
        (["a", "b"] as const).map((key) => ({
          id: line(key),
          quoteId,
          itemId: company.assemblyId,
          description: "Assembly",
          methodType: "Make to Order" as const,
          unitOfMeasureCode: "EA",
          quantity: [1],
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    return { source: source.id, target: target.id };
  });
  return {
    sheetId,
    targetId,
    quoteId,
    line,
    targetMethodId: methodIds.target
  };
}

type Sheet = Awaited<ReturnType<typeof sheetMethod>>;

/** The sheet's line wherever a copy put it: item, parts per unit, quantity. */
async function linesOf(
  company: Company,
  table: "methodMaterial" | "quoteMaterial" | "jobMaterial",
  column: "makeMethodId" | "quoteLineId" | "jobId",
  value: string
) {
  const rows = await company.db
    .selectFrom(table as "jobMaterial")
    .select(["itemId", "partsPerUnit", "quantity"])
    .where(column as "jobId", "=", value)
    .where("companyId", "=", company.companyId)
    .execute();
  return rows.map((row) => ({ ...row, quantity: exact(row.quantity) }));
}

/** One line of the sheet, 26 parts to the sheet. */
const kept = (sheet: Sheet) => [
  { itemId: sheet.sheetId, partsPerUnit: 26, quantity: exact(1 / 26) }
];

/** Copies the assembly's method onto one of the quote's lines. */
const toQuoteLine = (
  ctx: ServiceContext,
  company: Company,
  sheet: Sheet,
  key: "a" | "b"
) =>
  getMethod(ctx, {
    type: "itemToQuoteLine",
    sourceId: company.assemblyId,
    targetId: `${sheet.quoteId}:${sheet.line(key)}`,
    parts: ALL_PARTS
  });

test("a method line with parts per unit keeps it on a quote line, a job, and back on the item", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);
  const ctx = as.system();
  await toQuoteLine(ctx, company, sheet, "a");
  expect(
    await linesOf(company, "quoteMaterial", "quoteLineId", sheet.line("a"))
  ).toEqual(kept(sheet));

  const { jobId } = await createJob(company, "quote", 130);
  await getMethod(ctx, {
    type: "quoteLineToJob",
    sourceId: `${sheet.quoteId}:${sheet.line("a")}`,
    targetId: jobId,
    parts: ALL_PARTS
  });
  expect(await linesOf(company, "jobMaterial", "jobId", jobId)).toEqual(
    kept(sheet)
  );
  // 130 assemblies take 130 / 26 = 5 sheets, and 10 % scrap rounds up to 1.
  const [material] = await company.db
    .selectFrom("jobMaterial")
    .select(["estimatedQuantity", "scrapQuantity"])
    .where("jobId", "=", jobId)
    .execute();
  expect({
    estimatedQuantity: exact(material!.estimatedQuantity),
    scrapQuantity: exact(material!.scrapQuantity)
  }).toEqual({ estimatedQuantity: 6, scrapQuantity: 1 });

  await getMethod(ctx, {
    type: "quoteLineToItem",
    sourceId: `${sheet.quoteId}:${sheet.line("a")}`,
    targetId: sheet.targetMethodId,
    parts: ALL_PARTS
  });
  expect(
    await linesOf(
      company,
      "methodMaterial",
      "makeMethodId",
      sheet.targetMethodId
    )
  ).toEqual(kept(sheet));
});

test("a job copied to a job keeps parts per unit", async ({ as, company }) => {
  const sheet = await sheetMethod(company);
  const ctx = as.system();
  const source = await createJob(company, "source");
  const target = await createJob(company, "target");
  await getMethod(ctx, {
    type: "itemToJob",
    sourceId: company.assemblyId,
    targetId: source.jobId,
    parts: ALL_PARTS
  });

  await getMethod(ctx, {
    type: "jobToJob",
    sourceId: source.jobId,
    targetId: target.jobId,
    parts: ALL_PARTS
  });

  expect(await linesOf(company, "jobMaterial", "jobId", target.jobId)).toEqual(
    kept(sheet)
  );
});

test("a method copied to another item keeps parts per unit", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);

  await getMethod(as.system(), {
    type: "itemToItem",
    sourceId: company.assemblyId,
    targetId: sheet.targetId,
    parts: ALL_PARTS
  });

  expect(
    await linesOf(
      company,
      "methodMaterial",
      "makeMethodId",
      sheet.targetMethodId
    )
  ).toEqual(kept(sheet));
});

test("a quote line copied to another quote line keeps parts per unit", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);
  const ctx = as.system();
  await toQuoteLine(ctx, company, sheet, "a");

  await getMethod(ctx, {
    type: "quoteLineToQuoteLine",
    sourceId: `${sheet.quoteId}:${sheet.line("a")}`,
    targetId: `${sheet.quoteId}:${sheet.line("b")}`,
    parts: ALL_PARTS
  });

  expect(
    await linesOf(company, "quoteMaterial", "quoteLineId", sheet.line("b"))
  ).toEqual(kept(sheet));
});

test("a superseded material on a job drops parts per unit and keeps the factored quantity", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);
  const successorId = await addPart(company, "half sheet");
  const { jobId } = await createJob(company, "superseded");
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("itemSupersession")
      .values({
        itemId: sheet.sheetId,
        successorItemId: successorId,
        supersessionMode: "Prefer New",
        successorEffectivityDate: EFFECTIVE,
        conversionFactor: 2,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("job")
      .set({ startDate: EFFECTIVE })
      .where("id", "=", jobId)
      .where("companyId", "=", company.companyId)
      .execute();
  });

  await getMethod(as.system(), {
    type: "itemToJob",
    sourceId: company.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });

  // Two half sheets for each sheet: 2 / 26 a part, which 26 parts per unit
  // would reset to 1 / 26.
  expect(await linesOf(company, "jobMaterial", "jobId", jobId)).toEqual([
    { itemId: successorId, partsPerUnit: null, quantity: exact(2 / 26) }
  ]);
});

test("an operation with parts per unit 72 stores quantity 1/72", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);
  const ctx = as.system();
  await toQuoteLine(ctx, company, sheet, "a");
  const { id: quoteMakeMethodId } = await company.db
    .selectFrom("quoteMakeMethod")
    .select("id")
    .where("quoteLineId", "=", sheet.line("a"))
    .where("parentMaterialId", "is", null)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  const result = await sales.createQuoteMaterial(ctx, {
    quoteId: sheet.quoteId,
    quoteLineId: sheet.line("a"),
    quoteMakeMethodId,
    order: 2,
    itemType: "Material",
    methodType: "Pull from Inventory",
    itemId: sheet.sheetId,
    description: "Sheet",
    quantity: 0.5,
    partsPerUnit: 72,
    unitCost: 184.925,
    unitCostSource: "manual",
    unitOfMeasureCode: "EA"
  });

  const { id } = result.unwrap() as { id: string };
  const row = await company.db
    .selectFrom("quoteMaterial")
    .select(["partsPerUnit", "quantity"])
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect({ ...row, quantity: exact(row.quantity) }).toEqual({
    partsPerUnit: 72,
    quantity: exact(1 / 72)
  });
});
