// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Changing a line of a Draft quote: its fields and prices are saved in one
// transaction, and configuring a made line takes the method its item is made
// by.

import type { ServiceContext } from "@carbon/api/service-fn.server";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { setMethod } from "@tests/helpers/method";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as sales from "~/modules/sales/sales.server";

const SALES = { sales: "all" } as const;

type Line = {
  itemId: string;
  methodType: "Pull from Inventory" | "Make to Order";
  quantity: number;
  unitPrice: number;
};

/** A Draft quote with one line, priced at its one quantity. */
async function draftQuote(company: Company, line: Line) {
  const quoteId = `${company.prefix}-quote`;
  const lineId = `${company.prefix}-quote-line`;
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
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id: quoteId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id: quoteId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: lineId,
        quoteId,
        itemId: line.itemId,
        itemType: "Part",
        description: "Bracket",
        methodType: line.methodType,
        unitOfMeasureCode: "EA",
        quantity: [line.quantity],
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLinePrice")
      .values({
        quoteId,
        quoteLineId: lineId,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        leadTime: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { quoteId, lineId };
}

const lineOf = (company: Company, lineId: string) =>
  company.db
    .selectFrom("quoteLine")
    .select(["description", "configuration"])
    .where("id", "=", lineId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

const pricesOf = async (company: Company, lineId: string) =>
  (
    await company.db
      .selectFrom("quoteLinePrice")
      .select(["quantity", "unitPrice"])
      .where("quoteLineId", "=", lineId)
      .where("companyId", "=", company.companyId)
      .execute()
  ).map((price) => ({
    quantity: Number(price.quantity),
    unitPrice: Number(price.unitPrice)
  }));

describe("updating a quote line", () => {
  const PLATED = "Bracket, plated";

  /** A line of 4 brackets at 25, and its update to plated brackets. */
  async function bracketLine(company: Company, ctx: ServiceContext) {
    const quote = await draftQuote(company, {
      itemId: company.partId,
      methodType: "Pull from Inventory",
      quantity: 4,
      unitPrice: 25
    });
    const update = () =>
      sales.updateQuoteLine(ctx, {
        id: quote.lineId,
        quoteId: quote.quoteId,
        itemId: company.partId,
        itemType: "Part",
        status: "In Progress",
        description: PLATED,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        quantity: [4],
        taxPercent: 0
      });
    return { ...quote, update };
  }

  test("saves the line and keeps the price of a quantity it still offers", async ({
    as,
    company
  }) => {
    const { lineId, update } = await bracketLine(company, as.employee(SALES));

    const result = await update();

    expect(result).toBeOk({ quoteLineId: lineId });
    expect((await lineOf(company, lineId)).description).toBe(PLATED);
    expect(await pricesOf(company, lineId)).toEqual([
      { quantity: 4, unitPrice: 25 }
    ]);
  });

  test("a line the database refuses to save is refused and kept as it was", async ({
    as,
    company
  }) => {
    const { lineId, update } = await bracketLine(company, as.employee(SALES));

    const result = await withRefusedWrites(
      company.db,
      "quoteLine",
      sql`"description" = ${sql.lit(PLATED)}`,
      update
    );

    expect(result).toBeRefused({
      category: "internal",
      message: "Failed to update quote line"
    });
    expect((await lineOf(company, lineId)).description).toBe("Bracket");
    expect(await pricesOf(company, lineId)).toEqual([
      { quantity: 4, unitPrice: 25 }
    ]);
  });
});

test("configuring a made quote line saves the configuration and prices it at its item's method", async ({
  as,
  company
}) => {
  await setMethod(company, company.assemblyId, {
    uses: [{ itemId: company.partId, quantity: 2 }],
    operation: "assemble"
  });
  const { quoteId, lineId } = await draftQuote(company, {
    itemId: company.assemblyId,
    methodType: "Make to Order",
    quantity: 1,
    unitPrice: 100
  });

  const result = await sales.configureQuoteLine(as.employee(SALES), {
    quoteId,
    lineId,
    configuration: { finish: "Anodized" }
  });

  expect(result).toBeOk({ lineId });
  expect((await lineOf(company, lineId)).configuration).toEqual({
    finish: "Anodized"
  });
  // The typed price of 100 is gone: 2 parts at a unit cost of 10.
  expect(await pricesOf(company, lineId)).toEqual([
    { quantity: 1, unitPrice: 20 }
  ]);
  const materials = await company.db
    .selectFrom("quoteMaterial")
    .select(["itemId", "quantity"])
    .where("quoteLineId", "=", lineId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    materials.map((material) => ({
      itemId: material.itemId,
      quantity: Number(material.quantity)
    }))
  ).toEqual([{ itemId: company.partId, quantity: 2 }]);
});
