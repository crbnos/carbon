// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A
// supplier answers a quote through its share link: the ids come from the
// link's visitor, and every write runs as the system.

import { expectOk, expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  reopenPurchaseOrder,
  submitDigitalSupplierQuote
} from "~/modules/purchasing/purchasing.server";

const interaction = async (company: Company) =>
  company.db
    .insertInto("supplierInteraction")
    .values({ supplierId: company.supplierId, companyId: company.companyId })
    .returning("id")
    .executeTakeFirstOrThrow();

/** A supplier quote with one line for the fixture's part. */
async function supplierQuote(company: Company, key: string) {
  const id = `${company.prefix}-sq-${key}`;
  const lineId = `${company.prefix}-sql-${key}`;
  const { id: supplierInteractionId } = await interaction(company);
  await seed(company, async (trx) => {
    await trx
      .insertInto("supplierQuote")
      .values({
        id,
        supplierQuoteId: `SQ-${key}`,
        supplierId: company.supplierId,
        supplierInteractionId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplierQuoteLine")
      .values({
        id: lineId,
        supplierQuoteId: id,
        itemId: company.partId,
        description: "Bracket",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { id, lineId };
}

const pricesOf = (company: Company) =>
  company.db
    .selectFrom("supplierQuoteLinePrice")
    .select(["supplierQuoteId", "supplierQuoteLineId", "supplierUnitPrice"])
    .where("companyId", "=", company.companyId)
    .execute();

const answer = (
  ctx: Parameters<typeof submitDigitalSupplierQuote>[0],
  supplierQuoteId: string,
  lineIds: string[]
) =>
  submitDigitalSupplierQuote(ctx, {
    supplierQuoteId,
    submittedBy: "Pat",
    submittedByEmail: "pat@example.com",
    selectedLines: Object.fromEntries(
      lineIds.map((lineId) => [
        lineId,
        {
          "1": {
            quantity: 1,
            leadTime: 5,
            shippingCost: 0,
            supplierShippingCost: 0,
            supplierUnitPrice: 10,
            supplierTaxAmount: 0,
            unitPrice: 10
          }
        }
      ])
    )
  });

describe("answering a supplier quote through its link", () => {
  test("prices the quote's own lines", async ({ as, company }) => {
    const { id, lineId } = await supplierQuote(company, "1");

    const result = await answer(as.system(), id, [lineId]);

    expectOk(result);
    expect(await pricesOf(company)).toEqual([
      {
        supplierQuoteId: id,
        supplierQuoteLineId: lineId,
        supplierUnitPrice: 10
      }
    ]);
  });

  test("is refused a line of another quote, or another company's quote or line, and prices nothing", async ({
    as,
    company,
    otherCompany
  }) => {
    const own = await supplierQuote(company, "1");
    const other = await supplierQuote(company, "2");
    const foreign = await supplierQuote(otherCompany, "1");

    for (const lineId of [other.lineId, foreign.lineId]) {
      const result = await answer(as.system(), own.id, [own.lineId, lineId]);
      expect(expectRefusal(result).category).toBe("validation");
    }
    const foreignQuote = await answer(as.system(), foreign.id, [
      foreign.lineId
    ]);
    expect(expectRefusal(foreignQuote).category).toBe("notFound");
    expect(await pricesOf(company)).toEqual([]);
    expect(await pricesOf(otherCompany)).toEqual([]);
  });
});

describe("reopening a purchase order", () => {
  async function order(
    company: Company,
    status: "To Receive" | "Needs Approval",
    orderDate: string | null
  ) {
    const id = `${company.prefix}-po`;
    const { id: supplierInteractionId } = await interaction(company);
    await seed(company, (trx) =>
      trx
        .insertInto("purchaseOrder")
        .values({
          id,
          purchaseOrderId: "PO-1",
          supplierId: company.supplierId,
          supplierInteractionId,
          status,
          orderDate,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }
  const statusOf = async (company: Company) =>
    (
      await company.db
        .selectFrom("purchaseOrder")
        .select("status")
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).status;

  test("that was released needs Full on Purchase Orders, in the order's company", async ({
    as,
    company,
    otherCompany
  }) => {
    const id = await order(company, "To Receive", "2026-06-01");
    const foreign = await order(otherCompany, "To Receive", "2026-06-01");
    const reopen = (
      purchaseOrderId: string,
      actions: ("view" | "update" | "delete" | "create")[]
    ) =>
      reopenPurchaseOrder(
        as.employee({ "purchasing.purchaseOrders": actions }),
        { purchaseOrderId, status: "Draft" }
      );

    expect(expectRefusal(await reopen(id, ["view", "update"])).category).toBe(
      "forbidden"
    );
    expect(await statusOf(company)).toBe("To Receive");

    const full = ["view", "create", "update", "delete"] as const;
    expect(expectRefusal(await reopen(foreign, [...full])).category).toBe(
      "notFound"
    );
    expect(await statusOf(otherCompany)).toBe("To Receive");
    expectOk(await reopen(id, [...full]));
    expect(await statusOf(company)).toBe("Draft");
  });

  test("makes no revision of one never released", async ({ as, company }) => {
    const purchaseOrderId = await order(company, "Needs Approval", null);

    const result = await reopenPurchaseOrder(
      as.employee({ purchasing: "all" }),
      { purchaseOrderId, status: "Draft", createRevision: true }
    );

    expect(expectRefusal(result).category).toBe("rule");
    expect(await statusOf(company)).toBe("Needs Approval");
  });
});
