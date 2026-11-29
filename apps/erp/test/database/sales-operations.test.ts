// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @edition enterprise
// Runs against the local database and PostgREST; skipped without them. Sales
// rules are a commercial feature: what they hold back, and what a digital
// quote's link may still do.

import { describe, expect } from "vitest";
import * as sales from "~/modules/sales/sales.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { clientRefusing, twoCompanyTest } from "./two-companies";

const SALES = { sales: "all" } as const;

/** A rule no Part satisfies, on every quote and order line. */
async function ruleAgainstParts(f: Fixture, severity: "error" | "warn") {
  const id = `${f.prefix}-rule`;
  await f.db
    .insertInto("enforcementRule")
    .values({
      id,
      companyId: f.companyId,
      family: "sales",
      name: "No parts",
      message: "Not to this country",
      severity,
      conditionAst: JSON.stringify({
        kind: "all",
        conditions: [{ field: "item.type", op: "eq", value: "Service" }]
      }),
      surfaces: ["quoteLine", "salesOrderLine"],
      createdBy: USER
    } as never)
    .execute();
  return id;
}

async function sequences(f: Fixture) {
  await seed(f, (trx) =>
    trx
      .insertInto("sequence")
      .values(
        ["quote", "salesOrder"].map((table) => ({
          table,
          name: table,
          prefix: "X-",
          companyId: f.companyId
        }))
      )
      .execute()
  );
}

/** A quote for 4 of the fixture's part at 25. */
async function quote(f: Fixture, status: "Draft" | "Sent" | "Ordered") {
  const id = `${f.prefix}-quote`;
  const lineId = `${f.prefix}-quote-line`;
  await sequences(f);
  await seed(f, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id,
        quoteId: "Q-1",
        customerId: f.customerId,
        status,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: lineId,
        quoteId: id,
        itemId: f.partId,
        itemType: "Part",
        description: "Bracket",
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        quantity: [4],
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quoteLinePrice")
      .values({
        quoteId: id,
        quoteLineId: lineId,
        quantity: 4,
        unitPrice: 25,
        leadTime: 0,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { id, lineId };
}

async function rfq(f: Fixture) {
  const id = `${f.prefix}-rfq`;
  await sequences(f);
  await seed(f, async (trx) => {
    await trx
      .insertInto("salesRfq")
      .values({
        id,
        rfqId: "RFQ-1",
        customerId: f.customerId,
        status: "Ready for Quote",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesRfqLine")
      .values({
        salesRfqId: id,
        customerPartId: "CP-1",
        itemId: f.partId,
        quantity: [4],
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

async function order(f: Fixture) {
  const id = `${f.prefix}-order`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id,
        salesOrderId: "SO-1",
        customerId: f.customerId,
        currencyCode: "USD",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId: id,
        salesOrderLineType: "Part",
        itemId: f.partId,
        saleQuantity: 4,
        unitPrice: 25,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

const quotesOf = (f: Fixture) =>
  f.db
    .selectFrom("quote")
    .select(["id", "status"])
    .where("companyId", "=", f.companyId)
    .execute();

const ordersOf = (f: Fixture) =>
  f.db
    .selectFrom("salesOrder")
    .select("status")
    .where("companyId", "=", f.companyId)
    .execute();

const recordedOf = (f: Fixture) =>
  f.db
    .selectFrom("enforcementRuleAcknowledgment")
    .select(["documentId", "outcome"])
    .where("companyId", "=", f.companyId)
    .execute();

describe("converting an RFQ a sales rule fires on", () => {
  twoCompanyTest("is refused for an error even when acknowledged, and converts nothing", async ({ ours, as }) => {
    const ruleId = await ruleAgainstParts(ours, "error");
    const id = await rfq(ours);

    const result = await sales.convertSalesRfq(as.employee(SALES), {
      id,
      acknowledged: true
    });

    expect(result.data).toMatchObject({
      violations: [{ ruleId, severity: "error" }],
      ruleNames: { [ruleId]: "No parts" }
    });
    expect(await quotesOf(ours)).toEqual([]);
  });

  twoCompanyTest("holds a warning until it is acknowledged", async ({ ours, as }) => {
    const ruleId = await ruleAgainstParts(ours, "warn");
    const id = await rfq(ours);
    const convert = (acknowledged: boolean) =>
      sales.convertSalesRfq(as.employee(SALES), { id, acknowledged });

    expect((await convert(false)).data).toMatchObject({
      violations: [{ ruleId, severity: "warn" }]
    });
    expect(await quotesOf(ours)).toEqual([]);

    const converted = await convert(true);
    expect(await quotesOf(ours)).toEqual([
      { id: (converted.data as { quoteId: string }).quoteId, status: "Draft" }
    ]);
  });

  twoCompanyTest("is held when the rules cannot be read", async ({ ours, as }) => {
    const id = await rfq(ours);

    const result = await sales.convertSalesRfq(
      as.employee(SALES, {
        system: clientRefusing(({ path }) => path === "enforcementRule")
      }),
      { id, acknowledged: true }
    );

    expect(result.data).toMatchObject({
      violations: [{ ruleId: "__evaluation-error__", severity: "error" }]
    });
    expect(await quotesOf(ours)).toEqual([]);
  });
});

describe("a document's status", () => {
  const setQuote = (
    ctx: Parameters<typeof sales.setQuoteStatus>[0],
    quoteId: string,
    status: "Sent" | "Lost"
  ) => sales.setQuoteStatus(ctx, { quoteId, status });

  twoCompanyTest("does not advance past an error, which is recorded; one that does not advance is not checked", async ({ ours, as }) => {
    await ruleAgainstParts(ours, "error");
    const { id } = await quote(ours, "Draft");
    const orderId = await order(ours);
    const ctx = as.employee(SALES);

    const sent = await setQuote(ctx, id, "Sent");
    expect(sent.error).toMatchObject({
      category: "rule",
      message: "Not to this country"
    });
    expect(await quotesOf(ours)).toEqual([{ id, status: "Draft" }]);
    expect(await recordedOf(ours)).toEqual([
      { documentId: id, outcome: "blocked" }
    ]);

    const confirmed = await sales.setSalesOrderStatus(ctx, {
      salesOrderId: orderId,
      status: "To Ship and Invoice"
    });
    expect(confirmed.error?.category).toBe("rule");
    expect(await ordersOf(ours)).toEqual([{ status: "Draft" }]);

    expect((await setQuote(ctx, id, "Lost")).error).toBeNull();
    expect(await quotesOf(ours)).toEqual([{ id, status: "Lost" }]);
  });

  // A status change has nothing to acknowledge.
  twoCompanyTest("advances past a warning", async ({ ours, as }) => {
    await ruleAgainstParts(ours, "warn");
    const { id } = await quote(ours, "Draft");

    const result = await setQuote(as.employee(SALES), id, "Sent");

    expect(result.data).toEqual({ quoteId: id, status: "Sent" });
    expect(await quotesOf(ours)).toEqual([{ id, status: "Sent" }]);
  });

  twoCompanyTest("is not set on another company's document", async ({ theirs, as }) => {
    const { id } = await quote(theirs, "Draft");
    const salesOrderId = await order(theirs);
    const ctx = as.employee(SALES);

    const results = [
      await setQuote(ctx, id, "Lost"),
      await sales.setSalesOrderStatus(ctx, { salesOrderId, status: "Closed" })
    ];

    for (const result of results) {
      expect(result.error?.category).toBe("notFound");
    }
    expect(await quotesOf(theirs)).toEqual([{ id, status: "Draft" }]);
    expect(await ordersOf(theirs)).toEqual([{ status: "Draft" }]);
  });
});

describe("accepting a digital quote", () => {
  const accept = (
    ctx: Parameters<typeof sales.acceptDigitalQuote>[0],
    { id, lineId }: { id: string; lineId: string },
    quantity = 4
  ) =>
    sales.acceptDigitalQuote(ctx, {
      quoteId: id,
      selectedLines: {
        [lineId]: {
          quantity,
          addOn: 0,
          convertedAddOn: 0,
          convertedNetUnitPrice: 25,
          convertedShippingCost: 0,
          leadTime: 0,
          netUnitPrice: 25,
          shippingCost: 0
        }
      },
      acceptedBy: "Ada",
      acceptedByEmail: "ada@example.com"
    } as never);

  // Without this a replayed link makes a second order.
  twoCompanyTest("makes one order, however often the link is used", async ({ ours, as }) => {
    const sent = await quote(ours, "Sent");

    expect((await accept(as.system(), sent)).error).toBeNull();
    expect(await ordersOf(ours)).toHaveLength(1);
    expect(await quotesOf(ours)).toEqual([{ id: sent.id, status: "Ordered" }]);

    expect((await accept(as.system(), sent)).error?.category).toBe("rule");
    expect(await ordersOf(ours)).toHaveLength(1);
  });

  twoCompanyTest("is refused with nothing selected, for another company's quote, and past a sales rule", async ({ ours, theirs, as }) => {
    const sent = await quote(ours, "Sent");
    const foreign = await quote(theirs, "Sent");

    expect((await accept(as.system(), sent, 0)).error?.category).toBe("rule");
    expect((await accept(as.system(), foreign)).error?.category).toBe("notFound");
    await ruleAgainstParts(ours, "error");
    expect((await accept(as.system(), sent)).error?.category).toBe("rule");

    expect(await ordersOf(ours)).toEqual([]);
    expect(await ordersOf(theirs)).toEqual([]);
  });
});
