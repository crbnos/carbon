// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A quote material can say how many parts one unit of it makes (parts per
// unit, as for parts nested on a sheet). Its quantity is 1 / parts per unit,
// so the line is priced at the cost of one part.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import { NO_ORIGIN } from "@carbon/utils/headers";
import {
  type Company,
  createJob,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { addPart } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { claims } from "@tests/helpers/test-context";
import * as items from "~/modules/items/items.server";
import * as production from "~/modules/production/production.server";
import * as sales from "~/modules/sales/sales.server";
import { callOperation } from "~/routes/api+/v1+/lib/call.server";

/** Rounds away the last digits of a numeric fraction read back as a float. */
const exact = (value: number | string | null) =>
  value === null ? null : Number(Number(value).toFixed(10));

/**
 * A Draft quote with one made line of the company's assembly, for 100 at a
 * unit-price precision of 4, priced by the system with no markups. Its method
 * has no operations and no material yet, so its cost is only what a test adds.
 */
async function quoteOfHundred(company: Company) {
  const { companyId } = company;
  const quoteId = `${company.prefix}-quote`;
  const quoteLineId = `${quoteId}-line`;
  const sheetId = await addPart(company, "sheet");
  await seedBatch(company, async (trx) => {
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
      .values({
        id: quoteLineId,
        quoteId,
        itemId: company.assemblyId,
        description: "Assembly",
        methodType: "Make to Order",
        unitOfMeasureCode: "EA",
        quantity: [100],
        unitPricePrecision: 4,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLinePrice")
      .values({
        quoteId,
        quoteLineId,
        quantity: 100,
        unitPrice: 0,
        leadTime: 0,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  // The line's insert made its method.
  const { id: quoteMakeMethodId } = await company.db
    .selectFrom("quoteMakeMethod")
    .select("id")
    .where("quoteLineId", "=", quoteLineId)
    .where("parentMaterialId", "is", null)
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  return {
    sheetId,
    quoteLineId,
    /** A sheet at 184.925, 72 parts to the sheet, as the form sends it. */
    sheet: {
      quoteId,
      quoteLineId,
      quoteMakeMethodId,
      order: 1,
      itemType: "Material" as const,
      methodType: "Pull from Inventory" as const,
      itemId: sheetId,
      description: "Sheet",
      quantity: 0.5,
      partsPerUnit: 72,
      unitCost: 184.925,
      unitCostSource: "manual" as const,
      unitOfMeasureCode: "EA"
    }
  };
}

test("a quote line with a material of 72 parts to the sheet is priced at the cost of one part", async ({
  as,
  company
}) => {
  const quote = await quoteOfHundred(company);

  const created = await sales.createQuoteMaterial(as.system(), quote.sheet);

  expect(created.isOk()).toBe(true);
  const price = await company.db
    .selectFrom("quoteLinePrice")
    .select("unitPrice")
    .where("quoteLineId", "=", quote.quoteLineId)
    .where("quantity", "=", 100)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  // One sheet at 184.925 makes 72 parts: 184.925 / 72 = 2.568402… a part,
  // 2.5684 at the line's 4 places. Half a sheet, as typed, would be 92.4625.
  expect(Number(price.unitPrice)).toBe(2.5684);
});

// The form sends no partsPerUnit once the field is emptied, and an API caller
// sends null: either way the line goes back to the quantity it is given.
test.for([
  ["left out", {}],
  ["null", { partsPerUnit: null }]
] as const)(
  "a quote material updated with parts per unit %s keeps the quantity it is given",
  async ([, cleared], { as, company }) => {
    const quote = await quoteOfHundred(company);
    expect(
      (await sales.createQuoteMaterial(as.system(), quote.sheet)).isOk()
    ).toBe(true);
    const { id } = await company.db
      .selectFrom("quoteMaterial")
      .select("id")
      .where("quoteLineId", "=", quote.quoteLineId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    const { partsPerUnit: _, ...sheet } = quote.sheet;

    const updated = await sales.updateQuoteMaterial(as.system(), {
      ...sheet,
      ...cleared,
      id,
      quantity: 0.2
    });

    expect(updated.isOk()).toBe(true);
    const row = await company.db
      .selectFrom("quoteMaterial")
      .select(["partsPerUnit", "quantity"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect({ ...row, quantity: exact(row.quantity) }).toEqual({
      partsPerUnit: null,
      quantity: 0.2
    });
  }
);

test("a method material updated with parts per unit null keeps the quantity it is given", async ({
  as,
  company
}) => {
  const sheetId = await addPart(company, "sheet");
  const { id: makeMethodId } = await company.db
    .selectFrom("makeMethod")
    .select("id")
    .where("itemId", "=", company.assemblyId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const line = {
    makeMethodId,
    order: 1,
    itemType: "Material" as const,
    methodType: "Pull from Inventory" as const,
    sourcingType: "Specified" as const,
    itemId: sheetId,
    unitOfMeasureCode: "EA"
  };
  expect(
    (
      await items.createMethodMaterial(as.system(), {
        ...line,
        quantity: 1,
        partsPerUnit: 72
      })
    ).isOk()
  ).toBe(true);
  const { id } = await company.db
    .selectFrom("methodMaterial")
    .select("id")
    .where("makeMethodId", "=", makeMethodId)
    .where("itemId", "=", sheetId)
    .executeTakeFirstOrThrow();

  const updated = await items.updateMethodMaterial(as.system(), {
    ...line,
    id,
    quantity: 0.2,
    partsPerUnit: null
  });

  expect(updated.isOk()).toBe(true);
  const row = await company.db
    .selectFrom("methodMaterial")
    .select(["partsPerUnit", "quantity"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  expect({ ...row, quantity: exact(row.quantity) }).toEqual({
    partsPerUnit: null,
    quantity: 0.2
  });
});

test("createQuoteMaterial called through MCP with parts per unit 72 saves both columns", async ({
  client,
  company
}) => {
  const quote = await quoteOfHundred(company);

  // The MCP route runs every tool through callOperation, with the caller's
  // context: here an API key holding every right in sales.
  const called = await callOperation(
    "sales_createQuoteMaterial",
    {
      client,
      userId: USER,
      companyId: company.companyId,
      companyGroupId: company.groupId,
      authKind: "api-key",
      permissions: claims({ sales: "all" }, company.companyId),
      role: null,
      origin: NO_ORIGIN
    },
    quote.sheet
  );

  expect(called.success).toBe(true);
  const rows = await company.db
    .selectFrom("quoteMaterial")
    .select(["partsPerUnit", "quantity"])
    .where("quoteLineId", "=", quote.quoteLineId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    rows.map((row) => ({ ...row, quantity: exact(row.quantity) }))
  ).toEqual([{ partsPerUnit: 72, quantity: exact(1 / 72) }]);
});

/**
 * Each operation that adds a material line: the line it would add with the
 * given parts per unit, and the lines the target holds afterwards.
 */
const materialWrites = {
  createQuoteMaterial: async (company: Company) => {
    const quote = await quoteOfHundred(company);
    return {
      write: (ctx: ServiceContext, partsPerUnit: number) =>
        sales.createQuoteMaterial(ctx, { ...quote.sheet, partsPerUnit }),
      lines: () =>
        company.db
          .selectFrom("quoteMaterial")
          .select("id")
          .where("quoteLineId", "=", quote.quoteLineId)
          .where("companyId", "=", company.companyId)
          .execute()
    };
  },
  createMethodMaterial: async (company: Company) => {
    const sheetId = await addPart(company, "sheet");
    const { id: makeMethodId } = await company.db
      .selectFrom("makeMethod")
      .select("id")
      .where("itemId", "=", company.assemblyId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    return {
      write: (ctx: ServiceContext, partsPerUnit: number) =>
        items.createMethodMaterial(ctx, {
          makeMethodId,
          order: 1,
          itemType: "Material",
          methodType: "Pull from Inventory",
          sourcingType: "Specified",
          itemId: sheetId,
          quantity: 1,
          partsPerUnit,
          unitOfMeasureCode: "EA"
        }),
      lines: () =>
        company.db
          .selectFrom("methodMaterial")
          .select("id")
          .where("makeMethodId", "=", makeMethodId)
          .where("itemId", "=", sheetId)
          .execute()
    };
  },
  createJobMaterial: async (company: Company) => {
    const sheetId = await addPart(company, "sheet");
    const { jobId } = await createJob(company);
    const { id: jobMakeMethodId } = await company.db
      .selectFrom("jobMakeMethod")
      .select("id")
      .where("jobId", "=", jobId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    return {
      write: (ctx: ServiceContext, partsPerUnit: number) =>
        production.createJobMaterial(ctx, {
          jobId,
          jobMakeMethodId,
          description: "Sheet",
          itemType: "Material",
          methodType: "Pull from Inventory",
          itemId: sheetId,
          kit: false,
          order: 1,
          quantity: 1,
          partsPerUnit,
          requiresBatchTracking: false,
          requiresSerialTracking: false,
          unitCost: 0,
          unitOfMeasureCode: "EA"
        }),
      lines: () =>
        company.db
          .selectFrom("jobMaterial")
          .select("id")
          .where("jobId", "=", jobId)
          .where("itemId", "=", sheetId)
          .execute()
    };
  }
} satisfies Record<
  string,
  (company: Company) => Promise<{
    write: (ctx: ServiceContext, partsPerUnit: number) => Promise<unknown>;
    lines: () => Promise<{ id: string }[]>;
  }>
>;

// A unit makes at least one whole part: 0 would divide by zero, and 2.5
// parts to a sheet is no layout anyone nests.
test.for(
  (Object.keys(materialWrites) as (keyof typeof materialWrites)[]).flatMap(
    (operation) =>
      [0, 2.5].map((partsPerUnit) => [operation, partsPerUnit] as const)
  )
)(
  "a material operation refuses parts per unit below 1 or not whole: %s with %s",
  async ([operation, partsPerUnit], { as, company }) => {
    const target = await materialWrites[operation](company);

    const result = await target.write(as.system(), partsPerUnit);

    expect(result).toBeRefused({ category: "validation" });
    expect(await target.lines()).toEqual([]);
  }
);
