// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The customer assets list against the live database: units out on rent list
// beside sold units, returned and Pending ones do not, and the RMA picker's Sale filter
// and the warranty filter leave them out.

import { createServiceContext } from "@carbon/api/service-fn.server";
import { USER } from "@tests/helpers/company";
import { createRental, type Rental } from "@tests/helpers/rental";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { getCustomerAssets } from "~/modules/service/service.server";

async function service(f: Rental) {
  const client = getTestServiceRoleClient();
  if (!client) throw new Error("This test needs the local stack");
  const { companyGroupId } = await f.db
    .selectFrom("company")
    .select("companyGroupId")
    .where("id", "=", f.companyId)
    .executeTakeFirstOrThrow();
  if (!companyGroupId) throw new Error("The rental company has no group");
  return createServiceContext({
    actor: { type: "system", onBehalfOf: "system" },
    company: { id: f.companyId, groupId: companyGroupId },
    caller: client as never,
    system: () => client as never,
    pg: () => f.db,
    kv: () => {
      throw new Error("The operation takes no kv");
    }
  });
}

/** Unit 1 on rent, unit 2 delivered and returned, unit 3 still Pending. */
async function rentalWithThreeUnits(db: Rental["db"]) {
  const f = await createRental(db, { units: 3 });
  const [onRent, returned] = f.lineIds;
  await f.db
    .updateTable("rentalAgreementLine")
    .set({ status: "On Rent", deliveredAt: "2026-09-01" })
    .where("id", "=", onRent!)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .updateTable("rentalAgreementLine")
    .set({
      status: "Returned",
      deliveredAt: "2026-09-01",
      returnedAt: "2026-10-01"
    })
    .where("id", "=", returned!)
    .where("companyId", "=", f.companyId)
    .execute();
  return f;
}

async function sellThirdUnit(f: Rental) {
  await f.db
    .insertInto("customerAsset")
    .values({
      trackedEntityId: f.trackedEntityIds[2]!,
      itemId: f.itemId,
      customerId: f.customerId,
      shippedDate: "2026-08-25",
      source: "Manual",
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
}

test("a unit on rent lists as a Rental of the agreement's customer, a returned or Pending one does not", async ({
  db
}) => {
  const f = await rentalWithThreeUnits(db);

  const result = await getCustomerAssets(await service(f), {
    customerId: f.customerId
  });

  expect(result.error).toBeNull();
  const rows = (result.data?.rows ?? []).toSorted((a, b) =>
    (a.serialNumber ?? "").localeCompare(b.serialNumber ?? "")
  );
  expect(rows).toMatchObject([
    {
      id: f.lineIds[0],
      assetType: "Rental",
      serialNumber: "SN-1",
      status: "On Rent",
      shippedDate: "2026-09-01",
      rentalAgreementId: f.agreementId,
      rentalAgreementReadableId: f.agreementReadableId,
      laborWarrantyEndDate: null,
      partsWarrantyEndDate: null,
      openServiceJobs: 0
    }
  ]);
});

test("the Sale filter and a warranty filter leave rented units out", async ({
  db
}) => {
  const f = await rentalWithThreeUnits(db);
  await sellThirdUnit(f);

  const all = await getCustomerAssets(await service(f), {
    customerId: f.customerId
  });
  const sales = await getCustomerAssets(await service(f), {
    customerId: f.customerId,
    assetType: "Sale"
  });
  // A unit with no warranty dates is Expired; a rented unit has none either.
  const expired = await getCustomerAssets(await service(f), {
    customerId: f.customerId,
    warrantyStatus: "Expired"
  });

  expect(all.data?.rows).toHaveLength(2);
  for (const result of [sales, expired]) {
    expect(result.error).toBeNull();
    expect(result.data?.rows).toMatchObject([
      { assetType: "Sale", serialNumber: "SN-3", status: "In Service" }
    ]);
  }
});
