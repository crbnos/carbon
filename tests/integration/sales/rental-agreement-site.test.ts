// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Rental Site of an agreement: an Active agreement may change it through
// `setRentalAgreementTerm` (its other terms stay locked), the new site is the
// bill-to and ship-to of every invoice drafted after, and a site of another customer is
// refused on insert, on a Draft and on an Active agreement alike. The
// customer PO follows the same rule: every invoice drafted copies it.
//
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { seedBatch } from "@tests/helpers/company";
import { createRental } from "@tests/helpers/rental";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import * as sales from "~/modules/sales/sales.server";
import {
  draftEarlyRentalInvoice,
  previewEarlyRentalInvoice,
  insertRentalAgreement,
  updateRentalAgreement
} from "~/modules/sales/sales.service";

type RentalFixture = Awaited<ReturnType<typeof createRental>>;

/** Two sites of the fixture's customer and one of a second customer of the
 *  same company. */
async function addSites(f: RentalFixture) {
  const otherCustomerId = `${f.companyId}-customer-2`;
  await f.db
    .insertInto("customer")
    .values({
      id: otherCustomerId,
      readableId: "CUS-OTHER",
      name: otherCustomerId,
      companyId: f.companyId
    })
    .execute();
  const addresses = await f.db
    .insertInto("address")
    .values([
      { addressLine1: "2 Yard Rd", companyId: f.companyId },
      { addressLine1: "3 Other St", companyId: f.companyId },
      { addressLine1: "4 South Rd", companyId: f.companyId }
    ])
    .returning("id")
    .execute();
  const sites = await f.db
    .insertInto("customerLocation")
    .values([
      {
        name: "North site",
        customerId: f.customerId,
        addressId: addresses[0]!.id,
        companyId: f.companyId
      },
      {
        name: "Other customer's site",
        customerId: otherCustomerId,
        addressId: addresses[1]!.id,
        companyId: f.companyId
      },
      {
        name: "South site",
        customerId: f.customerId,
        addressId: addresses[2]!.id,
        companyId: f.companyId
      }
    ])
    .returning("id")
    .execute();
  return {
    ownSite: sites[0]!.id,
    otherSite: sites[1]!.id,
    secondSite: sites[2]!.id
  };
}

async function agreementSite(db: Kysely<KyselyDatabase>, f: RentalFixture) {
  const row = await db
    .selectFrom("rentalAgreement")
    .select("customerLocationId")
    .where("id", "=", f.agreementId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return row.customerLocationId;
}

/** A system context for the fixture's company, as a route's `api` runs. */
async function contextOf(
  f: RentalFixture,
  client: Parameters<typeof operationContext>[1]
) {
  const company = await f.db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return operationContext(
    { db: f.db, companyId: f.companyId, groupId: company.companyGroupId ?? "" },
    client,
    "system"
  );
}

async function draftInvoice(f: RentalFixture) {
  const args = {
    companyId: f.companyId,
    userId: "system",
    today: "2026-10-05",
    rentalAgreementId: f.agreementId,
    periods: 1
  };
  // The preview's first period, as the Invoice dialog sends it.
  const { firstPeriodStart } = await previewEarlyRentalInvoice(f.db, args);
  const drafted = await draftEarlyRentalInvoice(f.db, {
    ...args,
    fromPeriodStart: firstPeriodStart,
    creditMemoRefusal: () => null
  });
  // The invoice drafted bills this agreement.
  expect(
    await f.db
      .selectFrom("salesInvoiceLine")
      .select("rentalAgreementId")
      .distinct()
      .where("invoiceId", "=", drafted.invoiceId!)
      .where("companyId", "=", f.companyId)
      .execute()
  ).toEqual([{ rentalAgreementId: f.agreementId }]);
  return drafted.invoiceId!;
}

/** An invoice's bill-to and ship-to customer locations, read now. */
async function invoiceSites(f: RentalFixture, invoiceId: string) {
  const row = await f.db
    .selectFrom("salesInvoice as si")
    .innerJoin("salesInvoiceShipment as sis", (join) =>
      join
        .onRef("sis.id", "=", "si.id")
        .onRef("sis.companyId", "=", "si.companyId")
    )
    .select([
      "si.invoiceCustomerLocationId as billTo",
      "sis.customerLocationId as shipTo"
    ])
    .where("si.id", "=", invoiceId)
    .where("si.companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return row;
}

test("a site changed on an Active agreement bills and ships only the invoices drafted after it", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  const { ownSite, secondSite } = await addSites(rental);
  const ctx = await contextOf(rental, client);
  const setSite = (value: string) =>
    sales.setRentalAgreementTerm(ctx, {
      id: rental.agreementId,
      field: "customerLocationId",
      value
    });

  expect(await setSite(ownSite)).toBeOk();
  const first = await draftInvoice(rental);
  expect(await setSite(secondSite)).toBeOk();
  const second = await draftInvoice(rental);

  // Both invoices read after the second change: the first keeps its sites.
  expect({
    first: await invoiceSites(rental, first),
    second: await invoiceSites(rental, second),
    agreement: await agreementSite(db, rental)
  }).toEqual({
    first: { billTo: ownSite, shipTo: ownSite },
    second: { billTo: secondSite, shipTo: secondSite },
    agreement: secondSite
  });
});

test("a customer PO changed on an Active agreement is on only the invoices drafted after it", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  const ctx = await contextOf(rental, client);
  const setPo = (value: string) =>
    sales.setRentalAgreementTerm(ctx, {
      id: rental.agreementId,
      field: "customerReference",
      value
    });
  const invoicePo = async (invoiceId: string) =>
    (
      await db
        .selectFrom("salesInvoice")
        .select("customerReference")
        .where("id", "=", invoiceId)
        .where("companyId", "=", rental.companyId)
        .executeTakeFirstOrThrow()
    ).customerReference;

  expect(await setPo("PO-1001")).toBeOk();
  const first = await draftInvoice(rental);
  expect(await setPo("PO-2002")).toBeOk();
  const second = await draftInvoice(rental);
  expect(await setPo("")).toBeOk();
  const third = await draftInvoice(rental);

  expect({
    first: await invoicePo(first),
    second: await invoicePo(second),
    third: await invoicePo(third)
  }).toEqual({ first: "PO-1001", second: "PO-2002", third: null });
});

test("an Active agreement refuses a change to a locked term such as the billing cycle", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  const ctx = await contextOf(rental, client);
  const result = await sales.setRentalAgreementTerm(ctx, {
    id: rental.agreementId,
    field: "billingCycle",
    value: "28 Days"
  });
  expect(result).toBeRefused({ category: "rule" });
  const row = await db
    .selectFrom("rentalAgreement")
    .select("billingCycle")
    .where("id", "=", rental.agreementId)
    .where("companyId", "=", rental.companyId)
    .executeTakeFirstOrThrow();
  expect(row.billingCycle).toBe("Calendar Month");
});

test("an Active agreement refuses a site of another customer", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  const { otherSite } = await addSites(rental);
  const ctx = await contextOf(rental, client);
  const result = await sales.setRentalAgreementTerm(ctx, {
    id: rental.agreementId,
    field: "customerLocationId",
    value: otherSite
  });
  expect(result).toBeRefused({ category: "rule" });
  expect(await agreementSite(db, rental)).toBeNull();
});

test("a new agreement refuses a site of another customer", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  const { otherSite } = await addSites(rental);
  const inserted = await insertRentalAgreement(client, {
    rentalAgreementId: "RA-NEW",
    companyId: rental.companyId,
    createdBy: "system",
    customerId: rental.customerId,
    customerLocationId: otherSite,
    locationId: rental.locationId,
    startDate: "2026-09-01",
    billingCycle: "Calendar Month",
    billingTiming: "Advance",
    currencyCode: "USD",
    depositAmount: 0,
    taxPercent: 0,
    discountRate: 0,
    ownershipTransfers: false,
    specializedAsset: false,
    purchaseOptionReasonablyCertain: false
  });
  expect(inserted.error?.code).toBe("RENTAL_SITE_WRONG_CUSTOMER");
  const created = await db
    .selectFrom("rentalAgreement")
    .select("id")
    .where("companyId", "=", rental.companyId)
    .where("rentalAgreementId", "=", "RA-NEW")
    .execute();
  expect(created).toEqual([]);
});

test("a Draft agreement refuses a site of another customer", async ({
  client,
  db
}) => {
  const rental = await createRental(db);
  const { otherSite } = await addSites(rental);
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("rentalAgreement")
      .set({ status: "Draft" })
      .where("id", "=", rental.agreementId)
      .where("companyId", "=", rental.companyId)
      .execute();
  });
  const update = await updateRentalAgreement(client, {
    id: rental.agreementId,
    companyId: rental.companyId,
    updatedBy: "system",
    customerId: rental.customerId,
    customerLocationId: otherSite,
    locationId: rental.locationId,
    startDate: "2026-09-01",
    billingCycle: "Calendar Month",
    billingTiming: "Advance",
    currencyCode: "USD",
    depositAmount: 0,
    taxPercent: 0,
    discountRate: 0,
    ownershipTransfers: false,
    specializedAsset: false,
    purchaseOptionReasonablyCertain: false
  });
  expect(update.error?.code).toBe("RENTAL_SITE_WRONG_CUSTOMER");
  expect(await agreementSite(db, rental)).toBeNull();
});
