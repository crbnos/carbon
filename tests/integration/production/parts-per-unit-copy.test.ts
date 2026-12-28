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
import { systemServiceOf } from "@tests/helpers/handles";
import { addPart, setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import {
  getMethod,
  triggerCorrection
} from "~/modules/production/production.service";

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
    sourceMethodId: methodIds.source,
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
    .orderBy("itemId")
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

/** `itemId` is superseded by `to`, `factor` of them for each one, from
 *  `EFFECTIVE` on. */
const supersede = (
  company: Company,
  itemId: string,
  {
    to,
    mode = "Prefer New",
    factor = 2
  }: { to: string; mode?: "Prefer New" | "Consume First"; factor?: number }
) =>
  seedBatch(company, (trx) =>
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

/** A job of the assembly that starts the day the successors may be used. */
async function jobOnEffectiveDay(company: Company, key: string) {
  const job = await createJob(company, key);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ startDate: EFFECTIVE })
      .where("id", "=", job.jobId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  return job;
}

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

/**
 * Each copy onto a job: what it is copied from, made before the sheet is
 * superseded, and the copy onto a job that starts once the successor may be
 * used.
 */
const supersededCopies = {
  itemToJob:
    async () => (ctx: ServiceContext, company: Company, jobId: string) =>
      getMethod(ctx, {
        type: "itemToJob",
        sourceId: company.assemblyId,
        targetId: jobId,
        parts: ALL_PARTS
      }),
  jobToJob: async (ctx: ServiceContext, company: Company) => {
    const source = await createJob(company, "source");
    await getMethod(ctx, {
      type: "itemToJob",
      sourceId: company.assemblyId,
      targetId: source.jobId,
      parts: ALL_PARTS
    });
    return (ctx: ServiceContext, _: Company, jobId: string) =>
      getMethod(ctx, {
        type: "jobToJob",
        sourceId: source.jobId,
        targetId: jobId,
        parts: ALL_PARTS
      });
  },
  quoteLineToJob: async (
    ctx: ServiceContext,
    company: Company,
    sheet: Sheet
  ) => {
    await toQuoteLine(ctx, company, sheet, "a");
    return (ctx: ServiceContext, _: Company, jobId: string) =>
      getMethod(ctx, {
        type: "quoteLineToJob",
        sourceId: `${sheet.quoteId}:${sheet.line("a")}`,
        targetId: jobId,
        parts: ALL_PARTS
      });
  },
  itemToJobMakeMethod:
    async () =>
    async (ctx: ServiceContext, company: Company, jobId: string) => {
      const { id } = await company.db
        .selectFrom("jobMakeMethod")
        .select("id")
        .where("jobId", "=", jobId)
        .where("parentMaterialId", "is", null)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow();
      return getMethod(ctx, {
        type: "itemToJobMakeMethod",
        sourceId: company.assemblyId,
        targetId: id,
        parts: ALL_PARTS
      });
    }
} satisfies Record<
  string,
  (
    ctx: ServiceContext,
    company: Company,
    sheet: Sheet
  ) => Promise<
    (ctx: ServiceContext, company: Company, jobId: string) => Promise<unknown>
  >
>;

test.for(Object.keys(supersededCopies) as (keyof typeof supersededCopies)[])(
  "a superseded material copied by %s drops parts per unit and keeps the factored quantity",
  async (path, { as, company }) => {
    const sheet = await sheetMethod(company);
    const ctx = as.system();
    const copy = await supersededCopies[path](ctx, company, sheet);
    const successorId = await addPart(company, "half sheet");
    await supersede(company, sheet.sheetId, { to: successorId });
    const { jobId } = await jobOnEffectiveDay(company, "superseded");

    await copy(ctx, company, jobId);

    // Two half sheets for each sheet: 2 / 26 a part, which 26 parts per unit
    // would reset to 1 / 26.
    expect(await linesOf(company, "jobMaterial", "jobId", jobId)).toEqual([
      { itemId: successorId, partsPerUnit: null, quantity: exact(2 / 26) }
    ]);
  }
);

// 0.038462 is a rule's own rounding of 1 / 26, near enough that a tolerant
// comparison would take it for the BOM's quantity.
test.for([2, 0.038462])(
  "a quantity a configuration rule sets drops parts per unit on a job and on a quote line: %s",
  async (sheets, { as, company }) => {
    const sheet = await sheetMethod(company);
    const ctx = as.system();
    await seedBatch(company, async (trx) => {
      const { id } = await trx
        .selectFrom("methodMaterial")
        .select("id")
        .where("makeMethodId", "=", sheet.sourceMethodId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("configurationRule")
        .values({
          itemId: company.assemblyId,
          field: `quantity:${id}`,
          code: "return params.sheets;",
          companyId: company.companyId,
          updatedBy: USER
        })
        .execute();
    });
    const configuration = { sheets };
    const { jobId } = await createJob(company, "configured");

    await getMethod(ctx, {
      type: "itemToJob",
      sourceId: company.assemblyId,
      targetId: jobId,
      configuration,
      parts: ALL_PARTS
    });
    await getMethod(ctx, {
      type: "itemToQuoteLine",
      sourceId: company.assemblyId,
      targetId: `${sheet.quoteId}:${sheet.line("a")}`,
      configuration,
      parts: ALL_PARTS
    });

    // The sheets for each assembly, as configured, which 26 parts per unit
    // would reset to 1 / 26.
    const configured = [
      { itemId: sheet.sheetId, partsPerUnit: null, quantity: exact(sheets) }
    ];
    expect({
      job: await linesOf(company, "jobMaterial", "jobId", jobId),
      quoteLine: await linesOf(
        company,
        "quoteMaterial",
        "quoteLineId",
        sheet.line("a")
      )
    }).toEqual({ job: configured, quoteLine: configured });
  }
);

test("a made line swapped for its made successor drops parts per unit and keeps the factored quantity", async ({
  as,
  company
}) => {
  const oldFrameId = await addPart(company, "old frame", { make: true });
  const frameId = await addPart(company, "frame", { make: true });
  const rodId = await addPart(company, "rod");
  await setMethod(company, oldFrameId, {
    operation: "Bolt",
    uses: [{ itemId: rodId, quantity: 4 }]
  });
  await setMethod(company, frameId, {
    operation: "Weld",
    uses: [{ itemId: rodId, quantity: 4 }]
  });
  const tableId = await addPart(company, "table", { make: true });
  const tableMethodId = await setMethod(company, tableId, {
    operation: "Assemble",
    uses: [{ itemId: oldFrameId, quantity: 1, methodType: "Make to Order" }]
  });
  // Four tables from one frame.
  await seedBatch(company, (trx) =>
    trx
      .updateTable("methodMaterial")
      .set({ partsPerUnit: 4 })
      .where("makeMethodId", "=", tableMethodId)
      .where("companyId", "=", company.companyId)
      .execute()
  );
  await supersede(company, oldFrameId, { to: frameId });
  const { jobId } = await jobOnEffectiveDay(company, "made");

  await getMethod(as.system(), {
    type: "itemToJob",
    sourceId: tableId,
    targetId: jobId,
    parts: ALL_PARTS
  });

  // Two new frames for each old one: 2 / 4 a table, which 4 parts per unit
  // would reset to 1 / 4.
  expect(await linesOf(company, "jobMaterial", "jobId", jobId)).toEqual([
    { itemId: frameId, partsPerUnit: null, quantity: 0.5 },
    { itemId: rodId, partsPerUnit: null, quantity: 4 }
  ]);
});

test("a line pulled back onto a predecessor in stock to be consumed first drops parts per unit and keeps the factored quantity", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);
  const oldSheetId = await addPart(company, "old sheet");
  // Two sheets for each old sheet, which is used up first.
  await supersede(company, oldSheetId, {
    to: sheet.sheetId,
    mode: "Consume First"
  });
  await seedBatch(company, (trx) =>
    trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        itemId: oldSheetId,
        quantity: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const { jobId } = await jobOnEffectiveDay(company, "consume first");

  await getMethod(as.system(), {
    type: "itemToJob",
    sourceId: company.assemblyId,
    targetId: jobId,
    parts: ALL_PARTS
  });

  // Half an old sheet for each sheet: 1 / 52 a part, which 26 parts per unit
  // would reset to 1 / 26.
  expect(await linesOf(company, "jobMaterial", "jobId", jobId)).toEqual([
    { itemId: oldSheetId, partsPerUnit: null, quantity: exact(1 / 52) }
  ]);
});

test("a method copied to another version keeps parts per unit on its lines and its corrections' lines", async ({
  as,
  company
}) => {
  const sheet = await sheetMethod(company);
  const offcutId = await addPart(company, "offcut");
  await seedBatch(company, async (trx) => {
    const correction = await trx
      .insertInto("methodCorrection")
      .values({
        makeMethodId: sheet.sourceMethodId,
        name: "Too short",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: sheet.sourceMethodId,
        methodCorrectionId: correction.id,
        itemId: offcutId,
        itemType: "Part",
        quantity: 1,
        partsPerUnit: 12,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  await getMethod(as.system(), {
    type: "makeMethodToMakeMethod",
    sourceId: sheet.sourceMethodId,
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
  ).toEqual([
    { itemId: offcutId, partsPerUnit: 12, quantity: exact(1 / 12) },
    ...kept(sheet)
  ]);
});

test("a correction's material line keeps parts per unit on the job it reworks", async ({
  as,
  company
}) => {
  const rodId = await addPart(company, "rod");
  const offcutId = await addPart(company, "offcut");
  const bracketId = await addPart(company, "bracket", { make: true });
  const methodId = await setMethod(company, bracketId, {
    operation: "Cut",
    uses: [{ itemId: rodId, quantity: 2 }]
  });
  // A bracket cut too short is recut from an offcut, 26 brackets to it.
  await seedBatch(company, async (trx) => {
    const correction = await trx
      .insertInto("methodCorrection")
      .values({
        makeMethodId: methodId,
        name: "Too short",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("methodOperation")
      .values({
        makeMethodId: methodId,
        methodCorrectionId: correction.id,
        processId: `${company.prefix}-Cut`,
        description: "Recut",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("methodMaterial")
      .values({
        makeMethodId: methodId,
        methodCorrectionId: correction.id,
        itemId: offcutId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        quantity: 1,
        partsPerUnit: 26,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const { jobId } = await createJob(company, "correction", 4);
  await getMethod(as.system(), {
    type: "itemToJob",
    sourceId: bracketId,
    targetId: jobId,
    parts: ALL_PARTS
  });
  const [cut, correction] = await Promise.all([
    company.db
      .selectFrom("jobOperation")
      .select("id")
      .where("jobId", "=", jobId)
      .where("description", "=", "Cut")
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow(),
    company.db
      .selectFrom("jobCorrection")
      .select("id")
      .where("jobId", "=", jobId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ]);

  await triggerCorrection(systemServiceOf(company.ctx, company.groupId), {
    jobId,
    triggeredAtJobOperationId: cut.id,
    jobCorrectionId: correction.id,
    reason: "Too short",
    quantity: 2
  });

  // The recut's offcut is 1 / 26 of an offcut a bracket, as the method says.
  expect(await linesOf(company, "jobMaterial", "jobId", jobId)).toEqual([
    { itemId: offcutId, partsPerUnit: 26, quantity: exact(1 / 26) },
    { itemId: rodId, partsPerUnit: null, quantity: 2 }
  ]);
});
