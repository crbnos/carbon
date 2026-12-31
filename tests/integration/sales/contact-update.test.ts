// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A JSON caller has no `undefined`: it leaves a contact field out to keep it
// and sends null to clear it. The contact and its link to the customer or
// supplier are written together, or not at all. The write bypasses RLS, so the
// update itself keeps out another party's contact and another company's
// location.

import "~/modules/carbon.server";
import { type Company, seed } from "@tests/helpers/company";
import { raceBehindRowLock } from "@tests/helpers/row-lock-race";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import { SUPPLIER_CONTACT_EMAIL_REQUIRED } from "~/modules/purchasing/purchasing.models";
import { updateSupplierContact } from "~/modules/purchasing/purchasing.server";
import { CUSTOMER_CONTACT_EMAIL_REQUIRED } from "~/modules/sales/sales.models";
import { updateCustomerContact } from "~/modules/sales/sales.server";
import { action as saveCustomerContactForm } from "~/routes/x+/customer+/$customerId.contacts.$customerContactId";
import { action as saveSupplierContactForm } from "~/routes/x+/supplier+/$supplierId.contacts.$supplierContactId";
import { customFieldsPlugin } from "~/services/custom-fields.server";

type Party = "customer" | "supplier";

const other = (party: Party): Party =>
  party === "customer" ? "supplier" : "customer";

/** A contact "Ada Lovelace" with a title and no email, linked to the party
 *  at its first location; a second location to move it to. */
async function contact(
  company: Company,
  party: Party,
  person: { lastName?: string | null; email?: string | null } = {}
) {
  const id = (key: string) => `${company.prefix}-${party}-${key}`;
  const partyId =
    party === "customer" ? company.customerId : company.supplierId;
  await seed(company, async (trx) => {
    await trx
      .insertInto("contact")
      .values({
        id: id("person"),
        firstName: "Ada",
        lastName: "Lovelace",
        title: "Buyer",
        ...person,
        isCustomer: party === "customer",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("address")
      .values([
        { id: id("address-1"), companyId: company.companyId },
        { id: id("address-2"), companyId: company.companyId }
      ])
      .execute();
    for (const n of [1, 2]) {
      const location = {
        id: id(`location-${n}`),
        addressId: id(`address-${n}`),
        name: `Plant ${n}`,
        companyId: company.companyId
      };
      if (party === "customer") {
        await trx
          .insertInto("customerLocation")
          .values({ ...location, customerId: partyId })
          .execute();
      } else {
        await trx
          .insertInto("supplierLocation")
          .values({ ...location, supplierId: partyId })
          .execute();
      }
    }
    const link = {
      id: id("link"),
      contactId: id("person"),
      companyId: company.companyId,
      customFields: JSON.stringify({ grade: "A", region: "North" })
    };
    if (party === "customer") {
      await trx
        .insertInto("customerContact")
        .values({
          ...link,
          customerId: partyId,
          customerLocationId: id("location-1")
        })
        .execute();
    } else {
      await trx
        .insertInto("supplierContact")
        .values({
          ...link,
          supplierId: partyId,
          supplierLocationId: id("location-1")
        })
        .execute();
    }
  });
  return {
    contactId: id("person"),
    linkId: id("link"),
    first: id("location-1"),
    second: id("location-2")
  };
}

async function stored(company: Company, party: Party, contactId: string) {
  const person = await company.db
    .selectFrom("contact")
    .select(["firstName", "lastName", "title", "email"])
    .where("id", "=", contactId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const link =
    party === "customer"
      ? await company.db
          .selectFrom("customerContact")
          .select(["customerLocationId as locationId", "customFields"])
          .where("contactId", "=", contactId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      : await company.db
          .selectFrom("supplierContact")
          .select(["supplierLocationId as locationId", "customFields"])
          .where("contactId", "=", contactId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow();
  return { ...person, ...link };
}

/** Links the contact to a second customer or supplier too, as a quoting
 *  integration does when it reuses a contact it finds by email. */
async function linkToTwin(
  company: Company,
  party: Party,
  contactId: string,
  locationId: string | null = null
) {
  const twinId = `${company.prefix}-${party}-twin`;
  const twin = {
    id: twinId,
    readableId: twinId,
    name: twinId,
    companyId: company.companyId
  };
  const link = {
    id: `${twinId}-link`,
    contactId,
    companyId: company.companyId,
    customFields: JSON.stringify({ grade: "A" })
  };
  await seed(company, async (trx) => {
    if (party === "customer") {
      await trx.insertInto("customer").values(twin).execute();
      await trx
        .insertInto("customerContact")
        .values({ ...link, customerId: twinId, customerLocationId: locationId })
        .execute();
    } else {
      await trx.insertInto("supplier").values(twin).execute();
      await trx
        .insertInto("supplierContact")
        .values({ ...link, supplierId: twinId, supplierLocationId: locationId })
        .execute();
    }
  });
  return link.id;
}

/** The contact's links by id, each with its location and custom fields. */
async function links(company: Company, party: Party, contactId: string) {
  const rows =
    party === "customer"
      ? await company.db
          .selectFrom("customerContact")
          .select(["id", "customerLocationId as at", "customFields"])
          .where("contactId", "=", contactId)
          .where("companyId", "=", company.companyId)
          .execute()
      : await company.db
          .selectFrom("supplierContact")
          .select(["id", "supplierLocationId as at", "customFields"])
          .where("contactId", "=", contactId)
          .where("companyId", "=", company.companyId)
          .execute();
  return Object.fromEntries(
    rows.map(({ id, at, customFields }) => [id, { at, customFields }])
  );
}

type Ctx = Parameters<typeof updateCustomerContact>[0];

const PAGES = {
  customer: { module: "Sales", page: "sales.customers", level: "Edit" },
  supplier: {
    module: "Purchasing",
    page: "purchasing.suppliers",
    level: "Edit"
  }
} as const;

const ROUTES = {
  customer: saveCustomerContactForm,
  supplier: saveSupplierContactForm
};

/** Each party's update, with its location under the party's own key. */
const updates = {
  customer: (
    ctx: Ctx,
    contactId: string,
    fields: Record<string, string | null | undefined>,
    locationId?: string,
    customFields?: Record<string, string>,
    linkId?: string
  ) =>
    updateCustomerContact(ctx, {
      contactId,
      contact: fields,
      ...(locationId ? { customerLocationId: locationId } : {}),
      ...(customFields ? { customFields } : {}),
      ...(linkId ? { customerContactId: linkId } : {})
    }),
  supplier: (
    ctx: Ctx,
    contactId: string,
    fields: Record<string, string | null | undefined>,
    locationId?: string,
    customFields?: Record<string, string>,
    linkId?: string
  ) =>
    updateSupplierContact(ctx, {
      contactId,
      contact: fields,
      ...(locationId ? { supplierLocationId: locationId } : {}),
      ...(customFields ? { customFields } : {}),
      ...(linkId ? { supplierContactId: linkId } : {})
    })
};

const ADA = {
  firstName: "Ada",
  lastName: "Lovelace",
  title: "Buyer",
  email: null,
  customFields: { grade: "A", region: "North" }
};

describe.each(["customer", "supplier"] as const)(
  "a %s contact update",
  (party) => {
    // An API caller clears with null; the app's form sends a blank field as
    // undefined.
    test.for([
      ["null", null],
      ["a blank form field", undefined]
    ] as const)(
      "clears a field sent as %s and keeps one left out",
      async ([, blank], { as, company }) => {
        const { contactId, first } = await contact(company, party);

        const result = await updates[party](as.system(), contactId, {
          title: blank
        });

        expect(result).toBeOk({ id: contactId });
        expect(await stored(company, party, contactId)).toEqual({
          ...ADA,
          title: null,
          locationId: first
        });
      }
    );

    // The edit form sends only the custom fields the person changed.
    test.for([
      ["merges the custom field changed", { grade: "B" }, "B"],
      ["keeps every custom field when none changed", {}, "A"]
    ] as const)(
      "from an edit form, %s and clears a blank field",
      async ([, changed, grade], { as, company }) => {
        const { contactId, first } = await contact(company, party);
        const request = new Request(`http://localhost/x/${party}/contacts`, {
          method: "POST",
          body: new FormData()
        });
        const pg = company.db.withPlugin(customFieldsPlugin(() => request));

        const result = await updates[party](
          as.system({ pg }),
          contactId,
          { title: undefined },
          undefined,
          changed
        );

        expect(result).toBeOk({ id: contactId });
        expect(await stored(company, party, contactId)).toEqual({
          ...ADA,
          title: null,
          locationId: first,
          customFields: { grade, region: "North" }
        });
      }
    );

    // A billing sync sends "" for a name it does not have.
    test("stores a blank name as no name, so the contact goes by its email", async ({
      as,
      company
    }) => {
      const { contactId } = await contact(company, party, {
        email: "ada@example.com"
      });

      const result = await updates[party](as.system(), contactId, {
        firstName: "",
        lastName: " ",
        title: "  "
      });

      expect(result).toBeOk({ id: contactId });
      expect(
        await company.db
          .selectFrom("contact")
          .select(["firstName", "lastName", "title", "fullName"])
          .where("id", "=", contactId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).toEqual({
        firstName: null,
        lastName: null,
        title: null,
        fullName: "ada@example.com"
      });
    });

    // The email setting of the other side holds for a contact linked to it.
    test.for([
      ["refuses", true],
      ["saves", false]
    ] as const)(
      `%s an email cleared while ${other(party)} contacts need one, linked to a ${other(party)}: %s`,
      async ([, linked], { as, company }) => {
        const { contactId } = await contact(company, party, {
          email: "ada@example.com"
        });
        if (linked) await linkToTwin(company, other(party), contactId);
        await company.db
          .updateTable("companySettings")
          .set(
            party === "customer"
              ? { requireSupplierContactEmail: true }
              : { requireCustomerContactEmail: true }
          )
          .where("id", "=", company.companyId)
          .execute();

        const result = await updates[party](as.system(), contactId, {
          email: null
        });

        if (linked) {
          expect(result).toBeRefused({
            category: "rule",
            message:
              party === "customer"
                ? SUPPLIER_CONTACT_EMAIL_REQUIRED
                : CUSTOMER_CONTACT_EMAIL_REQUIRED
          });
        } else {
          expect(result).toBeOk({ id: contactId });
        }
        expect((await stored(company, party, contactId)).email).toBe(
          linked ? "ada@example.com" : null
        );
      }
    );

    test("refuses to leave a contact with no name and no email, and moves no location", async ({
      as,
      company
    }) => {
      const { contactId, first, second } = await contact(company, party);

      const result = await updates[party](
        as.system(),
        contactId,
        { firstName: null, lastName: null, email: null },
        second
      );

      expect(result).toBeRefused({
        category: "rule",
        message: "Enter a name or an email"
      });
      expect(await stored(company, party, contactId)).toEqual({
        ...ADA,
        locationId: first
      });
    });

    test(`refuses a contact of a ${other(party)}`, async ({ as, company }) => {
      const { contactId } = await contact(company, other(party));

      const result = await updates[party](as.system(), contactId, {
        title: null
      });

      expect(result).toBeRefused({
        category: "notFound",
        message: `No ${party} contact has this contact id`
      });
      expect((await stored(company, other(party), contactId)).title).toBe(
        "Buyer"
      );
    });

    test("refuses a location of another company", async ({
      as,
      company,
      otherCompany
    }) => {
      const { contactId, first } = await contact(company, party);
      const foreign = await contact(otherCompany, party);

      const result = await updates[party](
        as.system(),
        contactId,
        { title: null },
        foreign.second
      );

      expect(result).toBeRefused({
        category: "rule",
        message: "Location not found"
      });
      expect(await stored(company, party, contactId)).toEqual({
        ...ADA,
        locationId: first
      });
    });

    test(`moves the contact at the location's ${party} only`, async ({
      as,
      company
    }) => {
      const { contactId, linkId, second } = await contact(company, party);
      const twinLinkId = await linkToTwin(company, party, contactId);

      const result = await updates[party](as.system(), contactId, {}, second);

      expect(result).toBeOk({ id: contactId });
      expect(await links(company, party, contactId)).toEqual({
        [linkId]: { at: second, customFields: ADA.customFields },
        [twinLinkId]: { at: null, customFields: { grade: "A" } }
      });
    });

    // The edit form names the link it opened and sends its location back,
    // here one of the other party's that an earlier save put on both links.
    test(`saves the link named, not the one of the location's ${party}`, async ({
      as,
      company
    }) => {
      const { contactId, linkId, first } = await contact(company, party);
      const twinLinkId = await linkToTwin(company, party, contactId, first);

      const result = await updates[party](
        as.system(),
        contactId,
        {},
        first,
        { grade: "B" },
        twinLinkId
      );

      expect(result).toBeOk({ id: contactId });
      expect(await links(company, party, contactId)).toEqual({
        [linkId]: { at: first, customFields: ADA.customFields },
        [twinLinkId]: { at: first, customFields: { grade: "B" } }
      });
    });

    test(`moves the link named to its own ${party}'s other location`, async ({
      as,
      company
    }) => {
      const { contactId, linkId, first, second } = await contact(
        company,
        party
      );
      const twinLinkId = await linkToTwin(company, party, contactId, first);

      const result = await updates[party](
        as.system(),
        contactId,
        {},
        second,
        undefined,
        linkId
      );

      expect(result).toBeOk({ id: contactId });
      expect(await links(company, party, contactId)).toEqual({
        [linkId]: { at: second, customFields: ADA.customFields },
        [twinLinkId]: { at: first, customFields: { grade: "A" } }
      });
    });

    test(`the edit form saves the ${party}'s own link`, async ({ company }) => {
      const { contactId, linkId, first } = await contact(company, party);
      const twinLinkId = await linkToTwin(company, party, contactId, first);
      const { headers } = await employeeSession(company, [PAGES[party]]);
      const body = new URLSearchParams({
        id: twinLinkId,
        contactId,
        firstName: "Ada",
        [`${party}LocationId`]: first,
        "custom-grade": "B"
      });

      const saved = ROUTES[party]({
        request: new Request(
          `http://localhost/x/${party}/twin/contacts/${twinLinkId}`,
          { method: "POST", headers, body }
        ),
        params: {
          [`${party}Id`]: "twin",
          [`${party}ContactId`]: twinLinkId
        },
        context: {}
      } as never);

      // The route answers a save with a redirect to the list, thrown.
      await expect(saved).rejects.toMatchObject({ status: 302 });
      const after = await links(company, party, contactId);
      expect(after[linkId]).toEqual({
        at: first,
        customFields: ADA.customFields
      });
      expect(after[twinLinkId]).toMatchObject({
        at: first,
        customFields: { grade: "B" }
      });
    });

    test("saves custom fields sent alone on the link named only", async ({
      as,
      company
    }) => {
      const { contactId, linkId, first } = await contact(company, party);
      const twinLinkId = await linkToTwin(company, party, contactId);

      const result = await updates[party](
        as.system(),
        contactId,
        {},
        undefined,
        { grade: "B" },
        twinLinkId
      );

      expect(result).toBeOk({ id: contactId });
      expect(await links(company, party, contactId)).toEqual({
        [linkId]: { at: first, customFields: ADA.customFields },
        [twinLinkId]: { at: null, customFields: { grade: "B" } }
      });
    });

    test(`refuses to move the link named to another ${party}'s location`, async ({
      as,
      company
    }) => {
      const { contactId, linkId, first, second } = await contact(
        company,
        party
      );
      const twinLinkId = await linkToTwin(company, party, contactId, first);

      const result = await updates[party](
        as.system(),
        contactId,
        { title: null },
        second,
        undefined,
        twinLinkId
      );

      expect(result).toBeRefused({
        category: "rule",
        message: "Location not found"
      });
      expect((await stored(company, party, contactId)).title).toBe("Buyer");
      expect(await links(company, party, contactId)).toEqual({
        [linkId]: { at: first, customFields: ADA.customFields },
        [twinLinkId]: { at: first, customFields: { grade: "A" } }
      });
    });

    test("refuses a link that is not the contact's", async ({
      as,
      company,
      otherCompany
    }) => {
      const { contactId } = await contact(company, party);
      const foreign = await contact(otherCompany, party);

      const result = await updates[party](
        as.system(),
        contactId,
        { title: null },
        undefined,
        undefined,
        foreign.linkId
      );

      expect(result).toBeRefused({
        category: "notFound",
        message: `${party === "customer" ? "Customer" : "Supplier"} contact not found`
      });
      expect((await stored(company, party, contactId)).title).toBe("Buyer");
    });

    // Each clear alone leaves a name or an email; both together leave neither.
    test("refuses the second of two updates that together clear the name and the email", async ({
      as,
      company,
      connect
    }) => {
      const { contactId } = await contact(company, party, {
        lastName: null,
        email: "ada@example.com"
      });

      const results = await raceBehindRowLock(
        connect,
        { table: "contact", id: contactId },
        ([{ firstName: null }, { email: null }] as const).map(
          (fields) => (db: Company["db"]) =>
            updates[party](as.system({ pg: db }), contactId, fields)
        )
      );

      expect(
        results.map((result) => (result.isErr() ? result.error.message : "ok"))
      ).toEqual(expect.arrayContaining(["Enter a name or an email", "ok"]));
      const after = await stored(company, party, contactId);
      expect([
        ["Ada", null],
        [null, "ada@example.com"]
      ]).toContainEqual([after.firstName, after.email]);
    });
  }
);
