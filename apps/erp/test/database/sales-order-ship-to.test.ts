// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The sales order PDF prints its Ship To from the `salesOrderLocations` view:
// the drop-ship location when the order drop-ships, and nothing otherwise.
// Runs against the local database; skipped without one.

import { type Company, seed, USER } from "./fixtures/company";
import { expect, test } from "./test";

/** Two sites of the fixture's customer, one order per drop-ship setting
 *  whose header names the yard and whose shipment names the job site, and a
 *  drop-ship order whose shipment names no site. */
async function shipToFixture(company: Company) {
  const ids = {
    yard: `${company.prefix}-yard`,
    jobSite: `${company.prefix}-job-site`,
    plain: `${company.prefix}-so-plain`,
    dropShip: `${company.prefix}-so-drop`,
    dropShipNoSite: `${company.prefix}-so-drop-no-site`
  };
  await seed(company, async (trx) => {
    const addresses = await trx
      .insertInto("address")
      .values([
        {
          addressLine1: "10 Yard Rd",
          city: "Springfield",
          postalCode: "11111",
          companyId: company.companyId
        },
        {
          addressLine1: "20 Site Ave",
          city: "Shelbyville",
          postalCode: "22222",
          companyId: company.companyId
        }
      ])
      .returning("id")
      .execute();
    await trx
      .insertInto("customerLocation")
      .values([
        {
          id: ids.yard,
          name: "Yard",
          customerId: company.customerId,
          addressId: addresses[0]!.id,
          companyId: company.companyId
        },
        {
          id: ids.jobSite,
          name: "Job site",
          customerId: company.customerId,
          addressId: addresses[1]!.id,
          companyId: company.companyId
        }
      ])
      .execute();
    for (const [id, dropShipment, shipToId] of [
      [ids.plain, false, ids.jobSite],
      [ids.dropShip, true, ids.jobSite],
      [ids.dropShipNoSite, true, null]
    ] as const) {
      await trx
        .insertInto("salesOrder")
        .values({
          id,
          salesOrderId: id.toUpperCase(),
          customerId: company.customerId,
          customerLocationId: ids.yard,
          status: "Draft",
          currencyCode: "USD",
          exchangeRate: 1,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesOrderShipment")
        .values({
          id,
          dropShipment,
          customerId: company.customerId,
          customerLocationId: shipToId,
          companyId: company.companyId
        })
        .onConflict((oc) =>
          oc.column("id").doUpdateSet({
            dropShipment,
            customerId: company.customerId,
            customerLocationId: shipToId
          })
        )
        .execute();
    }
  });
  return ids;
}

test("only a drop-shipped order has a Ship To, and never the header's location", async ({
  company,
  db
}) => {
  const ids = await shipToFixture(company);
  const rows = await db
    .selectFrom("salesOrderLocations")
    .select([
      "id",
      "shipToAddressLine1",
      "shipToCity",
      "shipToPostalCode",
      "shipToCustomerName"
    ])
    .where("id", "in", [ids.plain, ids.dropShip, ids.dropShipNoSite])
    .orderBy("id")
    .execute();
  const customer = await db
    .selectFrom("customer")
    .select("name")
    .where("id", "=", company.customerId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  expect(rows).toEqual([
    {
      id: ids.dropShip,
      shipToAddressLine1: "20 Site Ave",
      shipToCity: "Shelbyville",
      shipToPostalCode: "22222",
      shipToCustomerName: customer.name
    },
    {
      id: ids.dropShipNoSite,
      shipToAddressLine1: null,
      shipToCity: null,
      shipToPostalCode: null,
      shipToCustomerName: null
    },
    {
      id: ids.plain,
      shipToAddressLine1: null,
      shipToCity: null,
      shipToPostalCode: null,
      shipToCustomerName: null
    }
  ]);
});
