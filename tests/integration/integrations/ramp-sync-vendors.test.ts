// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Vendors added in Ramp, while another system holds Ramp's accounting
// connection. Ramp's API is the one fake.

import type { Database } from "@carbon/database";
import type {
  RampIntegrationMetadata,
  RampVendorProfile
} from "@carbon/ee/ramp.server";
import { syncRampVendors } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-vendors";
import type { SupabaseClient } from "@supabase/supabase-js";
import { USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createRamp, rampApi } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

/** Every company numbers its suppliers; the test companies do not yet. */
const numberSuppliers = ({ db, companyId }: { db: Db; companyId: string }) =>
  db
    .insertInto("sequence")
    .values({ table: "supplier", name: "Supplier", prefix: "SUP", companyId })
    .execute();

async function createVendors(db: Db, client: SupabaseClient<Database>) {
  const f = await createRamp(db, client);
  await numberSuppliers(f);
  let count = 0;
  /** A bill pay vendor in Ramp, with one contact. */
  const vendor = (
    name: string,
    fields: Partial<RampVendorProfile> = {},
    email = `${f.prefix}-${++count}@vendor.test`
  ): RampVendorProfile => {
    const id = fields.id ?? `${f.prefix}-vendor-${++count}`;
    api.vendorContacts.set(id, [
      {
        id: `${id}-contact`,
        email,
        first_name: "Ada",
        last_name: "Byron",
        phone: "555-0100",
        is_default: true
      }
    ]);
    return {
      id,
      name,
      vendor_type: "BUSINESS",
      is_active: true,
      country: "US",
      state: "TX",
      addresses: [
        {
          address_line_1: "1 Foundry Road",
          city: "Austin",
          state: "TX",
          postal_code: "78701",
          country: "US"
        }
      ],
      ...fields
    };
  };
  const sync = (
    settings: Parameters<typeof f.pushOnly>[0] = { pullVendors: true },
    metadata: Partial<RampIntegrationMetadata> = {}
  ) =>
    syncRampVendors(
      f.contextOn(f.db, { metadata: f.pushOnly(settings, metadata) }),
      f.ramp,
      "quickbooks"
    );
  return {
    ...f,
    vendor,
    sync,
    addSupplier: async (name: string) =>
      (
        await f.db
          .insertInto("supplier")
          .values({ name, companyId: f.companyId, createdBy: USER })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id,
    suppliersNamed: (name: string) =>
      f.db
        .selectFrom("supplier")
        .select(["id", "readableId"])
        .where("companyId", "=", f.companyId)
        .where("name", "ilike", name)
        .execute(),
    /** The supplier's vendor in `integration`. */
    linkOf: async (supplierId: string, integration: string) =>
      (
        await f.db
          .selectFrom("externalIntegrationMapping")
          .select("externalId")
          .where("companyId", "=", f.companyId)
          .where("entityType", "=", "vendor")
          .where("entityId", "=", supplierId)
          .where("integration", "=", integration)
          .executeTakeFirst()
      )?.externalId ?? null,
    activity: async () =>
      (
        await f.db
          .selectFrom("accountingSyncOperation")
          .select("errorMessage")
          .where("companyId", "=", f.companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "rampVendor")
          .execute()
      ).map((row) => row.errorMessage)
  };
}

test("a vendor added in Ramp becomes one supplier with its contact, address and accounting vendor", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  const added = t.vendor(
    "Northside Castings",
    { accounting_vendor_remote_id: "57" },
    "ap@northside.test"
  );
  api.vendors = [added];

  expect(await t.sync()).toEqual({ created: 1, linked: 0, failed: 0 });
  expect(await t.sync()).toEqual({ created: 0, linked: 0, failed: 0 });

  const [supplier, ...others] = await t.suppliersNamed("Northside Castings");
  expect(others).toEqual([]);
  expect(await t.linkOf(supplier!.id, "ramp")).toBe(added.id);
  expect(await t.linkOf(supplier!.id, "quickbooks")).toBe("57");
  expect(
    await t.db
      .selectFrom("supplier")
      .innerJoin(
        "supplierContact",
        "supplierContact.id",
        "supplier.purchasingContactId"
      )
      .innerJoin("contact", "contact.id", "supplierContact.contactId")
      .innerJoin(
        "supplierLocation",
        "supplierLocation.supplierId",
        "supplier.id"
      )
      .innerJoin("address", "address.id", "supplierLocation.addressId")
      .select([
        "contact.email",
        "contact.fullName",
        "address.addressLine1",
        "address.countryCode"
      ])
      .where("supplier.id", "=", supplier!.id)
      .where("supplier.companyId", "=", t.companyId)
      .execute()
  ).toEqual([
    {
      email: "ap@northside.test",
      fullName: "Ada Byron",
      addressLine1: "1 Foundry Road",
      countryCode: "US"
    }
  ]);
});

test("a vendor Carbon has under other capitalization is linked, and later edits in Ramp are not written to it", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  const supplierId = await t.addSupplier("NORTHSIDE castings");
  const added = t.vendor("Northside Castings");
  api.vendors = [added];

  expect(await t.sync()).toEqual({ created: 0, linked: 1, failed: 0 });
  // Reported only after the link, as Ramp does once it has synced the vendor.
  api.vendors = [
    { ...added, name: "Northside Group", accounting_vendor_remote_id: "57" }
  ];
  expect(await t.sync()).toEqual({ created: 0, linked: 0, failed: 0 });

  expect(await t.suppliersNamed("northside%")).toEqual([
    expect.objectContaining({ id: supplierId })
  ]);
  expect(await t.linkOf(supplierId, "ramp")).toBe(added.id);
  expect(await t.linkOf(supplierId, "quickbooks")).toBe("57");
});

test("a supplier keeps the accounting vendor it is linked to", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  const added = t.vendor("Northside Castings", {
    accounting_vendor_remote_id: "57"
  });
  const supplierId = await t.addSupplier("Northside Castings");
  await t.mapping.link("vendor", supplierId, "ramp", added.id);
  await t.mapping.link("vendor", supplierId, "quickbooks", "60");
  api.vendors = [added];

  await t.sync();

  expect(await t.linkOf(supplierId, "quickbooks")).toBe("60");
});

test("a vendor two suppliers could be waits for a person, and is linked once the ID is entered in Ramp", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  await t.addSupplier("Northside castings");
  const right = await t.addSupplier("NORTHSIDE CASTINGS");
  const added = t.vendor("Northside Castings");
  api.vendors = [added];

  expect(await t.sync()).toEqual({ created: 0, linked: 0, failed: 1 });
  expect(await t.activity()).toEqual([
    expect.stringContaining("could be any of these suppliers")
  ]);
  expect(await t.suppliersNamed("northside castings")).toHaveLength(2);

  const readableId = (await t.suppliersNamed("NORTHSIDE CASTINGS")).find(
    (row) => row.id === right
  )!.readableId;
  api.vendors = [{ ...added, external_vendor_id: readableId }];
  expect(await t.sync()).toEqual({ created: 0, linked: 1, failed: 0 });
  expect(await t.linkOf(right, "ramp")).toBe(added.id);
  expect(await t.activity()).toEqual([]);
});

test("two vendors of one name in Ramp make one supplier and one row for a person", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  api.vendors = [
    t.vendor("Northside Castings"),
    t.vendor("northside castings")
  ];

  expect(await t.sync()).toEqual({ created: 1, linked: 0, failed: 1 });

  expect(await t.suppliersNamed("northside castings")).toHaveLength(1);
  expect(await t.activity()).toEqual([
    expect.stringContaining("already linked to another Ramp vendor")
  ]);
});

test("another company's supplier of that name is not a match", async ({
  db,
  client,
  otherCompany
}) => {
  const t = await createVendors(db, client);
  await numberSuppliers(otherCompany);
  await otherCompany.db
    .insertInto("supplier")
    .values({
      name: "Northside Castings",
      companyId: otherCompany.companyId,
      createdBy: USER
    })
    .execute();
  api.vendors = [t.vendor("Northside Castings")];

  expect(await t.sync()).toEqual({ created: 1, linked: 0, failed: 0 });
});

test("a card merchant is not a supplier", async ({ db, client }) => {
  const t = await createVendors(db, client);
  api.vendors = [
    t.vendor("Corner Coffee", { vendor_type: null, merchant_id: "merchant-1" })
  ];

  expect(await t.sync()).toEqual({ created: 0, linked: 0, failed: 0 });

  expect(await t.suppliersNamed("Corner Coffee")).toEqual([]);
});

test("nothing is read until the switch is on", async ({ db, client }) => {
  const t = await createVendors(db, client);
  api.vendors = [t.vendor("Northside Castings")];

  expect(await t.sync({})).toEqual({ created: 0, linked: 0, failed: 0 });

  expect(api.requests).toEqual([]);
});

test("a vendor is linked in Ramp to the accounting vendor Carbon knows for its supplier, once", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  const added = t.vendor("Northside Castings");
  const supplierId = await t.addSupplier("Northside Castings");
  await t.mapping.link("vendor", supplierId, "ramp", added.id);
  await t.mapping.link("vendor", supplierId, "quickbooks", "57");
  api.vendors = [added];

  await t.sync();
  await t.sync();

  expect(api.requests.filter(({ method }) => method === "PATCH")).toEqual([
    {
      method: "PATCH",
      path: `/developer/v1/vendors/${added.id}`,
      body: { accounting_vendor_remote_id: "57" }
    }
  ]);
});

test("an accounting vendor another Ramp vendor holds is left there", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  const added = t.vendor("Northside Castings");
  const supplierId = await t.addSupplier("Northside Castings");
  await t.mapping.link("vendor", supplierId, "ramp", added.id);
  await t.mapping.link("vendor", supplierId, "quickbooks", "57");
  api.vendors = [
    added,
    t.vendor("Northside Holdings", { accounting_vendor_remote_id: "57" })
  ];

  await t.sync();

  expect(api.requests.filter(({ method }) => method === "PATCH")).toEqual([]);
});

test.for([
  ["QuickBooks Online", "57", ["60"]],
  ["Xero", null, []]
] as const)(
  "with Ramp connected to %s, Ramp's accounting vendor ids are used: %s",
  async ([holder, accountingVendor, linkedInRamp], { db, client }) => {
    const t = await createVendors(db, client);
    const added = t.vendor("Northside Castings", {
      accounting_vendor_remote_id: "57"
    });
    const known = t.vendor("Southside Forge");
    const knownSupplier = await t.addSupplier("Southside Forge");
    await t.mapping.link("vendor", knownSupplier, "ramp", known.id);
    await t.mapping.link("vendor", knownSupplier, "quickbooks", "60");
    api.vendors = [added, known];

    expect(
      await t.sync(undefined, { accountingConnectionProvider: holder })
    ).toEqual({ created: 1, linked: 0, failed: 0 });

    const [supplier] = await t.suppliersNamed("Northside Castings");
    expect(await t.linkOf(supplier!.id, "quickbooks")).toBe(accountingVendor);
    expect(
      api.requests
        .filter(({ method }) => method === "PATCH")
        .map(({ body }) => body)
    ).toEqual(linkedInRamp.map((id) => ({ accounting_vendor_remote_id: id })));
  }
);

test("a vendor's contacts are read only when they can change what it becomes", async ({
  db,
  client
}) => {
  const t = await createVendors(db, client);
  await t.addSupplier("Eastside Tooling");
  const { readableId } = (await t.suppliersNamed("Eastside Tooling"))[0]!;
  const accounted = await t.addSupplier("Westside Metals");
  await t.mapping.link("vendor", accounted, "quickbooks", "57");
  const named = t.vendor("Northside Castings");
  api.vendors = [
    t.vendor("Eastside Tooling Inc", { external_vendor_id: readableId }),
    t.vendor("Westside Metals LLC", { accounting_vendor_remote_id: "57" }),
    named
  ];

  expect(await t.sync()).toEqual({ created: 1, linked: 2, failed: 0 });

  expect(
    api.requests
      .filter(({ path }) => path.endsWith("/contacts"))
      .map(({ path }) => path)
  ).toEqual([`/developer/v1/vendors/${named.id}/contacts`]);
});
