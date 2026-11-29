// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A workflow's Lookup step, run through PostgREST. The client is the service
// role, so the search's own company filter is what keeps another's rows out.
import type { KyselyDatabase } from "@carbon/database/client";
import {
  entityValue,
  MAX_LIST_ITEMS,
  nullValue,
  primitiveValue,
  type RuntimeValue,
  type SearchCriterion
} from "@carbon/ee/workflows";
import { type Insertable, sql } from "kysely";
import { expect } from "vitest";
import { runSearch } from "@packages/jobs/src/workflows/actions/search";
import { type Fixture, seed, USER } from "../fixtures/always-post";
import { type TwoCompanies, twoCompanyTest } from "../two-companies";

type Order = Partial<Insertable<KyselyDatabase["purchaseOrder"]>>;

const orderId = (f: Fixture, name: string) => `${f.prefix}-${name}`;

async function orders(f: Fixture, rows: Record<string, Order>) {
  await seed(f, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("purchaseOrder")
      .values(
        Object.entries(rows).map(([name, row]) => ({
          id: orderId(f, name),
          purchaseOrderId: orderId(f, name),
          supplierId: f.supplierId,
          supplierInteractionId: `${f.prefix}-interaction`,
          companyId: f.companyId,
          createdBy: USER,
          ...row
        }))
      )
      .execute();
  });
}

function search(
  t: TwoCompanies,
  criteria: SearchCriterion[] = [],
  {
    entity = "purchaseOrder",
    returns = "list"
  }: { entity?: string; returns?: "one" | "list" } = {}
) {
  return runSearch({
    client: t.client,
    companyId: t.ours.companyId,
    entity,
    returns,
    criteria
  });
}

/** The names of the orders found, newest first. */
async function found(t: TwoCompanies, criteria: SearchCriterion[] = []) {
  const outcome = await search(t, criteria);
  if (!outcome.ok || outcome.value.kind !== "list") {
    throw new Error(`Expected a list: ${JSON.stringify(outcome)}`);
  }
  return outcome.value.items.map((item) =>
    item.kind === "entity" ? item.id.slice(t.ours.prefix.length + 1) : item
  );
}

const criterion = (
  field: string,
  operator: SearchCriterion["operator"],
  value: RuntimeValue
): SearchCriterion => ({ field, operator, value });

const text = (value: string) => primitiveValue("string", value);
const number = (value: number) => primitiveValue("number", value);

/** Three orders in each company, the same but for the company. */
async function sameOrders(t: TwoCompanies) {
  for (const f of [t.ours, t.theirs]) {
    await orders(f, {
      acme: {
        supplierReference: "ACME-1",
        exchangeRate: 1.5,
        orderDate: "2026-01-10",
        createdAt: "2026-01-01T00:00:00Z"
      },
      beta: {
        supplierReference: "beta acme",
        exchangeRate: 2,
        orderDate: "2026-02-10",
        createdAt: "2026-01-03T00:00:00Z"
      },
      blank: {
        supplierReference: null,
        exchangeRate: 3,
        orderDate: null,
        createdAt: "2026-01-02T00:00:00Z"
      }
    });
  }
}

twoCompanyTest(
  "a search finds our company's records only, newest first",
  async (t) => {
    await sameOrders(t);
    expect(await found(t)).toEqual(["beta", "blank", "acme"]);
  }
);

twoCompanyTest("each operator finds what it says", async (t) => {
  await sameOrders(t);
  const reference = "supplierReference";
  const cases: [SearchCriterion, string[]][] = [
    [criterion(reference, "eq", text("ACME-1")), ["acme"]],
    // eq and neq mind the case; the three below do not.
    [criterion(reference, "eq", text("acme-1")), []],
    [criterion(reference, "contains", text("acme")), ["beta", "acme"]],
    [criterion(reference, "startsWith", text("acme")), ["acme"]],
    [criterion(reference, "endsWith", text("ACME")), ["beta"]],
    [criterion(reference, "eq", nullValue()), ["blank"]],
    [criterion(reference, "neq", nullValue()), ["beta", "acme"]],
    [criterion("exchangeRate", "neq", number(2)), ["blank", "acme"]],
    [criterion("exchangeRate", "gt", number(2)), ["blank"]],
    [criterion("exchangeRate", "gte", number(2)), ["beta", "blank"]],
    [criterion("exchangeRate", "lt", number(2)), ["acme"]],
    [criterion("exchangeRate", "lte", number(2)), ["beta", "acme"]],
    // Nothing is never ordered against a date.
    [criterion("orderDate", "gt", nullValue()), []],
    [
      criterion("supplierId", "eq", entityValue("supplier", t.ours.supplierId)),
      ["beta", "blank", "acme"]
    ],
    [
      criterion(
        "supplierId",
        "eq",
        entityValue("supplier", t.theirs.supplierId)
      ),
      []
    ]
  ];
  for (const [rule, names] of cases) {
    expect(await found(t, [rule]), JSON.stringify(rule)).toEqual(names);
  }
});

twoCompanyTest("every criterion must hold", async (t) => {
  await sameOrders(t);
  expect(
    await found(t, [
      criterion("supplierReference", "contains", text("acme")),
      criterion("exchangeRate", "gt", number(1.5))
    ])
  ).toEqual(["beta"]);
});

twoCompanyTest(
  "a search for one answers the newest, with the catalog's columns only, and counts the rest",
  async (t) => {
    await sameOrders(t);
    const outcome = await search(t, [], { returns: "one" });
    expect(outcome).toMatchObject({
      ok: true,
      value: {
        kind: "entity",
        of: "purchaseOrder",
        id: orderId(t.ours, "beta"),
        row: { id: orderId(t.ours, "beta"), supplierReference: "beta acme" }
      },
      matched: 1,
      dropped: 2
    });
    // The row is kept with the run for 30 days: nothing undeclared rides along.
    if (!outcome.ok || outcome.value.kind !== "entity") throw new Error();
    expect(Object.keys(outcome.value.row ?? {})).not.toContain("companyId");
    expect(Object.keys(outcome.value.row ?? {})).not.toContain("customFields");
  }
);

twoCompanyTest(
  "a search that matches nothing answers nothing, not a failure",
  async (t) => {
    await orders(t.theirs, { acme: { supplierReference: "ACME-1" } });
    expect(await search(t, [], { returns: "one" })).toEqual({
      ok: true,
      value: nullValue(),
      matched: 0,
      dropped: 0
    });
    expect(await search(t)).toEqual({
      ok: true,
      value: {
        kind: "list",
        of: { kind: "entity", of: "purchaseOrder" },
        items: []
      },
      matched: 0,
      dropped: 0
    });
  }
);

twoCompanyTest("a list is capped, and says some were left out", async (t) => {
  await orders(
    t.ours,
    Object.fromEntries(
      Array.from({ length: MAX_LIST_ITEMS + 3 }, (_, i) => [`n${i}`, {}])
    )
  );
  expect(await search(t)).toMatchObject({
    ok: true,
    matched: MAX_LIST_ITEMS,
    dropped: 1
  });
});

/** A person in both companies, and one in theirs only. */
async function people(t: TwoCompanies) {
  const person = (f: Fixture, name: string) => ({
    id: `${f.prefix}-${name}`,
    email: `${f.prefix}-${name}@example.com`,
    firstName: "Ada",
    lastName: name
  });
  const both = person(t.ours, "both");
  const elsewhere = person(t.theirs, "elsewhere");
  await seed(t.ours, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx.insertInto("user").values([both, elsewhere]).execute();
    await trx
      .insertInto("userToCompany")
      .values([
        { userId: both.id, companyId: t.ours.companyId, role: "employee" },
        { userId: both.id, companyId: t.theirs.companyId, role: "employee" },
        { userId: elsewhere.id, companyId: t.theirs.companyId, role: "employee" }
      ])
      .execute();
  });
  return { both, elsewhere };
}

twoCompanyTest(
  "a search of users finds the company's, without their memberships",
  async (t) => {
    const { both, elsewhere } = await people(t);
    const byEmail = (email: string) =>
      search(t, [criterion("email", "eq", text(email))], { entity: "user" });

    const ours = await byEmail(both.email);
    expect(ours).toMatchObject({ ok: true, matched: 1, dropped: 0 });
    if (!ours.ok || ours.value.kind !== "list") throw new Error();
    const [item] = ours.value.items;
    if (item?.kind !== "entity") throw new Error();
    expect(item).toMatchObject({ id: both.id, row: { email: both.email } });
    expect(Object.keys(item.row ?? {})).not.toContain("userToCompany");

    expect(await byEmail(elsewhere.email)).toMatchObject({
      ok: true,
      matched: 0
    });
  }
);
