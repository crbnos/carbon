// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A
// quote, order or return order takes references to its own company's records
// only, as a sales rule takes its own items.

import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as sales from "~/modules/sales/sales.server";

const SALES = { sales: "all" } as const;

/** One Draft of each document, and one of each record they can name. */
async function documents(company: Company) {
  const id = (key: string) => `${company.prefix}-${key}`;
  await seed(company, async (trx) => {
    const document = {
      customerId: company.customerId,
      currencyCode: "USD",
      companyId: company.companyId,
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
        orderDate: company.today
      })
      .execute();
    await trx
      .insertInto("contact")
      .values({
        id: id("person"),
        firstName: "Ada",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("address")
      .values({ id: id("address"), companyId: company.companyId })
      .execute();
    await trx
      .insertInto("customerLocation")
      .values({
        id: id("customer-location"),
        customerId: company.customerId,
        addressId: id("address"),
        name: "Plant",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("customerContact")
      .values({
        id: id("contact"),
        customerId: company.customerId,
        contactId: id("person"),
        companyId: company.companyId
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
      .values({
        id: id("employee-type"),
        name: "Test",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("employee")
      .values({
        id: id("employee"),
        employeeTypeId: id("employee-type"),
        companyId: company.companyId,
        active: true
      })
      .execute();
  });
  return {
    quote: id("quote"),
    order: id("order"),
    return: id("return"),
    records: {
      customer: company.customerId,
      order: id("order"),
      contact: id("contact"),
      customerLocation: id("customer-location"),
      location: company.locationId,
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

const rowsOf = async (
  company: Company,
  document: "quote" | "order" | "return"
) =>
  (
    await company.db
      .selectFrom(TABLES[document])
      .selectAll()
      .where("companyId", "=", company.companyId)
      .execute()
  ).map(
    ({ updatedAt: _, updatedBy: __, ...row }) => row as Record<string, unknown>
  );

describe("a sales document's field", () => {
  test("names its own company's record, never another's", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await documents(company);
    const their = await documents(otherCompany);
    const ctx = as.employee(SALES);

    for (const [document, field, record] of FIELDS) {
      const foreign = await set(
        ctx,
        document,
        [our[document]],
        field,
        their.records[record]
      );
      expect(foreign, `${document} ${field}`).toBeRefused({
        category: "notFound"
      });
    }
    for (const [document, field, record] of FIELDS) {
      const own = await set(
        ctx,
        document,
        [our[document]],
        field,
        our.records[record]
      );
      expect(own, `${document} ${field}`).toBeOk();
      expect((await rowsOf(company, document))[0]![field]).toBe(
        our.records[record]
      );
    }
  });

  // The customer key is composite, so the database refuses the customer; the
  // read before it never copies the other company's currency.
  test("takes no other company's customer, nor its currency", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await documents(company);
    await seedBatch(otherCompany, (trx) =>
      trx
        .updateTable("customer")
        .set({ currencyCode: "EUR" })
        .where("id", "=", otherCompany.customerId)
        .execute()
    );
    const before = await rowsOf(company, "quote");

    const result = await set(
      as.employee(SALES),
      "quote",
      [our.quote],
      "customerId",
      otherCompany.customerId
    );

    expect(result).toBeRefused({ category: "notFound" });
    expect(await rowsOf(company, "quote")).toEqual(before);
  });

  test("requires a customer", async ({ as, company }) => {
    const our = await documents(company);
    const ctx = as.employee(SALES);

    for (const document of ["quote", "order", "return"] as const) {
      const before = await rowsOf(company, document);
      for (const value of [null, ""]) {
        const result = await set(
          ctx,
          document,
          [our[document]],
          "customerId",
          value
        );
        expect(result, document).toBeRefused({ category: "validation" });
      }
      expect(await rowsOf(company, document)).toEqual(before);
    }
  });

  test("answers the documents it reached, and is refused when it reaches none", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await documents(company);
    const their = await documents(otherCompany);
    const ctx = as.employee(SALES);

    for (const document of ["quote", "order", "return"] as const) {
      const both = await set(
        ctx,
        document,
        [our[document], their[document]],
        "customerReference",
        "PO-1"
      );
      expect(both).toBeOk({ ids: [our[document]] });
      const none = await set(
        ctx,
        document,
        [their[document]],
        "customerReference",
        "PO-1"
      );
      expect(none).toBeRefused({ category: "notFound" });
      expect(await rowsOf(otherCompany, document)).toMatchObject([
        { customerReference: null }
      ]);
    }
  });
});

function draftTerms(c: Company, id: string) {
  return {
    id,
    customerId: c.customerId,
    companyId: c.companyId,
    createdBy: USER,
    currencyCode: "USD",
    startDate: c.today,
    customerReference: "Original",
    customFields: JSON.stringify({ color: "blue" })
  };
}

function draftContract(c: Company, id: string) {
  return {
    ...draftTerms(c, id),
    customerContractId: "CON-1",
    name: "Support",
    closeDate: c.today
  };
}

test("contract terms merge custom fields while a direct API write replaces them", async ({
  as,
  company,
  client,
  db
}) => {
  const id = `${company.prefix}-contract`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("customerContract")
      .values(draftContract(company, id))
      .execute()
  );
  const edit = await sales.updateContractTerms(as.employee(SALES), {
    id,
    customerId: company.customerId,
    name: "Support",
    currencyCode: "USD",
    startDate: company.today,
    closeDate: company.today,
    duration: "open",
    renewal: "End",
    renewalUplift: 0,
    billingFrequency: "Month",
    billingAlignment: "Calendar",
    billingTiming: "Advance",
    customFields: { active: false }
  });
  expect(edit).toBeOk();
  const read = () =>
    db
      .selectFrom("customerContract")
      .select("customFields")
      .where("id", "=", id)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
  expect((await read()).customFields).toEqual({ color: "blue", active: false });

  const replace = await client
    .from("customerContract")
    .update({ customFields: { source: "API" } })
    .eq("id", id)
    .eq("companyId", company.companyId);
  expect(replace.error).toBeNull();
  expect((await read()).customFields).toEqual({ source: "API" });
});

for (const table of ["customerContract", "rentalAgreement"] as const) {
  test(`editing one ${table} term keeps a concurrent custom field edit and skips a matching id in another company`, async ({
    as,
    company,
    otherCompany,
    db,
    connect
  }) => {
    const id = `${company.prefix}-terms`;
    await seedBatch(company, async (trx) => {
      const companies = [company, otherCompany];
      if (table === "customerContract") {
        await trx
          .insertInto("customerContract")
          .values(companies.map((c) => draftContract(c, id)))
          .execute();
      } else {
        await trx
          .insertInto("rentalAgreement")
          .values(
            companies.map((c) => ({
              ...draftTerms(c, id),
              rentalAgreementId: "RA-1",
              locationId: c.locationId,
              discountRate: 0,
              billingCycle: "Calendar Month" as const
            }))
          )
          .execute();
      }
    });

    const ctx = as.employee(SALES);
    const holder = await connect();
    const { edit } = await holder.transaction().execute(async (trx) => {
      // The form reads blue, then its UPDATE waits for red to commit.
      await trx
        .updateTable(table)
        .set({ customFields: JSON.stringify({ color: "red" }) })
        .where("id", "=", id)
        .where("companyId", "=", company.companyId)
        .returning("id")
        .executeTakeFirstOrThrow();
      const input = {
        id,
        field: "customerReference",
        value: "Changed"
      } as const;
      let settled = false;
      const edit = (
        table === "customerContract"
          ? sales.setContractTerm(ctx, input)
          : sales.setRentalAgreementTerm(ctx, input)
      ).finally(() => {
        settled = true;
      });
      await waitUntilAnyBlockedBy(db, await backendPid(trx), () => settled);
      return { edit };
    });
    expect(await edit).toBeOk();
    const read = (c: Company) =>
      db
        .selectFrom(table)
        .select(["customerReference", "customFields"])
        .where("id", "=", id)
        .where("companyId", "=", c.companyId)
        .executeTakeFirstOrThrow();
    expect(await Promise.all([read(company), read(otherCompany)])).toEqual([
      { customerReference: "Changed", customFields: { color: "red" } },
      { customerReference: "Original", customFields: { color: "blue" } }
    ]);
  });
}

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
  async function rule(
    company: Company,
    family: "sales" | "storage",
    itemId?: string
  ) {
    const id = `${company.prefix}-${family}`;
    await company.db
      .insertInto("enforcementRule")
      .values({
        id,
        companyId: company.companyId,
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
      await company.db
        .insertInto("enforcementRuleItemAssignment")
        .values({
          ruleId: id,
          itemId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    return id;
  }
  const stateOf = async (company: Company) => ({
    rules: await company.db
      .selectFrom("enforcementRule")
      .select(["id", "name", "active"])
      .where("companyId", "=", company.companyId)
      .orderBy("id")
      .execute(),
    pins: await company.db
      .selectFrom("enforcementRuleItemAssignment")
      .select(["ruleId", "itemId"])
      .where("companyId", "=", company.companyId)
      .execute()
  });

  test("is not changed, removed or pinned through another company's or a storage rule's id", async ({
    as,
    company,
    otherCompany
  }) => {
    const storage = await rule(company, "storage", company.partId);
    const foreign = await rule(otherCompany, "sales", otherCompany.partId);
    const before = [await stateOf(company), await stateOf(otherCompany)];
    const ctx = as.employee(SALES);

    for (const ruleId of [storage, foreign]) {
      const itemId = company.partId;
      for (const result of [
        await sales.updateSalesRule(ctx, { ...input, id: ruleId }),
        await sales.deleteSalesRule(ctx, { id: ruleId }),
        await sales.assignSalesRule(ctx, { ruleId, itemId }),
        await sales.unassignSalesRule(ctx, { ruleId, itemId })
      ]) {
        expect(result).toBeRefused({ category: "notFound" });
      }
    }
    expect([await stateOf(company), await stateOf(otherCompany)]).toEqual(
      before
    );
  });

  test("is not pinned to another company's item, nor unpinned from one it does not hold here", async ({
    as,
    company,
    otherCompany
  }) => {
    const ruleId = await rule(company, "sales");
    const ctx = as.employee(SALES);

    const pinned = await sales.assignSalesRule(ctx, {
      ruleId,
      itemId: otherCompany.partId
    });
    const unpinned = await sales.unassignSalesRule(ctx, {
      ruleId,
      itemId: company.partId
    });

    expect(pinned).toBeRefused({ category: "notFound" });
    expect(unpinned).toBeRefused({ category: "notFound" });
    expect((await stateOf(company)).pins).toEqual([]);
  });

  // The community edition has no sales rules: every write of the company's
  // own rule reaches the commercial lock, and is refused there.
  test("is refused with entitlement where the plan has none, and writes nothing", async ({
    as,
    company
  }) => {
    const ruleId = await rule(company, "sales", company.partId);
    const before = await stateOf(company);
    const ctx = as.employee(SALES);

    for (const result of [
      await sales.createSalesRule(ctx, input),
      await sales.updateSalesRule(ctx, { ...input, id: ruleId }),
      await sales.deleteSalesRule(ctx, { id: ruleId }),
      await sales.assignSalesRule(ctx, { ruleId, itemId: company.assemblyId }),
      await sales.unassignSalesRule(ctx, { ruleId, itemId: company.partId })
    ]) {
      expect(result).toBeRefused({ category: "entitlement" });
    }
    expect(await stateOf(company)).toEqual(before);
  });
});
