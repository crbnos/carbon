// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The customer pickers read as their caller, so their gate is the table's
// RLS readers (`tableReadGate`): a person RLS shows no rows is refused, never
// served an empty picker. Each caller's client is an API key RLS holds to
// its grant.

import { keyCaller } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import * as sales from "~/modules/sales/sales.server";

async function dock(company: Company) {
  const id = `${company.prefix}-dock`;
  await seedBatch(company, async (trx) => {
    const address = await trx
      .insertInto("address")
      .values({
        addressLine1: "1 Dock Rd",
        city: "Springfield",
        companyId: company.companyId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("customerLocation")
      .values({
        id,
        name: "Dock",
        customerId: company.customerId,
        addressId: address.id,
        companyId: company.companyId
      })
      .execute();
  });
  return id;
}

test("a Sales Invoices viewer reads a customer's locations", async ({
  as,
  company
}) => {
  const locationId = await dock(company);

  const read = await sales.getCustomerLocations(
    as.apiKey(
      { "invoicing.salesInvoices": ["view"] },
      {
        caller: await keyCaller(company, { "invoicing.salesInvoices": "View" })
      }
    ),
    { customerId: company.customerId }
  );
  expect(read.isOk() && read.value.map((location) => location.id)).toEqual([
    locationId
  ]);
});

// Receipts reads customers, but RLS shows it no customer locations.
test("a Receipts viewer is refused a customer's locations, not shown none", async ({
  as,
  company
}) => {
  await dock(company);

  expect(
    await sales.getCustomerLocations(
      as.apiKey(
        { "inventory.receipts": ["view"] },
        { caller: await keyCaller(company, { "inventory.receipts": "View" }) }
      ),
      { customerId: company.customerId }
    )
  ).toBeRefused({ category: "forbidden", status: 403 });
});
