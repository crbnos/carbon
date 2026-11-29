// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. A
// supplier answers a quote through its share link: the ids come from the
// link's visitor, and every write runs as the system.

import { describe, expect } from "vitest";
import {
  reopenPurchaseOrder,
  submitDigitalSupplierQuote
} from "~/modules/purchasing/purchasing.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

const interaction = async (f: Fixture) =>
  f.db
    .insertInto("supplierInteraction")
    .values({ supplierId: f.supplierId, companyId: f.companyId })
    .returning("id")
    .executeTakeFirstOrThrow();

/** A supplier quote with one line for the fixture's part. */
async function supplierQuote(f: Fixture, key: string) {
  const id = `${f.prefix}-sq-${key}`;
  const lineId = `${f.prefix}-sql-${key}`;
  const { id: supplierInteractionId } = await interaction(f);
  await seed(f, async (trx) => {
    await trx
      .insertInto("supplierQuote")
      .values({
        id,
        supplierQuoteId: `SQ-${key}`,
        supplierId: f.supplierId,
        supplierInteractionId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("supplierQuoteLine")
      .values({
        id: lineId,
        supplierQuoteId: id,
        itemId: f.partId,
        description: "Bracket",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { id, lineId };
}

const pricesOf = (f: Fixture) =>
  f.db
    .selectFrom("supplierQuoteLinePrice")
    .select(["supplierQuoteId", "supplierQuoteLineId", "supplierUnitPrice"])
    .where("companyId", "=", f.companyId)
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
  twoCompanyTest("prices the quote's own lines", async ({ ours, as }) => {
    const { id, lineId } = await supplierQuote(ours, "1");

    const result = await answer(as.system(), id, [lineId]);

    expect(result.error).toBeNull();
    expect(await pricesOf(ours)).toEqual([
      { supplierQuoteId: id, supplierQuoteLineId: lineId, supplierUnitPrice: 10 }
    ]);
  });

  twoCompanyTest("is refused a line of another quote, or another company's quote or line, and prices nothing", async ({ ours, theirs, as }) => {
    const own = await supplierQuote(ours, "1");
    const other = await supplierQuote(ours, "2");
    const foreign = await supplierQuote(theirs, "1");

    for (const lineId of [other.lineId, foreign.lineId]) {
      const result = await answer(as.system(), own.id, [own.lineId, lineId]);
      expect(result.error?.category).toBe("validation");
    }
    const foreignQuote = await answer(as.system(), foreign.id, [foreign.lineId]);
    expect(foreignQuote.error?.category).toBe("notFound");
    expect(await pricesOf(ours)).toEqual([]);
    expect(await pricesOf(theirs)).toEqual([]);
  });
});

describe("reopening a purchase order", () => {
  async function order(
    f: Fixture,
    status: "To Receive" | "Needs Approval",
    orderDate: string | null
  ) {
    const id = `${f.prefix}-po`;
    const { id: supplierInteractionId } = await interaction(f);
    await seed(f, (trx) =>
      trx
        .insertInto("purchaseOrder")
        .values({
          id,
          purchaseOrderId: "PO-1",
          supplierId: f.supplierId,
          supplierInteractionId,
          status,
          orderDate,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }
  const statusOf = async (f: Fixture) =>
    (
      await f.db
        .selectFrom("purchaseOrder")
        .select("status")
        .where("companyId", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).status;

  twoCompanyTest("that was released needs Full on Purchase Orders, in the order's company", async ({ ours, theirs, as }) => {
    const id = await order(ours, "To Receive", "2026-06-01");
    const foreign = await order(theirs, "To Receive", "2026-06-01");
    const reopen = (
      purchaseOrderId: string,
      actions: ("view" | "update" | "delete" | "create")[]
    ) =>
      reopenPurchaseOrder(
        as.employee({ "purchasing.purchaseOrders": actions }),
        { purchaseOrderId, status: "Draft" }
      );

    expect((await reopen(id, ["view", "update"])).error?.category).toBe("forbidden");
    expect(await statusOf(ours)).toBe("To Receive");

    const full = ["view", "create", "update", "delete"] as const;
    expect((await reopen(foreign, [...full])).error?.category).toBe("notFound");
    expect(await statusOf(theirs)).toBe("To Receive");
    expect((await reopen(id, [...full])).error).toBeNull();
    expect(await statusOf(ours)).toBe("Draft");
  });

  twoCompanyTest("makes no revision of one never released", async ({ ours, as }) => {
    const purchaseOrderId = await order(ours, "Needs Approval", null);

    const result = await reopenPurchaseOrder(
      as.employee({ purchasing: "all" }),
      { purchaseOrderId, status: "Draft", createRevision: true }
    );

    expect(result.error?.category).toBe("rule");
    expect(await statusOf(ours)).toBe("Needs Approval");
  });
});
