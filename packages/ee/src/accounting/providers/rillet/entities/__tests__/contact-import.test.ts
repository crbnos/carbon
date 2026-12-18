// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it, vi } from "vitest";
import type { Rillet } from "../../models";
import { mapRilletCustomerToLocal, RilletCustomerSyncer } from "../customer";
import { readCarbonExternalReference, splitRilletContactName } from "../shared";
import { mapRilletVendorToLocal, RilletVendorSyncer } from "../vendor";

/**
 * The INBOUND half of the Rillet contact syncers — the "Import customers &
 * vendors" action. The outbound mappers live in contact.test.ts.
 */

const COMPANY_ID = "company-1";

const customer = (overrides: Partial<Rillet.Customer> = {}): Rillet.Customer =>
  ({
    id: "ril-cus-1",
    name: "Acme Manufacturing",
    ...overrides
  }) as Rillet.Customer;

const vendor = (overrides: Partial<Rillet.Vendor> = {}): Rillet.Vendor =>
  ({
    id: "ril-ven-1",
    name: "Bolt Supply Co",
    ...overrides
  }) as Rillet.Vendor;

// /********************************************************\
// *                   Pure mappers                         *
// \********************************************************/

describe("readCarbonExternalReference", () => {
  it("returns the carbon id when the carbon-company tag names this company", () => {
    expect(
      readCarbonExternalReference(
        [
          { type: "carbon", id: "cus-local" },
          { type: "carbon-company", id: COMPANY_ID }
        ],
        COMPANY_ID
      )
    ).toBe("cus-local");
  });

  it("refuses a carbon id tagged for a DIFFERENT Carbon instance", () => {
    // Several Carbon instances can write into one Rillet organization and
    // entity ids are only unique per database, so an unqualified match could
    // link this company's mapping row to another instance's customer id.
    expect(
      readCarbonExternalReference(
        [
          { type: "carbon", id: "cus-local" },
          { type: "carbon-company", id: "another-company" }
        ],
        COMPANY_ID
      )
    ).toBeNull();
  });

  it("accepts a carbon id with no company tag (written before the tag shipped)", () => {
    expect(
      readCarbonExternalReference(
        [{ type: "carbon", id: "cus-local" }],
        COMPANY_ID
      )
    ).toBe("cus-local");
  });

  it("returns null for no references and for foreign reference types", () => {
    expect(readCarbonExternalReference(undefined, COMPANY_ID)).toBeNull();
    expect(
      readCarbonExternalReference(
        [{ type: "CUSTOMER_CUSTOM", id: "cus-local" }],
        COMPANY_ID
      )
    ).toBeNull();
  });
});

describe("splitRilletContactName", () => {
  it.each([
    ["Jane Doe", { firstName: "Jane", lastName: "Doe" }],
    [
      "Acme Industrial Supply",
      { firstName: "Acme Industrial", lastName: "Supply" }
    ],
    ["Acme", { firstName: "Acme", lastName: "" }],
    ["  Jane   Doe  ", { firstName: "Jane", lastName: "Doe" }]
  ])("splits %j on the last space", (name, expected) => {
    expect(splitRilletContactName(name as string)).toEqual(expected);
  });
});

describe("mapRilletCustomerToLocal", () => {
  it("prefers the MAIN_SENDER email over CC/BCC", () => {
    const local = mapRilletCustomerToLocal(
      customer({
        emails: [
          { email: "cc@acme.example", type: "CC" },
          { email: "ar@acme.example", type: "MAIN_SENDER" }
        ]
      }),
      { companyId: COMPANY_ID }
    );

    expect(local.email).toBe("ar@acme.example");
  });

  it("falls back to the first email when none is MAIN_SENDER", () => {
    const local = mapRilletCustomerToLocal(
      customer({ emails: [{ email: "cc@acme.example", type: "CC" }] }),
      { companyId: COMPANY_ID }
    );

    expect(local.email).toBe("cc@acme.example");
  });

  it("carries the claimed Carbon id, the split name and the customer flags", () => {
    const local = mapRilletCustomerToLocal(
      customer({
        external_references: [
          { type: "carbon", id: "cus-local" },
          { type: "carbon-company", id: COMPANY_ID }
        ]
      }),
      { companyId: COMPANY_ID }
    );

    expect(local).toMatchObject({
      id: "cus-local",
      name: "Acme Manufacturing",
      companyId: COMPANY_ID,
      firstName: "Acme",
      lastName: "Manufacturing",
      isCustomer: true,
      isVendor: false
    });
  });

  it("omits id entirely when the record claims no Carbon customer", () => {
    expect(
      mapRilletCustomerToLocal(customer(), { companyId: COMPANY_ID })
    ).not.toHaveProperty("id");
  });
});

describe("mapRilletVendorToLocal", () => {
  it("maps the flat email and tax id onto the supplier shape", () => {
    expect(
      mapRilletVendorToLocal(
        vendor({ email: "ap@bolt.example", tax_id: "12-3456789" }),
        { companyId: COMPANY_ID }
      )
    ).toMatchObject({
      name: "Bolt Supply Co",
      email: "ap@bolt.example",
      taxId: "12-3456789",
      isCustomer: false,
      isVendor: true
    });
  });
});

// /********************************************************\
// *              Remote batch fetch strategy               *
// \********************************************************/

function setupCustomerSyncer(remote: Rillet.Customer[]) {
  const getCustomer = vi.fn(
    async (id: string) => remote.find((c) => c.id === id) ?? null
  );
  const listCustomers = vi.fn(async () => remote);

  const syncer = new RilletCustomerSyncer({
    database: {} as never,
    companyId: COMPANY_ID,
    provider: { id: "rillet", getCustomer, listCustomers } as never,
    config: { enabled: true, direction: "push-to-accounting", owner: "carbon" },
    entityType: "customer"
  });

  return { syncer, getCustomer, listCustomers };
}

describe("RilletCustomerSyncer.fetchRemoteBatch", () => {
  it("takes the direct GET for a single id", async () => {
    const test = setupCustomerSyncer([customer()]);

    const result = await (test.syncer as any).fetchRemoteBatch(["ril-cus-1"]);

    expect([...result.keys()]).toEqual(["ril-cus-1"]);
    expect(test.getCustomer).toHaveBeenCalledOnce();
    expect(test.listCustomers).not.toHaveBeenCalled();
  });

  it("drains the list ONCE for a batch and reuses it across calls", async () => {
    // Rillet has no get-many endpoint, so N single GETs is the alternative;
    // one cursor drain costs the same no matter how many ids are asked for.
    const test = setupCustomerSyncer([
      customer({ id: "a" }),
      customer({ id: "b" }),
      customer({ id: "c" })
    ]);

    const first = await (test.syncer as any).fetchRemoteBatch(["a", "b"]);
    const second = await (test.syncer as any).fetchRemoteBatch(["b", "c"]);

    expect([...first.keys()]).toEqual(["a", "b"]);
    expect([...second.keys()]).toEqual(["b", "c"]);
    expect(test.listCustomers).toHaveBeenCalledOnce();
    expect(test.getCustomer).not.toHaveBeenCalled();
  });

  it("omits an id the list does not carry rather than inventing a row", async () => {
    const test = setupCustomerSyncer([customer({ id: "a" })]);

    const result = await (test.syncer as any).fetchRemoteBatch(["a", "gone"]);

    expect([...result.keys()]).toEqual(["a"]);
  });
});

describe("RilletVendorSyncer.fetchRemoteBatch", () => {
  it("drains the vendor list once for a batch", async () => {
    const remote = [vendor({ id: "a" }), vendor({ id: "b" })];
    const getVendor = vi.fn(
      async (id: string) => remote.find((v) => v.id === id) ?? null
    );
    const listVendors = vi.fn(async () => remote);

    const syncer = new RilletVendorSyncer({
      database: {} as never,
      companyId: COMPANY_ID,
      provider: { id: "rillet", getVendor, listVendors } as never,
      config: {
        enabled: true,
        direction: "push-to-accounting",
        owner: "carbon"
      },
      entityType: "vendor"
    });

    expect([
      ...(await (syncer as any).fetchRemoteBatch(["a", "b"])).keys()
    ]).toEqual(["a", "b"]);
    expect(listVendors).toHaveBeenCalledOnce();
    expect(getVendor).not.toHaveBeenCalled();
  });
});
