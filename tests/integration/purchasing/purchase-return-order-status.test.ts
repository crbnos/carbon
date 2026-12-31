// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A supplier return's status: confirmed to ship, cancelled, or reopened to
// Draft. A move that would strand shipped stock is refused in words for the
// person, and leaves the return as it was.

import { clientRefusing } from "@tests/helpers/callers";
import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import * as purchasing from "~/modules/purchasing/purchasing.server";

const RETURNS = { purchasing: "all" } as const;

type ReturnStatus = "Draft" | "To Ship" | "Completed" | "Cancelled";

/** A return of the part to the supplier, with one line of 2 unless `lines`
 *  is 0, `shipped` of it already shipped. */
async function supplierReturn(
  company: Company,
  status: ReturnStatus,
  { shipped = 0, lines = 1 }: { shipped?: number; lines?: 0 | 1 } = {}
) {
  const id = `${company.prefix}-return`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("purchaseReturnOrder")
      .values({
        id,
        purchaseReturnOrderId: "PRO-1",
        supplierId: company.supplierId,
        currencyCode: "USD",
        orderDate: company.today,
        locationId: company.locationId,
        status,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    if (lines === 0) return;
    await trx
      .insertInto("purchaseReturnOrderLine")
      .values({
        purchaseReturnOrderId: id,
        itemId: company.partId,
        quantity: 2,
        quantityShipped: shipped,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

const statusOf = async (company: Company, id: string) =>
  (
    await company.db
      .selectFrom("purchaseReturnOrder")
      .select("status")
      .where("id", "=", id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).status;

test("a supplier credit requires the group's currency and uses its configured precision", async ({
  as,
  company
}) => {
  const { db, companyId, groupId } = company;
  const id = await supplierReturn(company, "To Ship", { shipped: 1 });
  await db
    .insertInto("sequence")
    .values({
      table: "debitMemo",
      name: "Debit Memo",
      prefix: "DM",
      companyId
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  await db
    .updateTable("purchaseReturnOrder")
    .set({ currencyCode: "JPY" })
    .where("companyId", "=", companyId)
    .where("id", "=", id)
    .execute();
  const line = await db
    .updateTable("purchaseReturnOrderLine")
    .set({ unitPrice: 123.45789 })
    .where("companyId", "=", companyId)
    .where("purchaseReturnOrderId", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();
  const issue = () =>
    purchasing.createPurchaseReturnOrderCredit(as.system(), {
      purchaseReturnOrderId: id,
      memoDate: company.today,
      lines: [{ purchaseReturnOrderLineId: line.id, quantity: 1 }]
    });
  expect(await issue()).toBeRefused("Validation");
  // A group can override JPY's usual whole-yen settlement.
  await db
    .insertInto("currency")
    .values({
      code: "JPY",
      decimalPlaces: 1,
      companyGroupId: groupId,
      createdBy: USER
    })
    .execute();
  const memoId = (await issue()).unwrap();
  const memo = await db
    .selectFrom("memo")
    .select(["amount", "currencyCode"])
    .where("companyId", "=", companyId)
    .where("id", "=", memoId)
    .executeTakeFirstOrThrow();
  expect(memo).toEqual({ amount: 123.5, currencyCode: "JPY" });
});

describe("confirming a supplier return", () => {
  test("releases it to ship, and says so when its PDF cannot be made", async ({
    as,
    company
  }) => {
    const id = await supplierReturn(company, "Draft");
    // The PDF reads the return's lines as the caller: refusing that read
    // fails the PDF alone.
    const pdfFails = clientRefusing(
      ({ method, path }) =>
        method === "GET" && path === "purchaseReturnOrderLine"
    );

    const result = await purchasing.confirmReturnOrder(
      as.employee(RETURNS, { caller: pdfFails }),
      { purchaseReturnOrderId: id }
    );

    expect(result).toBeOk({
      purchaseReturnOrderId: id,
      warning: "Return order confirmed, but the PDF could not be generated"
    });
    expect(await statusOf(company, id)).toBe("To Ship");
  });

  test("is refused for a return with no lines, which stays a Draft", async ({
    as,
    company
  }) => {
    const id = await supplierReturn(company, "Draft", { lines: 0 });

    const result = await purchasing.confirmReturnOrder(as.employee(RETURNS), {
      purchaseReturnOrderId: id
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Cannot confirm a return order with no lines"
    });
    expect(await statusOf(company, id)).toBe("Draft");
  });
});

describe("cancelling a supplier return", () => {
  test("sets a Draft return Cancelled", async ({ as, company }) => {
    const id = await supplierReturn(company, "Draft");

    const result = await purchasing.cancelReturnOrder(as.employee(RETURNS), {
      purchaseReturnOrderId: id
    });

    expect(result).toBeOk({ purchaseReturnOrderId: id });
    expect(await statusOf(company, id)).toBe("Cancelled");
  });

  test("is refused once any of it has shipped", async ({ as, company }) => {
    const id = await supplierReturn(company, "To Ship", { shipped: 1 });

    const result = await purchasing.cancelReturnOrder(as.employee(RETURNS), {
      purchaseReturnOrderId: id
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Cannot cancel: quantity has already been shipped"
    });
    expect(await statusOf(company, id)).toBe("To Ship");
  });
});

describe("reopening a supplier return", () => {
  test("sets a cancelled return back to Draft", async ({ as, company }) => {
    const id = await supplierReturn(company, "Cancelled");

    const result = await purchasing.reopenReturnOrder(as.employee(RETURNS), {
      purchaseReturnOrderId: id
    });

    expect(result).toBeOk({ purchaseReturnOrderId: id });
    expect(await statusOf(company, id)).toBe("Draft");
  });

  test("is refused for a completed return", async ({ as, company }) => {
    const id = await supplierReturn(company, "Completed", { shipped: 2 });

    const result = await purchasing.reopenReturnOrder(as.employee(RETURNS), {
      purchaseReturnOrderId: id
    });

    expect(result).toBeRefused({
      category: "rule",
      message:
        "Only a to-ship or cancelled return can be reopened — this one is Completed"
    });
    expect(await statusOf(company, id)).toBe("Completed");
  });
});
