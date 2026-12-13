// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  describeMissingVendorFields,
  pickVendorAddresses,
  pickVendorContacts,
  resolveVendorContact
} from "./parties";

const party = (
  over: Partial<Parameters<typeof describeMissingVendorFields>[0]>
) =>
  ({
    id: "sup_1",
    name: "Deep Space RF",
    country: "US",
    contact: {
      email: "aosei@dsrf.com",
      firstName: null,
      lastName: null,
      phone: null
    },
    // A US country with no state is INCOMPLETE (Ramp: 400 DEVELOPER_7080), so
    // the default fixture carries one — otherwise "nothing is missing" cases
    // would silently be testing a party that really is missing something.
    address: { stateProvince: "VA" },
    ...over
  }) as Parameters<typeof describeMissingVendorFields>[0];

describe("pickVendorContacts", () => {
  /**
   * A spend-vendor create needs `business_vendor_contacts.email` — Ramp rejects
   * both a create with no contact and one whose contact carries no email
   * (`DEVELOPER_7001 "Missing data for required field"`, verified live
   * 2026-09-26). So a supplier with no purchasing contact could not be created
   * at all, and every bill for it failed, even when the supplier plainly had one
   * contact with an address on file.
   */
  it("takes the FIRST when several are emailable", () => {
    // Deliberately not a refusal. Demanding exactly one blocked the push over a
    // choice nobody had made, and a human picking between two colleagues would
    // be just as arbitrary. Setting the purchasing contact overrides this.
    const sole = pickVendorContacts([
      { supplierId: "sup_1", email: "a@dsrf.com" },
      { supplierId: "sup_1", email: "b@dsrf.com" }
    ]);

    expect(sole.get("sup_1")?.email).toBe("a@dsrf.com");
  });

  it("ignores contacts with no usable email, and can still find a sole one", () => {
    // Three contacts but only one reachable ⇒ unambiguous.
    const sole = pickVendorContacts([
      { supplierId: "sup_1", email: null },
      { supplierId: "sup_1", email: "   " },
      { supplierId: "sup_1", email: "only@dsrf.com" }
    ]);

    expect(sole.get("sup_1")?.email).toBe("only@dsrf.com");
  });
});

describe("describeMissingVendorFields", () => {
  /**
   * The message this replaces read "its supplier has no Ramp spend vendor (a
   * create needs a name, email and country)" — it named neither the supplier nor
   * which of the three was actually absent, so acting on it meant querying the
   * database.
   */
  it("lists every missing field, not just the first", () => {
    const message = describeMissingVendorFields(
      party({ contact: null, country: null })
    );

    expect(message).toContain("a contact email");
    expect(message).toContain("a country");
  });

  it("falls back to the id when the supplier has no name", () => {
    const message = describeMissingVendorFields(
      party({ name: "", contact: null })
    );

    expect(message).toContain("sup_1");
    expect(message).toContain("a name");
  });
});

describe("describeMissingVendorFields — the US state rule", () => {
  /**
   * Verified live 2026-09-28: `US` with no `state` is refused
   * `400 DEVELOPER_7080 "State is required for US"`, while `GB` with no state is
   * accepted (200). Before this the message fell through to "see the provider
   * error on the previous attempt" — true, and useless to whoever has to fix the
   * supplier record.
   */
  it("names the missing US state", () => {
    const message = describeMissingVendorFields(
      party({ country: "US", address: null })
    );

    expect(message).toContain("state");
    expect(message).toContain("Deep Space RF");
    expect(message).not.toContain("provider error");
  });

  it("is satisfied by a US location that HAS a state", () => {
    const message = describeMissingVendorFields(
      party({
        country: "US",
        address: { stateProvince: "VA" }
      } as never)
    );

    expect(message).not.toContain("state");
    expect(message).toContain("provider error");
  });
});

describe("resolveVendorContact", () => {
  const purchasing = {
    email: null,
    firstName: "Ama",
    lastName: "Osei",
    mobilePhone: "+1-555-0100",
    homePhone: null,
    workPhone: null
  };
  const emailable = {
    email: "billing@dsrf.com",
    firstName: "Kofi",
    lastName: "Mensah",
    mobilePhone: null,
    homePhone: null,
    workPhone: "+1-555-0199"
  };

  /**
   * The bug: the fallback was applied PER FIELD, so a purchasing contact with a
   * name but no email produced `email` from the fallback contact and
   * `firstName`/`lastName` from the purchasing one. The Ramp vendor named Ama and
   * mailed Kofi — permanently, because a spend vendor is create-once.
   */
  it("takes the WHOLE fallback contact, never a field from each", () => {
    const contact = resolveVendorContact(purchasing, emailable);

    expect(contact).toEqual({
      email: "billing@dsrf.com",
      firstName: "Kofi",
      lastName: "Mensah",
      phone: "+1-555-0199"
    });
  });

  it("keeps the purchasing contact whole when it is emailable", () => {
    const contact = resolveVendorContact(
      { ...purchasing, email: "ama@dsrf.com" },
      emailable
    );

    expect(contact).toEqual({
      email: "ama@dsrf.com",
      firstName: "Ama",
      lastName: "Osei",
      phone: "+1-555-0100"
    });
  });

  it("is null when neither row carries anything identifying", () => {
    expect(
      resolveVendorContact(
        {
          email: null,
          firstName: null,
          lastName: null,
          mobilePhone: null,
          homePhone: null,
          workPhone: null
        },
        undefined
      )
    ).toBeNull();
    expect(resolveVendorContact(null, undefined)).toBeNull();
  });
});

describe("pickVendorAddresses", () => {
  const us = (stateProvince: string | null) => ({
    supplierId: "sup_1",
    countryCode: "US",
    stateProvince
  });

  /**
   * Two US locations, one with a state and one without. The old picker only
   * upgraded an incumbent with NO country, so it kept whichever Postgres returned
   * first — and `describeMissingVendorFields` then reported "needs a two-letter
   * state on its US location" even though a complete location existed. With no
   * ORDER BY on the read, the answer also flipped between runs.
   */
  it("prefers the US location that HAS a state, in either input order", () => {
    expect(pickVendorAddresses([us(null), us("VA")]).get("sup_1")).toEqual(
      us("VA")
    );
    expect(pickVendorAddresses([us("VA"), us(null)]).get("sup_1")).toEqual(
      us("VA")
    );
  });
});
