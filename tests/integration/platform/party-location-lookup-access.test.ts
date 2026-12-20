// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The customer and supplier location pickers read as their caller, so their
// gate is the table's RLS readers (`tableReadGate`): a person RLS shows no rows
// is refused, never served an empty picker. Each caller's client is an API key
// RLS holds to its grant.

import { Permissions } from "@carbon/database/access";
import { keyCaller } from "@tests/helpers/callers";
import { type Company, seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import * as purchasing from "~/modules/purchasing/purchasing.server";
import * as sales from "~/modules/sales/sales.server";

type Ctx = Parameters<typeof sales.getCustomerLocations>[0];

const parties = [
  {
    party: "customer",
    invoices: "invoicing.salesInvoices",
    insert: (trx: Db, company: Company, id: string, addressId: string) =>
      trx
        .insertInto("customerLocation")
        .values({
          id,
          name: "Dock",
          customerId: company.customerId,
          addressId,
          companyId: company.companyId
        })
        .execute(),
    locations: (ctx: Ctx, company: Company) =>
      sales.getCustomerLocations(ctx, { customerId: company.customerId })
  },
  {
    party: "supplier",
    invoices: "invoicing.purchaseInvoices",
    insert: (trx: Db, company: Company, id: string, addressId: string) =>
      trx
        .insertInto("supplierLocation")
        .values({
          id,
          name: "Dock",
          supplierId: company.supplierId,
          addressId,
          companyId: company.companyId
        })
        .execute(),
    locations: (ctx: Ctx, company: Company) =>
      purchasing.getSupplierLocations(ctx, { supplierId: company.supplierId })
  }
] as const;

type Party = (typeof parties)[number];

async function dock(company: Company, { insert }: Party) {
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
    await insert(trx, company, id, address.id);
  });
  return id;
}

test.for(parties)(
  "an invoices viewer reads a $party's locations",
  async (party, { as, company }) => {
    const locationId = await dock(company, party);

    const read = await party.locations(
      as.apiKey(
        { [party.invoices]: ["view"] },
        { caller: await keyCaller(company, { [party.invoices]: "View" }) }
      ),
      company
    );
    expect(read.isOk() && read.value.map((location) => location.id)).toEqual([
      locationId
    ]);
  }
);

// Receipts reads customers and suppliers, but RLS shows it no locations of either.
test.for(parties)(
  "a Receipts viewer is refused a $party's locations, not shown none",
  async (party, { as, company }) => {
    await dock(company, party);

    expect(
      await party.locations(
        as.apiKey(
          { "inventory.receipts": ["view"] },
          {
            caller: await keyCaller(
              company,
              Permissions.Inventory.Receipts.View
            )
          }
        ),
        company
      )
    ).toBeRefused({ category: "forbidden", status: 403 });
  }
);
