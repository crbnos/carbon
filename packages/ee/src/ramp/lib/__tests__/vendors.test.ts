// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  decideRampVendorSupplier,
  isRampPayee,
  type RampVendorCandidate,
  type RampVendorContact,
  type RampVendorProfile,
  rampVendorDetails,
  rampVendorNeedsContacts
} from "../vendors";

const vendor = (
  fields: Partial<RampVendorProfile> = {}
): RampVendorProfile => ({
  id: "vendor-1",
  name: "Northside Castings",
  vendor_type: "BUSINESS",
  is_active: true,
  ...fields
});

const contact = (
  email: string | null,
  fields: Partial<RampVendorContact> = {}
): RampVendorContact => ({ id: `contact-${email}`, email, ...fields });

const supplier = (
  supplierId: string,
  fields: Partial<RampVendorCandidate> = {}
): RampVendorCandidate => ({
  supplierId,
  readableId: `SUP-${supplierId}`,
  name: `Supplier ${supplierId}`,
  emails: [],
  rampVendorId: null,
  accountingVendorId: null,
  ...fields
});

const sameName = { name: "NORTHSIDE castings " };

describe("isRampPayee", () => {
  it.each([
    ["a vendor bills are paid to", {}, true],
    ["one that is a card merchant too", { merchant_id: "m" }, true],
    ["a card merchant alone", { vendor_type: null, merchant_id: "m" }, false],
    ["a vendor archived in Ramp", { is_active: false }, false]
  ])("%s", (_, fields, expected) => {
    expect(isRampPayee(vendor(fields))).toBe(expected);
  });
});

describe("decideRampVendorSupplier", () => {
  it.each<
    [
      string,
      {
        vendor?: Partial<RampVendorProfile>;
        emails?: string[];
        candidates: RampVendorCandidate[];
      },
      string
    ]
  >([
    [
      "the supplier on the same accounting vendor, whatever it is called",
      {
        vendor: { accounting_vendor_remote_id: "57" },
        candidates: [
          supplier("a", sameName),
          supplier("b", { accountingVendorId: "57" })
        ]
      },
      "b"
    ],
    [
      "the supplier whose ID was entered on the vendor in Ramp",
      {
        vendor: { external_vendor_id: "sup-b" },
        candidates: [supplier("a", sameName), supplier("b", sameName)]
      },
      "b"
    ],
    [
      "the one supplier with a contact's email",
      {
        emails: ["ap@northside.test"],
        candidates: [supplier("a", { emails: ["AP@northside.test"] })]
      },
      "a"
    ],
    [
      "the one supplier of that name, in any capitalization",
      { candidates: [supplier("a", sameName)] },
      "a"
    ],
    [
      "the one supplier of its legal name",
      {
        vendor: { name_legal: "Northside Castings Inc" },
        candidates: [supplier("a", { name: "Northside Castings Inc" })]
      },
      "a"
    ]
  ])("links %s", (_, { vendor: fields, emails = [], candidates }, expected) => {
    expect(
      decideRampVendorSupplier(
        vendor(fields),
        emails.map((email) => contact(email)),
        candidates
      )
    ).toEqual({ action: "link", supplierId: expected });
  });

  it("creates one that answers nothing", () => {
    expect(decideRampVendorSupplier(vendor(), [], [])).toEqual({
      action: "create",
      name: "Northside Castings"
    });
  });

  it.each<
    [
      string,
      {
        vendor?: Partial<RampVendorProfile>;
        emails?: string[];
        candidates: RampVendorCandidate[];
      },
      RegExp
    ]
  >([
    [
      "two suppliers have its name",
      { candidates: [supplier("a", sameName), supplier("b", sameName)] },
      /SUP-a.*SUP-b/
    ],
    [
      "its email is one supplier's and its name another's",
      {
        emails: ["ap@northside.test"],
        candidates: [
          supplier("a", { emails: ["ap@northside.test"] }),
          supplier("b", sameName)
        ]
      },
      /SUP-a.*SUP-b/
    ],
    [
      "the supplier is linked to another Ramp vendor",
      { candidates: [supplier("a", { ...sameName, rampVendorId: "other" })] },
      /already linked to another Ramp vendor/
    ],
    [
      "the supplier is another vendor in the accounting system",
      {
        vendor: { accounting_vendor_remote_id: "57" },
        candidates: [supplier("a", { ...sameName, accountingVendorId: "60" })]
      },
      /different vendors in the accounting system/
    ],
    ["it has no name", { vendor: { name: " " }, candidates: [] }, /no name/]
  ])(
    "asks a person when %s",
    (_, { vendor: fields, emails = [], candidates }, message) => {
      expect(
        decideRampVendorSupplier(
          vendor(fields),
          emails.map((email) => contact(email)),
          candidates
        )
      ).toEqual({ action: "ask", message: expect.stringMatching(message) });
    }
  );
});

describe("rampVendorNeedsContacts", () => {
  const byEmail = supplier("c", { emails: ["ap@northside.test"] });

  it.each<[string, Partial<RampVendorProfile>, RampVendorCandidate[]]>([
    ["it has no name", { name: " " }, []],
    [
      "its accounting vendor is a supplier's",
      { accounting_vendor_remote_id: "57" },
      [supplier("a", { accountingVendorId: "57" })]
    ],
    [
      "its external id is a supplier's ID",
      { external_vendor_id: "SUP-b" },
      [supplier("b")]
    ],
    [
      "its external id is two suppliers' ID",
      { external_vendor_id: "sup-b" },
      [supplier("b"), supplier("x", { readableId: "SUP-b" })]
    ]
  ])("reads none when %s, which an email cannot change", (_, fields, found) => {
    expect(rampVendorNeedsContacts(vendor(fields), found)).toBe(false);
    expect(
      decideRampVendorSupplier(
        vendor(fields),
        [contact("ap@northside.test")],
        [...found, byEmail]
      )
    ).toEqual(decideRampVendorSupplier(vendor(fields), [], found));
  });

  it.each<[string, Partial<RampVendorProfile>, RampVendorCandidate[]]>([
    [
      "a supplier has its name, which an email outranks",
      {},
      [supplier("a", sameName)]
    ],
    ["nothing answers, and a new supplier takes a contact", {}, []],
    [
      "no supplier has the ID entered in Ramp",
      { external_vendor_id: "SUP-z" },
      [supplier("a", sameName)]
    ]
  ])("reads them when %s", (_, fields, found) => {
    expect(rampVendorNeedsContacts(vendor(fields), found)).toBe(true);
  });
});

describe("rampVendorDetails", () => {
  it("takes the default contact and address", () => {
    expect(
      rampVendorDetails(
        vendor({
          country: "US",
          addresses: [
            { city: "Reno", country: "us" },
            { city: "Austin", state: "TX", country: "us", is_default: true }
          ]
        }),
        [contact(null, { is_default: true }), contact("a@x.test")]
      )
    ).toMatchObject({
      contact: { email: "a@x.test" },
      address: { city: "Austin", stateProvince: "TX", countryCode: "US" }
    });
  });

  it("keeps the country of a vendor with no address, which an order needs", () => {
    expect(
      rampVendorDetails(vendor({ country: "US", state: "NJ" }), []).address
    ).toMatchObject({ stateProvince: "NJ", countryCode: "US", city: null });
    expect(rampVendorDetails(vendor(), [])).toEqual({
      contact: null,
      address: null
    });
  });
});
