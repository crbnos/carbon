// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. A
// quote, order or return order takes references to its own company's records
// only, as a sales rule takes its own items.

import { sql } from "kysely";
import { describe, expect } from "vitest";
import * as sales from "~/modules/sales/sales.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

const SALES = { sales: "all" } as const;

/** One Draft of each document, and one of each record they can name. */
async function documents(f: Fixture) {
  const id = (key: string) => `${f.prefix}-${key}`;
  await seed(f, async (trx) => {
    const document = {
      customerId: f.customerId,
      currencyCode: "USD",
      companyId: f.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("quote")
      .values({ ...document, id: id("quote"), quoteId: "Q-1", exchangeRate: 1 })
      .execute();
    await trx
      .insertInto("salesOrder")
      .values({ ...document, id: id("order"), salesOrderId: "SO-1" })
      .execute();
    await trx
      .insertInto("salesReturnOrder")
      .values({
        ...document,
        id: id("return"),
        salesReturnOrderId: "SRO-1",
        orderDate: f.today
      })
      .execute();
    await trx
      .insertInto("contact")
      .values({ id: id("person"), firstName: "Ada", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("address")
      .values({ id: id("address"), companyId: f.companyId })
      .execute();
    await trx
      .insertInto("customerLocation")
      .values({
        id: id("customer-location"),
        customerId: f.customerId,
        addressId: id("address"),
        name: "Plant",
        companyId: f.companyId
      })
      .execute();
    await trx
      .insertInto("customerContact")
      .values({
        id: id("contact"),
        customerId: f.customerId,
        contactId: id("person"),
        companyId: f.companyId
      })
      .execute();
    // No triggers: the employee type would want the groups a seed makes.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("user")
      .values({
        id: id("employee"),
        email: `${id("employee")}@carbon.ms`,
        firstName: "Sam",
        lastName: "Test"
      })
      .execute();
    await trx
      .insertInto("employeeType")
      .values({ id: id("employee-type"), name: "Test", companyId: f.companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: id("employee"),
        employeeTypeId: id("employee-type"),
        companyId: f.companyId,
        active: true
      })
      .execute();
  });
  return {
    quote: id("quote"),
    order: id("order"),
    return: id("return"),
    records: {
      customer: f.customerId,
      order: id("order"),
      contact: id("contact"),
      customerLocation: id("customer-location"),
      location: f.locationId,
      employee: id("employee")
    }
  };
}

type Records = Awaited<ReturnType<typeof documents>>["records"];
type Ctx = Parameters<typeof sales.updateQuoteField>[0];

const FIELDS: ["quote" | "order" | "return", string, keyof Records][] = [
  ["quote", "customerContactId", "contact"],
  ["quote", "customerEngineeringContactId", "contact"],
  ["quote", "customerLocationId", "customerLocation"],
  ["quote", "locationId", "location"],
  ["quote", "salesPersonId", "employee"],
  ["quote", "estimatorId", "employee"],
  ["order", "customerContactId", "contact"],
  ["order", "customerLocationId", "customerLocation"],
  ["order", "locationId", "location"],
  ["order", "salesPersonId", "employee"],
  ["return", "customerId", "customer"],
  ["return", "salesOrderId", "order"],
  ["return", "customerContactId", "contact"],
  ["return", "customerLocationId", "customerLocation"],
  ["return", "locationId", "location"]
];

const set = (
  ctx: Ctx,
  document: "quote" | "order" | "return",
  ids: string[],
  field: string,
  value: string | null
) => {
  const update = {
    quote: sales.updateQuoteField,
    order: sales.updateSalesOrderField,
    return: sales.updateSalesReturnOrderField
  }[document] as typeof sales.updateQuoteField;
  return update(ctx, { ids, field: field as never, value });
};

const TABLES = {
  quote: "quote",
  order: "salesOrder",
  return: "salesReturnOrder"
} as const;

const rowsOf = async (f: Fixture, document: "quote" | "order" | "return") =>
  (
    await f.db
      .selectFrom(TABLES[document])
      .selectAll()
      .where("companyId", "=", f.companyId)
      .execute()
  ).map(({ updatedAt: _, updatedBy: __, ...row }) => row as Record<string, unknown>);

describe("a sales document's field", () => {
  twoCompanyTest("names its own company's record, never another's", async ({ ours, theirs, as }) => {
    const our = await documents(ours);
    const their = await documents(theirs);
    const ctx = as.employee(SALES);

    for (const [document, field, record] of FIELDS) {
      const foreign = await set(
        ctx,
        document,
        [our[document]],
        field,
        their.records[record]
      );
      expect(foreign.error?.category, `${document} ${field}`).toBe("notFound");
    }
    for (const [document, field, record] of FIELDS) {
      const own = await set(
        ctx,
        document,
        [our[document]],
        field,
        our.records[record]
      );
      expect(own.error, `${document} ${field}`).toBeNull();
      expect((await rowsOf(ours, document))[0]![field]).toBe(
        our.records[record]
      );
    }
  });

  // The customer key is composite, so the database refuses the customer; the
  // read before it never copies the other company's currency.
  twoCompanyTest("takes no other company's customer, nor its currency", async ({ ours, theirs, as }) => {
    const our = await documents(ours);
    await seed(theirs, (trx) =>
      trx
        .updateTable("customer")
        .set({ currencyCode: "EUR" })
        .where("id", "=", theirs.customerId)
        .execute()
    );
    const before = await rowsOf(ours, "quote");

    const result = await set(
      as.employee(SALES),
      "quote",
      [our.quote],
      "customerId",
      theirs.customerId
    );

    expect(result.error?.category).toBe("notFound");
    expect(await rowsOf(ours, "quote")).toEqual(before);
  });

  twoCompanyTest("requires a customer", async ({ ours, as }) => {
    const our = await documents(ours);
    const ctx = as.employee(SALES);

    for (const document of ["quote", "order", "return"] as const) {
      const before = await rowsOf(ours, document);
      for (const value of [null, ""]) {
        const result = await set(ctx, document, [our[document]], "customerId", value);
        expect(result.error?.category, document).toBe("validation");
      }
      expect(await rowsOf(ours, document)).toEqual(before);
    }
  });

  twoCompanyTest("answers the documents it reached, and is refused when it reaches none", async ({ ours, theirs, as }) => {
    const our = await documents(ours);
    const their = await documents(theirs);
    const ctx = as.employee(SALES);

    for (const document of ["quote", "order", "return"] as const) {
      const both = await set(
        ctx,
        document,
        [our[document], their[document]],
        "customerReference",
        "PO-1"
      );
      expect(both).toEqual({ data: { ids: [our[document]] }, error: null });
      const none = await set(
        ctx,
        document,
        [their[document]],
        "customerReference",
        "PO-1"
      );
      expect(none.error?.category).toBe("notFound");
      expect(await rowsOf(theirs, document)).toMatchObject([
        { customerReference: null }
      ]);
    }
  });
});

describe("a sales rule", () => {
  const input: Parameters<typeof sales.createSalesRule>[1] = {
    name: "US ship-to only",
    message: "Ships to the US only",
    severity: "error",
    surfaces: ["quoteLine"],
    conditionAst: {
      kind: "all",
      conditions: [
        { field: "customer.location.countryCode", op: "in", value: ["US"] }
      ]
    }
  };
  async function rule(f: Fixture, family: "sales" | "storage", itemId?: string) {
    const id = `${f.prefix}-${family}`;
    await f.db
      .insertInto("enforcementRule")
      .values({
        id,
        companyId: f.companyId,
        family,
        name: id,
        message: "Blocked",
        severity: "error",
        conditionAst: JSON.stringify({ kind: "all", conditions: [] }),
        surfaces: [family === "sales" ? "quoteLine" : "receipt"],
        targetType: "item",
        createdBy: USER
      } as never)
      .execute();
    if (itemId) {
      await f.db
        .insertInto("enforcementRuleItemAssignment")
        .values({ ruleId: id, itemId, companyId: f.companyId, createdBy: USER })
        .execute();
    }
    return id;
  }
  const stateOf = async (f: Fixture) => ({
    rules: await f.db
      .selectFrom("enforcementRule")
      .select(["id", "name", "active"])
      .where("companyId", "=", f.companyId)
      .orderBy("id")
      .execute(),
    pins: await f.db
      .selectFrom("enforcementRuleItemAssignment")
      .select(["ruleId", "itemId"])
      .where("companyId", "=", f.companyId)
      .execute()
  });

  twoCompanyTest("is not changed, removed or pinned through another company's or a storage rule's id", async ({ ours, theirs, as }) => {
    const storage = await rule(ours, "storage", ours.partId);
    const foreign = await rule(theirs, "sales", theirs.partId);
    const before = [await stateOf(ours), await stateOf(theirs)];
    const ctx = as.employee(SALES);

    for (const ruleId of [storage, foreign]) {
      const itemId = ours.partId;
      for (const result of [
        await sales.updateSalesRule(ctx, { ...input, id: ruleId }),
        await sales.deleteSalesRule(ctx, { id: ruleId }),
        await sales.assignSalesRule(ctx, { ruleId, itemId }),
        await sales.unassignSalesRule(ctx, { ruleId, itemId })
      ]) {
        expect(result.error?.category).toBe("notFound");
      }
    }
    expect([await stateOf(ours), await stateOf(theirs)]).toEqual(before);
  });

  twoCompanyTest("is not pinned to another company's item, nor unpinned from one it does not hold here", async ({ ours, theirs, as }) => {
    const ruleId = await rule(ours, "sales");
    const ctx = as.employee(SALES);

    const pinned = await sales.assignSalesRule(ctx, {
      ruleId,
      itemId: theirs.partId
    });
    const unpinned = await sales.unassignSalesRule(ctx, {
      ruleId,
      itemId: ours.partId
    });

    expect(pinned.error?.category).toBe("notFound");
    expect(unpinned.error?.category).toBe("notFound");
    expect((await stateOf(ours)).pins).toEqual([]);
  });

  // The community edition has no sales rules: every write of the company's
  // own rule reaches the commercial lock, and is refused there.
  twoCompanyTest("is refused with entitlement where the plan has none, and writes nothing", async ({ ours, as }) => {
    const ruleId = await rule(ours, "sales", ours.partId);
    const before = await stateOf(ours);
    const ctx = as.employee(SALES);

    for (const result of [
      await sales.createSalesRule(ctx, input),
      await sales.updateSalesRule(ctx, { ...input, id: ruleId }),
      await sales.deleteSalesRule(ctx, { id: ruleId }),
      await sales.assignSalesRule(ctx, { ruleId, itemId: ours.assemblyId }),
      await sales.unassignSalesRule(ctx, { ruleId, itemId: ours.partId })
    ]) {
      expect(result.error?.category).toBe("entitlement");
    }
    expect(await stateOf(ours)).toEqual(before);
  });
});
