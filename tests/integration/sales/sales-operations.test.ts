// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// Sales
// rules are a commercial feature: what they hold back, and what a digital
// quote's link may still do.

import { clientRefusing } from "@tests/helpers/callers";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { needsAccess } from "@tests/helpers/page-claims";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as sales from "~/modules/sales/sales.server";

const SALES = { sales: "all" } as const;

/** A rule no Part satisfies, on every quote and order line. */
async function ruleAgainstParts(company: Company, severity: "error" | "warn") {
  const id = `${company.prefix}-rule`;
  await company.db
    .insertInto("enforcementRule")
    .values({
      id,
      companyId: company.companyId,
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

async function sequences(company: Company) {
  await seedBatch(company, (trx) =>
    trx
      .insertInto("sequence")
      .values(
        ["quote", "salesOrder"].map((table) => ({
          table,
          name: table,
          prefix: "X-",
          companyId: company.companyId
        }))
      )
      .execute()
  );
}

/** A quote for 4 of the fixture's part at 25. */
async function quote(company: Company, status: "Draft" | "Sent" | "Ordered") {
  const id = `${company.prefix}-quote`;
  const lineId = `${company.prefix}-quote-line`;
  await sequences(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("quote")
      .values({
        id,
        quoteId: "Q-1",
        customerId: company.customerId,
        status,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("quotePayment")
      .values({ id, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteShipment")
      .values({ id, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("quoteLine")
      .values({
        id: lineId,
        quoteId: id,
        itemId: company.partId,
        itemType: "Part",
        description: "Bracket",
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        quantity: [4],
        companyId: company.companyId,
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
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { id, lineId };
}

/** A Ready for Quote RFQ with one line, for the company's part unless `unmatched`. */
async function rfq(company: Company, { unmatched = false } = {}) {
  const id = `${company.prefix}-rfq`;
  await sequences(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesRfq")
      .values({
        id,
        rfqId: "RFQ-1",
        customerId: company.customerId,
        status: "Ready for Quote",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesRfqLine")
      .values({
        salesRfqId: id,
        customerPartId: "CP-1",
        itemId: unmatched ? null : company.partId,
        quantity: [4],
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

async function order(company: Company) {
  const id = `${company.prefix}-order`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id,
        salesOrderId: "SO-1",
        customerId: company.customerId,
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId: id,
        salesOrderLineType: "Part",
        itemId: company.partId,
        saleQuantity: 4,
        unitPrice: 25,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

const quotesOf = (company: Company) =>
  company.db
    .selectFrom("quote")
    .select(["id", "status"])
    .where("companyId", "=", company.companyId)
    .execute();

const ordersOf = (company: Company) =>
  company.db
    .selectFrom("salesOrder")
    .select("status")
    .where("companyId", "=", company.companyId)
    .execute();

const recordedOf = (company: Company) =>
  company.db
    .selectFrom("enforcementRuleAcknowledgment")
    .select(["documentId", "outcome"])
    .where("companyId", "=", company.companyId)
    .execute();

describe("converting an RFQ a sales rule fires on", () => {
  test("is refused for an error even when acknowledged, and converts nothing", async ({
    as,
    company
  }) => {
    const ruleId = await ruleAgainstParts(company, "error");
    const id = await rfq(company);

    const result = await sales.convertSalesRfq(as.employee(SALES), {
      id,
      acknowledged: true
    });

    expect(result.unwrap()).toMatchObject({
      violations: [{ ruleId, severity: "error" }],
      ruleNames: { [ruleId]: "No parts" }
    });
    expect(await quotesOf(company)).toEqual([]);
  });

  test("holds a warning until it is acknowledged", async ({ as, company }) => {
    const ruleId = await ruleAgainstParts(company, "warn");
    const id = await rfq(company);
    const convert = (acknowledged: boolean) =>
      sales.convertSalesRfq(as.employee(SALES), { id, acknowledged });

    expect((await convert(false)).unwrap()).toMatchObject({
      violations: [{ ruleId, severity: "warn" }]
    });
    expect(await quotesOf(company)).toEqual([]);

    const converted = await convert(true);
    expect(await quotesOf(company)).toEqual([
      {
        id: (converted.unwrap() as { quoteId: string }).quoteId,
        status: "Draft"
      }
    ]);
  });

  test("is held when the rules cannot be read", async ({ as, company }) => {
    const id = await rfq(company);

    const result = await sales.convertSalesRfq(
      as.employee(SALES, {
        system: clientRefusing(({ path }) => path === "enforcementRule")
      }),
      { id, acknowledged: true }
    );

    expect(result.unwrap()).toMatchObject({
      violations: [{ ruleId: "__evaluation-error__", severity: "error" }]
    });
    expect(await quotesOf(company)).toEqual([]);
  });
});

// A line with no item becomes a new part, made as the system.
describe("converting an RFQ with a line no item matches", () => {
  test("is refused without Create on Parts, naming it, and converts nothing", async ({
    as,
    company
  }) => {
    const id = await rfq(company, { unmatched: true });

    const result = await sales.convertSalesRfq(as.employee(SALES), { id });

    expect(result).toBeRefused({
      category: "forbidden",
      reason: needsAccess("parts.parts", "Create")
    });
    expect(await quotesOf(company)).toEqual([]);
  });

  test("converts, making the part, with Create on Parts", async ({
    as,
    company
  }) => {
    const id = await rfq(company, { unmatched: true });

    const result = await sales.convertSalesRfq(
      as.employee({ ...SALES, "parts.parts": ["view", "create"] }),
      { id }
    );

    expect(result).toBeOk();
    expect(await quotesOf(company)).toHaveLength(1);
  });
});

describe("a document's status", () => {
  const setQuote = (
    ctx: Parameters<typeof sales.setQuoteStatus>[0],
    quoteId: string,
    status: "Sent" | "Lost"
  ) => sales.setQuoteStatus(ctx, { quoteId, status });

  test("does not advance past an error, which is recorded; one that does not advance is not checked", async ({
    as,
    company
  }) => {
    await ruleAgainstParts(company, "error");
    const { id } = await quote(company, "Draft");
    const orderId = await order(company);
    const ctx = as.employee(SALES);

    const sent = await setQuote(ctx, id, "Sent");
    expect(sent).toBeRefused({
      category: "rule",
      message: "Not to this country"
    });
    expect(await quotesOf(company)).toEqual([{ id, status: "Draft" }]);
    expect(await recordedOf(company)).toEqual([
      { documentId: id, outcome: "blocked" }
    ]);

    const confirmed = await sales.setSalesOrderStatus(ctx, {
      salesOrderId: orderId,
      status: "To Ship and Invoice"
    });
    expect(confirmed).toBeRefused({ category: "rule" });
    expect(await ordersOf(company)).toEqual([{ status: "Draft" }]);

    expect(await setQuote(ctx, id, "Lost")).toBeOk();
    expect(await quotesOf(company)).toEqual([{ id, status: "Lost" }]);
  });

  // A status change has nothing to acknowledge.
  test("advances past a warning", async ({ as, company }) => {
    await ruleAgainstParts(company, "warn");
    const { id } = await quote(company, "Draft");

    const result = await setQuote(as.employee(SALES), id, "Sent");

    expect(result.unwrap()).toEqual({ quoteId: id, status: "Sent" });
    expect(await quotesOf(company)).toEqual([{ id, status: "Sent" }]);
  });

  test("a move the machine refuses names the state the document is in", async ({
    as,
    company
  }) => {
    const { id } = await quote(company, "Ordered");

    const lost = await setQuote(as.employee(SALES), id, "Lost");

    expect(lost).toBeRefused({
      category: "rule",
      message: "An Ordered quote cannot move to Lost. It can move to Draft."
    });
    expect(await quotesOf(company)).toEqual([{ id, status: "Ordered" }]);
  });

  test("is not set on another company's document", async ({
    as,
    otherCompany
  }) => {
    const { id } = await quote(otherCompany, "Draft");
    const salesOrderId = await order(otherCompany);
    const ctx = as.employee(SALES);

    const results = [
      await setQuote(ctx, id, "Lost"),
      await sales.setSalesOrderStatus(ctx, { salesOrderId, status: "Closed" })
    ];

    for (const result of results) {
      expect(result).toBeRefused({ category: "notFound" });
    }
    expect(await quotesOf(otherCompany)).toEqual([{ id, status: "Draft" }]);
    expect(await ordersOf(otherCompany)).toEqual([{ status: "Draft" }]);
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
  test("makes one order, however often the link is used", async ({
    as,
    company
  }) => {
    const sent = await quote(company, "Sent");

    expect(await accept(as.system(), sent)).toBeOk();
    expect(await ordersOf(company)).toHaveLength(1);
    expect(await quotesOf(company)).toEqual([
      { id: sent.id, status: "Ordered" }
    ]);

    expect(await accept(as.system(), sent)).toBeRefused({ category: "rule" });
    expect(await ordersOf(company)).toHaveLength(1);
  });

  test("is refused with nothing selected, for another company's quote, and past a sales rule", async ({
    as,
    company,
    otherCompany
  }) => {
    const sent = await quote(company, "Sent");
    const foreign = await quote(otherCompany, "Sent");

    expect(await accept(as.system(), sent, 0)).toBeRefused({
      category: "rule"
    });
    expect(await accept(as.system(), foreign)).toBeRefused({
      category: "notFound"
    });
    await ruleAgainstParts(company, "error");
    expect(await accept(as.system(), sent)).toBeRefused({ category: "rule" });

    expect(await ordersOf(company)).toEqual([]);
    expect(await ordersOf(otherCompany)).toEqual([]);
  });
});
