// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Row-level security lets a user reach every company they work in. The API
// hands a service its caller's client scoped to the active company, so a
// write by id cannot reach the user's other company.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { scopedToCompany } from "~/routes/api+/v1+/lib/company-scope.server";
import { COMPANY_TABLES } from "~/routes/api+/v1+/lib/operations.server";

const CUSTOMERS = {
  module: "Sales",
  page: "sales.customers",
  level: "Full"
} as const;

/** A user of `company` and `other`, with every right on customers in both,
 *  and their client scoped to `company`. */
async function userOfBoth(company: Company, other: Company) {
  const { userId, client } = await employeeSession(company, [CUSTOMERS]);
  await withoutTriggers(other.db, async (trx) => {
    const companyId = other.companyId;
    // An employee type's id is unique across companies.
    const employeeTypeId = crypto.randomUUID();
    await trx
      .insertInto("employeeType")
      .values({ id: employeeTypeId, name: userId, companyId })
      .execute();
    await trx
      .insertInto("employee")
      .values({ id: userId, employeeTypeId, companyId, active: true })
      .execute();
    await trx
      .insertInto("userToCompany")
      .values({ userId, companyId, role: "employee" })
      .execute();
    await trx
      .insertInto("permission")
      .values({
        ...CUSTOMERS,
        companyId,
        employeeTypeId,
        createdBy: "system"
      })
      .execute();
  });
  return {
    client,
    scoped: scopedToCompany(client, company.companyId, COMPANY_TABLES)
  };
}

const addCustomer = (f: Company, key: string) =>
  seedBatch(f, (trx) =>
    trx
      .insertInto("customer")
      .values({
        id: `${f.prefix}-customer-${key}`,
        name: `${f.prefix} ${key}`,
        readableId: `CUST-${key}`,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).then((row) => row.id);

const customerNames = (f: Company, ids: string[]) =>
  f.db
    .selectFrom("customer")
    .select(["id", "name"])
    .where("id", "in", ids)
    .where("companyId", "=", f.companyId)
    .orderBy("id")
    .execute();

test("a user scoped to one company cannot update or delete their other company's row by id", async ({
  company,
  otherCompany
}) => {
  const { scoped } = await userOfBoth(company, otherCompany);
  const updated = await addCustomer(otherCompany, "updated");
  const deleted = await addCustomer(otherCompany, "deleted");

  const update = await scoped
    .from("customer")
    .update({ name: "Moved" })
    .eq("id", updated)
    .select("id");
  const remove = await scoped
    .from("customer")
    .delete()
    .eq("id", deleted)
    .select("id");

  expect([update, remove].map(({ data, error }) => ({ data, error }))).toEqual([
    { data: [], error: null },
    { data: [], error: null }
  ]);
  expect(await customerNames(otherCompany, [updated, deleted])).toEqual([
    { id: deleted, name: `${otherCompany.prefix} deleted` },
    { id: updated, name: `${otherCompany.prefix} updated` }
  ]);
});

test("the same user's unscoped client reaches that row, which is what the scope stops", async ({
  company,
  otherCompany
}) => {
  const { client } = await userOfBoth(company, otherCompany);
  const id = await addCustomer(otherCompany, "reached");

  const { data, error } = await client
    .from("customer")
    .update({ name: "Moved" })
    .eq("id", id)
    .select("id");

  expect({ data, error }).toEqual({ data: [{ id }], error: null });
});

test("a scoped user's update of a row of the active company still lands", async ({
  company,
  otherCompany
}) => {
  const { scoped } = await userOfBoth(company, otherCompany);
  const id = await addCustomer(company, "own");

  const { data, error } = await scoped
    .from("customer")
    .update({ name: "Renamed" })
    .eq("id", id)
    .select("id");

  expect({ data, error }).toEqual({ data: [{ id }], error: null });
});
