// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The supplier pickers read as their caller, so their gate is the table's
// RLS readers (`tableReadGate`): a person RLS shows no rows is refused, never
// served an empty picker. Each caller's client is an API key RLS holds to
// its grant.

import { keyCaller } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import * as purchasing from "~/modules/purchasing/purchasing.server";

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
      .insertInto("supplierLocation")
      .values({
        id,
        name: "Dock",
        supplierId: company.supplierId,
        addressId: address.id,
        companyId: company.companyId
      })
      .execute();
  });
  return id;
}

test("a Purchase Invoices viewer reads a supplier's locations", async ({
  as,
  company
}) => {
  const locationId = await dock(company);

  const read = await purchasing.getSupplierLocations(
    as.apiKey(
      { "invoicing.purchaseInvoices": ["view"] },
      {
        caller: await keyCaller(company, {
          "invoicing.purchaseInvoices": "View"
        })
      }
    ),
    { supplierId: company.supplierId }
  );
  expect(read.isOk() && read.value.map((location) => location.id)).toEqual([
    locationId
  ]);
});

// Receipts reads suppliers, but RLS shows it no supplier locations.
test("a Receipts viewer is refused a supplier's locations, not shown none", async ({
  as,
  company
}) => {
  await dock(company);

  expect(
    await purchasing.getSupplierLocations(
      as.apiKey(
        { "inventory.receipts": ["view"] },
        { caller: await keyCaller(company, { "inventory.receipts": "View" }) }
      ),
      { supplierId: company.supplierId }
    )
  ).toBeRefused({ category: "forbidden", status: 403 });
});
