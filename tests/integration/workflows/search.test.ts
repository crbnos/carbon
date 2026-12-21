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
import { runSearch } from "@packages/jobs/src/workflows/actions/search";
import { type TwoCompanies } from "@tests/helpers/callers";
import { type Company, seed, USER, seedBatch } from "@tests/helpers/company";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { type Insertable, sql } from "kysely";
import {
  getWorkflowRecordOptions,
  getWorkflowRunRecordNames
} from "~/modules/workflows/workflows.service";

type Order = Partial<Insertable<KyselyDatabase["purchaseOrder"]>>;

const orderId = (company: Company, name: string) => `${company.prefix}-${name}`;

async function orders(company: Company, rows: Record<string, Order>) {
  await seed(company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("purchaseOrder")
      .values(
        Object.entries(rows).map(([name, row]) => ({
          id: orderId(company, name),
          purchaseOrderId: orderId(company, name),
          supplierId: company.supplierId,
          supplierInteractionId: `${company.prefix}-interaction`,
          companyId: company.companyId,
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
    companyId: t.company.companyId,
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
    item.kind === "entity" ? item.id.slice(t.company.prefix.length + 1) : item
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
  for (const f of [t.company, t.otherCompany]) {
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

test("a search finds our company's records only, newest first", async ({
  companies
}) => {
  await sameOrders(companies);
  expect(await found(companies)).toEqual(["beta", "blank", "acme"]);
});

// A saved choice can fall off the recent page or outside the current search.
test("the picker finds older numbers literally and keeps a saved choice once", async ({
  client,
  company,
  otherCompany
}) => {
  const number = "PO-(A,1)%_";
  const old = {
    purchaseOrderId: number,
    createdAt: "2025-01-01T00:00:00Z"
  };
  await orders(company, {
    ...Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [
        `recent-${i}`,
        { createdAt: "2026-01-01T00:00:00Z" }
      ])
    ),
    old,
    similar: { purchaseOrderId: "PO-(A,1)123" }
  });
  await orders(otherCompany, { old });

  const options = (q: string, selected?: string) =>
    getWorkflowRecordOptions(client, company.companyId, "purchaseOrder", {
      q,
      selected
    });
  const value = orderId(company, "old");
  const choice = { value, label: number };
  const recent = await options("");
  expect(recent.data).toHaveLength(50);
  expect(recent.data).not.toContainEqual(choice);
  expect((await options("", value)).data).toContainEqual(choice);
  expect((await options("(a,1)%_", value)).data).toEqual([choice]);
  expect((await options("(a,1)%_", orderId(otherCompany, "old"))).data).toEqual(
    [choice]
  );
});

// A saved selection must not reveal an order the editor cannot see.
test("a workflow editor needs access to purchase orders to see them in the picker", async ({
  company
}) => {
  await orders(company, { hidden: { purchaseOrderId: "PO-31" } });
  const { client } = await employeeSession(company, [
    { module: "Workflows", page: "workflows.workflows", level: "Edit" }
  ]);
  expect(
    await getWorkflowRecordOptions(client, company.companyId, "purchaseOrder", {
      q: "PO-31",
      selected: orderId(company, "hidden")
    })
  ).toEqual({ data: [], error: null });
});

// A run must display the same number as the picker without naming foreign rows.
test("run names use the purchase order number visible in the company", async ({
  client,
  company,
  otherCompany
}) => {
  await orders(company, { ours: { purchaseOrderId: "PO-21" } });
  await orders(otherCompany, { theirs: { purchaseOrderId: "PO-22" } });
  const id = orderId(company, "ours");
  const names = await getWorkflowRunRecordNames(client, company.companyId, [
    { table: "purchaseOrder", id },
    { table: "purchaseOrder", id: orderId(otherCompany, "theirs") }
  ]);
  expect(names).toEqual({ [`purchaseOrder:${id}`]: "PO-21" });
});

test("each operator finds what it says", async ({
  companies,
  company,
  otherCompany
}) => {
  await sameOrders(companies);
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
      criterion(
        "supplierId",
        "eq",
        entityValue("supplier", company.supplierId)
      ),
      ["beta", "blank", "acme"]
    ],
    [
      criterion(
        "supplierId",
        "eq",
        entityValue("supplier", otherCompany.supplierId)
      ),
      []
    ]
  ];
  for (const [rule, names] of cases) {
    expect(await found(companies, [rule]), JSON.stringify(rule)).toEqual(names);
  }
});

test("every criterion must hold", async ({ companies }) => {
  await sameOrders(companies);
  expect(
    await found(companies, [
      criterion("supplierReference", "contains", text("acme")),
      criterion("exchangeRate", "gt", number(1.5))
    ])
  ).toEqual(["beta"]);
});

test("a search for one answers the newest, with the catalog's columns only, and counts the rest", async ({
  companies,
  company
}) => {
  await sameOrders(companies);
  const outcome = await search(companies, [], { returns: "one" });
  expect(outcome).toMatchObject({
    ok: true,
    value: {
      kind: "entity",
      of: "purchaseOrder",
      id: orderId(company, "beta"),
      row: {
        id: orderId(company, "beta"),
        supplierReference: "beta acme"
      }
    },
    matched: 1,
    dropped: 2
  });
  // The row is kept with the run for 30 days: nothing undeclared rides along.
  if (!outcome.ok || outcome.value.kind !== "entity") throw new Error();
  expect(Object.keys(outcome.value.row ?? {})).not.toContain("companyId");
  expect(Object.keys(outcome.value.row ?? {})).not.toContain("customFields");
});

test("a search that matches nothing answers nothing, not a failure", async ({
  companies,
  otherCompany
}) => {
  await orders(otherCompany, { acme: { supplierReference: "ACME-1" } });
  expect(await search(companies, [], { returns: "one" })).toEqual({
    ok: true,
    value: nullValue(),
    matched: 0,
    dropped: 0
  });
  expect(await search(companies)).toEqual({
    ok: true,
    value: {
      kind: "list",
      of: { kind: "entity", of: "purchaseOrder" },
      items: []
    },
    matched: 0,
    dropped: 0
  });
});

test("a list is capped, and says some were left out", async ({
  companies,
  company
}) => {
  await orders(
    company,
    Object.fromEntries(
      Array.from({ length: MAX_LIST_ITEMS + 3 }, (_, i) => [`n${i}`, {}])
    )
  );
  expect(await search(companies)).toMatchObject({
    ok: true,
    matched: MAX_LIST_ITEMS,
    dropped: 1
  });
});

/** A person in both companies, and one in theirs only. */
async function people(t: TwoCompanies) {
  const person = (company: Company, name: string) => ({
    id: `${company.prefix}-${name}`,
    email: `${company.prefix}-${name}@example.com`,
    firstName: "Ada",
    lastName: name
  });
  const both = person(t.company, "both");
  const elsewhere = person(t.otherCompany, "elsewhere");
  await seedBatch(t.company, async (trx) => {
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx.insertInto("user").values([both, elsewhere]).execute();
    await trx
      .insertInto("userToCompany")
      .values([
        { userId: both.id, companyId: t.company.companyId, role: "employee" },
        {
          userId: both.id,
          companyId: t.otherCompany.companyId,
          role: "employee"
        },
        {
          userId: elsewhere.id,
          companyId: t.otherCompany.companyId,
          role: "employee"
        }
      ])
      .execute();
  });
  return { both, elsewhere };
}

test("a search of users finds the company's, without their memberships", async ({
  companies
}) => {
  const { both, elsewhere } = await people(companies);
  const byEmail = (email: string) =>
    search(companies, [criterion("email", "eq", text(email))], {
      entity: "user"
    });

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
});
