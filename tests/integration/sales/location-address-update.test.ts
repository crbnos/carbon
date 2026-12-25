// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Editing a location's address changes that location only. An import can link
// one address row to locations of a customer and a supplier, or to two of one
// party's; the edited location then gets its own copy of the address.

import "~/modules/carbon.server";
import { type Company, seed } from "@tests/helpers/company";
import {
  pausingAfterSelect,
  raceBehindRowLock
} from "@tests/helpers/row-lock-race";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { updateSupplierLocation } from "~/modules/purchasing/purchasing.server";
import { updateCustomerLocation } from "~/modules/sales/sales.server";
import { action as saveCustomerLocationForm } from "~/routes/x+/customer+/$customerId.locations.$customerLocationId";
import { action as saveSupplierLocationForm } from "~/routes/x+/supplier+/$supplierId.locations.$supplierLocationId";

type Side = "supplier" | "customer";
type Ctx = Parameters<typeof updateCustomerLocation>[0];

const other = (side: Side): Side =>
  side === "supplier" ? "customer" : "supplier";

const LEEDS = { addressLine1: "1 Mill Lane", city: "Leeds", countryCode: "GB" };

/** One address held by a supplier location and a customer location, and,
 *  when `twin` is given, by a location of a second supplier or customer. */
async function sharedAddress(company: Company, twin?: Side) {
  const { prefix, companyId } = company;
  const addressId = `${prefix}-shared-address`;
  const twinId = `${prefix}-${twin}-twin`;
  const at = {
    supplier: `${prefix}-supplier-dock`,
    customer: `${prefix}-customer-dock`,
    twin: `${prefix}-${twin}-twin-dock`
  };
  await seed(company, async (trx) => {
    await trx
      .insertInto("address")
      .values({ id: addressId, companyId, ...LEEDS })
      .execute();
    await trx
      .insertInto("supplierLocation")
      .values({
        id: at.supplier,
        addressId,
        name: "Dock",
        supplierId: company.supplierId,
        companyId
      })
      .execute();
    await trx
      .insertInto("customerLocation")
      .values({
        id: at.customer,
        addressId,
        name: "Dock",
        customerId: company.customerId,
        companyId
      })
      .execute();
    const party = { id: twinId, readableId: twinId, name: twinId, companyId };
    const location = { id: at.twin, addressId, name: "Dock 2", companyId };
    if (twin === "supplier") {
      await trx.insertInto("supplier").values(party).execute();
      await trx
        .insertInto("supplierLocation")
        .values({ ...location, supplierId: twinId })
        .execute();
    }
    if (twin === "customer") {
      await trx.insertInto("customer").values(party).execute();
      await trx
        .insertInto("customerLocation")
        .values({ ...location, customerId: twinId })
        .execute();
    }
  });
  return { addressId, at, twinId };
}

/** Each location's name and the address it holds. */
async function locations(company: Company) {
  const rows = await company.db
    .selectFrom("supplierLocation")
    .innerJoin("address", "address.id", "supplierLocation.addressId")
    .select([
      "supplierLocation.id",
      "supplierLocation.name",
      "address.id as addressId",
      "address.addressLine1",
      "address.city"
    ])
    .where("supplierLocation.companyId", "=", company.companyId)
    .unionAll(
      company.db
        .selectFrom("customerLocation")
        .innerJoin("address", "address.id", "customerLocation.addressId")
        .select([
          "customerLocation.id",
          "customerLocation.name",
          "address.id as addressId",
          "address.addressLine1",
          "address.city"
        ])
        .where("customerLocation.companyId", "=", company.companyId)
    )
    .execute();
  return Object.fromEntries(rows.map(({ id, ...row }) => [id, row]));
}

const LONG_AGO = "2000-01-01T00:00:00+00:00";

/** Dates every supplier and customer of the company long ago. */
async function unstamp(company: Company) {
  await seed(company, async (trx) => {
    for (const table of ["supplier", "customer"] as const) {
      await trx
        .updateTable(table)
        .set({ updatedAt: LONG_AGO })
        .where("companyId", "=", company.companyId)
        .execute();
    }
  });
}

/** The suppliers and customers whose updatedAt moved since `unstamp`: an
 *  accounting sync picks up an address edit from that stamp. */
async function stamped(company: Company) {
  const rows = await company.db
    .selectFrom("supplier")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("updatedAt", ">", LONG_AGO)
    .unionAll(
      company.db
        .selectFrom("customer")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("updatedAt", ">", LONG_AGO)
    )
    .execute();
  return rows.map((row) => row.id).sort();
}

const UPDATES = {
  supplier: (
    ctx: Ctx,
    input: {
      addressId: string;
      locationId?: string;
      name: string;
      address: Record<string, string | null>;
    }
  ) =>
    updateSupplierLocation(ctx, {
      addressId: input.addressId,
      supplierLocationId: input.locationId,
      name: input.name,
      address: input.address
    }),
  customer: (
    ctx: Ctx,
    input: {
      addressId: string;
      locationId?: string;
      name: string;
      address: Record<string, string | null>;
    }
  ) =>
    updateCustomerLocation(ctx, {
      addressId: input.addressId,
      customerLocationId: input.locationId,
      name: input.name,
      address: input.address
    })
};

const FORMS = {
  supplier: {
    route: saveSupplierLocationForm,
    page: { module: "Purchasing", page: "purchasing.suppliers", level: "Edit" }
  },
  customer: {
    route: saveCustomerLocationForm,
    page: { module: "Sales", page: "sales.customers", level: "Edit" }
  }
} as const;

describe.each(["supplier", "customer"] as const)("a %s location", (side) => {
  const update = UPDATES[side];

  test("refuses an empty name", async ({ as, company }) => {
    const { addressId, at } = await sharedAddress(company);

    const result = await update(as.system(), {
      addressId,
      name: "",
      address: {}
    });

    expect(result).toBeRefused({ category: "validation" });
    expect((await locations(company))[at[side]]).toMatchObject({
      name: "Dock"
    });
  });

  test("is renamed without an address field and keeps its address", async ({
    as,
    company
  }) => {
    const { addressId, at } = await sharedAddress(company);

    const result = await update(as.system(), {
      addressId,
      name: "North dock",
      address: {}
    });

    expect(result).toBeOk({ id: addressId });
    expect(await locations(company)).toEqual({
      [at[side]]: { name: "North dock", addressId, ...pick(LEEDS) },
      [at[other(side)]]: { name: "Dock", addressId, ...pick(LEEDS) }
    });
  });

  test(`gets its own copy of an address a ${other(side)} location shares`, async ({
    as,
    company
  }) => {
    const { addressId, at } = await sharedAddress(company);

    const result = await update(as.system(), {
      addressId,
      name: "Dock",
      address: { city: "York" }
    });

    expect(result).toBeOk();
    const copy = result.isOk() ? (result.value as { id: string }).id : "";
    expect(copy).not.toBe(addressId);
    expect(await locations(company)).toEqual({
      [at[side]]: {
        name: "Dock",
        addressId: copy,
        addressLine1: LEEDS.addressLine1,
        city: "York"
      },
      [at[other(side)]]: { name: "Dock", addressId, ...pick(LEEDS) }
    });
  });

  test.for([
    { sharer: `a ${other(side)}'s location`, twin: undefined },
    { sharer: `another ${side}'s location`, twin: side }
  ])(
    "stamps only its own party when it edits an address shared with $sharer, and the copy it then holds alone",
    async ({ twin }, { as, company }) => {
      const { addressId, at, twinId } = await sharedAddress(company, twin);
      const party = {
        supplier: company.supplierId,
        customer: company.customerId
      };
      const location = twin ? at.twin : at[side];
      const edited = twin ? twinId : party[side];

      // Shared: the location moves to its own copy before the edit.
      await unstamp(company);
      const shared = await update(as.system(), {
        addressId,
        locationId: location,
        name: "Dock",
        address: { city: "York" }
      });
      expect(shared).toBeOk();
      expect(await stamped(company)).toEqual([edited]);

      // Unshared: the copy it now holds alone is edited in place.
      await unstamp(company);
      const copy = shared.isOk() ? (shared.value as { id: string }).id : "";
      const alone = await update(as.system(), {
        addressId: copy,
        name: "Dock",
        address: { city: "Hull" }
      });
      expect(alone).toBeOk({ id: copy });
      expect(await stamped(company)).toEqual([edited]);
    }
  );

  test(`refuses an address two ${side}s' locations share unless the location is named`, async ({
    as,
    company
  }) => {
    const { addressId, at } = await sharedAddress(company, side);
    const edit = { addressId, name: "Dock 2", address: { city: "York" } };

    expect(await update(as.system(), edit)).toBeRefused({
      category: "rule",
      message: `Several ${side} locations share this address: send ${side}LocationId`
    });
    expect(
      await update(as.system(), { ...edit, locationId: at.twin })
    ).toBeOk();

    const after = await locations(company);
    expect(after[at.twin]).toMatchObject({ name: "Dock 2", city: "York" });
    expect(after[at.twin]!.addressId).not.toBe(addressId);
    expect(after[at[side]]).toEqual({
      name: "Dock",
      addressId,
      ...pick(LEEDS)
    });
  });

  test("refuses a location that does not hold the address", async ({
    as,
    company
  }) => {
    const { addressId, at } = await sharedAddress(company);

    const result = await update(as.system(), {
      addressId,
      locationId: at[other(side)],
      name: "Dock",
      address: { city: "York" }
    });

    expect(result).toBeRefused({
      category: "notFound",
      message: `No ${side} location has this address id`
    });
    expect((await locations(company))[at[side]]).toMatchObject(pick(LEEDS));
  });

  test(`is saved from its edit form when another ${side}'s location shares its address`, async ({
    company
  }) => {
    const {
      addressId,
      at,
      twinId: partyId
    } = await sharedAddress(company, side);
    const { route, page } = FORMS[side];
    const { headers } = await employeeSession(company, [page]);

    const saved = route({
      request: new Request(
        `http://localhost/x/${side}/${partyId}/locations/${at.twin}`,
        {
          method: "POST",
          headers,
          body: new URLSearchParams({
            id: at.twin,
            addressId,
            name: "Dock 2",
            ...LEEDS,
            city: "York"
          })
        }
      ),
      params: { [`${side}Id`]: partyId, [`${side}LocationId`]: at.twin },
      context: {}
    } as never);

    // A save and a refusal both redirect to the list: the rows tell them apart.
    await expect(saved).rejects.toMatchObject({ status: 302 });
    const after = await locations(company);
    expect(after[at.twin]).toMatchObject({ city: "York" });
    expect(after[at[side]]).toEqual({
      name: "Dock",
      addressId,
      ...pick(LEEDS)
    });
  });

  // The copy is made before the location takes it: a location deleted in
  // between must not leave the copy behind, nor be reported saved.
  test("deleted while its edit copies the address is refused, and no copy is left", async ({
    as,
    company,
    connect
  }) => {
    const { addressId, at } = await sharedAddress(company);
    const elsewhere = await connect();
    const table = side === "supplier" ? "supplierLocation" : "customerLocation";
    // The second select of supplier locations, or the first for a customer
    // location: the one that counts the address's locations.
    const pg = pausingAfterSelect(
      company.db,
      "supplierLocation",
      async () => {
        await elsewhere
          .deleteFrom(table)
          .where("id", "=", at[side])
          .where("companyId", "=", company.companyId)
          .execute();
      },
      side === "supplier" ? 2 : 1
    );

    const result = await update(as.system({ pg }), {
      addressId,
      name: "Dock",
      address: { city: "York" }
    });

    expect(result).toBeRefused({
      category: "conflict",
      message: "The location changed while this was saved. Save again."
    });
    expect(
      await company.db
        .selectFrom("address")
        .select("city")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([{ city: "Leeds" }]);
  });

  // Both read the address the location held before either wrote: the one
  // that waited must not write that address, now the other party's alone.
  test("edited twice at once is saved once, and the other party's address is kept", async ({
    as,
    company,
    connect
  }) => {
    const { addressId, at } = await sharedAddress(company);

    const results = await raceBehindRowLock(
      connect,
      { table: "address", id: addressId },
      ["York", "Hull"].map(
        (city) => (db: Company["db"]) =>
          update(as.system({ pg: db }), {
            addressId,
            name: "Dock",
            address: { city }
          })
      )
    );

    expect(
      results.map((result) => (result.isOk() ? "ok" : result.error.message))
    ).toEqual(
      expect.arrayContaining([
        "ok",
        "The location changed while this was saved. Save again."
      ])
    );
    const after = await locations(company);
    expect(after[at[other(side)]]).toEqual({
      name: "Dock",
      addressId,
      ...pick(LEEDS)
    });
    expect(["York", "Hull"]).toContain(after[at[side]]!.city);
  });
});

/** The address columns `locations` reads. */
function pick({ addressLine1, city }: typeof LEEDS) {
  return { addressLine1, city };
}
