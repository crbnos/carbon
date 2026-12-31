// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A supplier's or customer's update over the API refuses what its edit form
// cannot send: another company's record, a location or contact that is not
// the invoice-to or ship-to party's, an exemption without a reason, a changed
// id. A location or contact the form sends back with a changed party is
// cleared, not refused.

import "~/modules/carbon.server";
import { clientRefusing } from "@tests/helpers/callers";
import { type Company, createEmployee, seed } from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { employeeSession } from "@tests/helpers/session";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  updateSupplier,
  updateSupplierPayment,
  updateSupplierShipping,
  updateSupplierTax
} from "~/modules/purchasing/purchasing.server";
import {
  updateCustomer,
  updateCustomerPayment,
  updateCustomerShipping,
  updateCustomerTax
} from "~/modules/sales/sales.server";
import { action as saveCustomerPaymentForm } from "~/routes/x+/customer+/$customerId.payments";
import { action as saveCustomerShippingForm } from "~/routes/x+/customer+/$customerId.shipping";
import { action as saveSupplierPaymentForm } from "~/routes/x+/supplier+/$supplierId.payments";
import { action as saveSupplierShippingForm } from "~/routes/x+/supplier+/$supplierId.shipping";

type Side = "supplier" | "customer";
type Ctx = Parameters<typeof updateCustomer>[0];
type Row = Record<string, unknown>;

/** Another party of the company ("payee") and the company's own party, each
 *  with a location and a contact; a payment term, a shipping method and a tax
 *  code. */
async function partners(company: Company, side: Side) {
  const { prefix, companyId } = company;
  const id = (key: string) => `${prefix}-${side}-${key}`;
  const owner = side === "supplier" ? company.supplierId : company.customerId;
  const payee = id("payee");
  const party = (key: string) => ({
    location: id(`${key}-location`),
    contact: id(`${key}-contact`)
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto(side as "supplier")
      .values({ id: payee, readableId: payee, name: payee, companyId })
      .execute();
    for (const table of [`${side}Payment`, `${side}Shipping`, `${side}Tax`]) {
      await trx
        .insertInto(table as "supplierPayment")
        .values({ [`${side}Id`]: owner, companyId } as never)
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
    const lookup = { companyId, createdBy: "system" };
    await trx
      .insertInto("paymentTerm")
      .values({ id: id("term"), name: "Net 30", ...lookup })
      .execute();
    await trx
      .insertInto("shippingMethod")
      .values({ id: id("method"), name: "Ground", ...lookup })
      .execute();
    await trx
      .insertInto("taxCode")
      .values({ id: id("tax"), name: "Standard", ...lookup })
      .execute();
    for (const [key, partyId] of [
      ["own", owner],
      ["payee", payee]
    ] as const) {
      await trx
        .insertInto("address")
        .values({ id: id(`${key}-address`), companyId })
        .execute();
      await trx
        .insertInto(`${side}Location` as "supplierLocation")
        .values({
          id: id(`${key}-location`),
          addressId: id(`${key}-address`),
          name: key,
          [`${side}Id`]: partyId,
          companyId
        } as never)
        .execute();
      await trx
        .insertInto("contact")
        .values({
          id: id(`${key}-person`),
          firstName: key,
          email: `${key}@example.com`,
          companyId
        })
        .execute();
      await trx
        .insertInto(`${side}Contact` as "supplierContact")
        .values({
          id: id(`${key}-contact`),
          contactId: id(`${key}-person`),
          [`${side}Id`]: partyId,
          companyId
        } as never)
        .execute();
    }
  });
  return {
    owner,
    payee,
    own: party("own"),
    payeeAt: party("payee"),
    term: id("term"),
    method: id("method"),
    taxCode: id("tax")
  };
}

type Partners = Awaited<ReturnType<typeof partners>>;

const DEFAULTS = {
  supplierPayment: {
    side: "supplier",
    party: "invoiceSupplierId",
    location: "invoiceSupplierLocationId",
    contact: "invoiceSupplierContactId",
    lookup: ["paymentTermId", (p: Partners) => p.term, "payment term"],
    label: "Invoice",
    update: (ctx: Ctx, fields: Row) =>
      updateSupplierPayment(ctx, fields as never)
  },
  supplierShipping: {
    side: "supplier",
    party: "shippingSupplierId",
    location: "shippingSupplierLocationId",
    contact: "shippingSupplierContactId",
    lookup: ["shippingMethodId", (p: Partners) => p.method, "shipping method"],
    label: "Shipping",
    update: (ctx: Ctx, fields: Row) =>
      updateSupplierShipping(ctx, fields as never)
  },
  customerPayment: {
    side: "customer",
    party: "invoiceCustomerId",
    location: "invoiceCustomerLocationId",
    contact: "invoiceCustomerContactId",
    lookup: ["paymentTermId", (p: Partners) => p.term, "payment term"],
    label: "Invoice",
    update: (ctx: Ctx, fields: Row) =>
      updateCustomerPayment(ctx, fields as never)
  },
  customerShipping: {
    side: "customer",
    party: "shippingCustomerId",
    location: "shippingCustomerLocationId",
    contact: "shippingCustomerContactId",
    lookup: ["shippingMethodId", (p: Partners) => p.method, "shipping method"],
    label: "Shipping",
    update: (ctx: Ctx, fields: Row) =>
      updateCustomerShipping(ctx, fields as never)
  }
} as const;

async function readRow(
  company: Company,
  table: string,
  key: [column: string, id: string]
) {
  const { rows } = await sql<Row>`
    SELECT * FROM ${sql.table(table)}
    WHERE ${sql.ref(key[0])} = ${key[1]}
      AND "companyId" = ${company.companyId}`.execute(company.db);
  return rows[0];
}

describe.each(Object.entries(DEFAULTS))("%s", (table, config) => {
  const { side, party, location, contact, label, update } = config;
  const [lookupColumn, lookupOf, lookupName] = config.lookup;
  const owner = `${side}Id`;
  const read = (company: Company, p: Partners) =>
    readRow(company, table, [owner, p.owner]);
  const save = (ctx: Ctx, p: Partners, fields: Row) =>
    update(ctx, { [owner]: p.owner, ...fields });
  const saveTo = async (company: Company, p: Partners, fields: Row) => {
    await company.db
      .updateTable(table as "supplierPayment")
      .set(fields as never)
      .where(owner as "supplierId", "=", p.owner)
      .where("companyId", "=", company.companyId)
      .execute();
  };
  const notFor = (noun: string) =>
    `${label} ${noun} not found for the ${label.toLowerCase()} ${side}`;

  test.for(["location", "contact"] as const)(
    "refuses a %s of another company",
    async (noun, { as, company, otherCompany }) => {
      const p = await partners(company, side);
      const foreign = await partners(otherCompany, side);
      const column = noun === "location" ? location : contact;

      const result = await save(as.system(), p, {
        [column]: foreign.own[noun]
      });

      expect(result).toBeRefused({
        category: "notFound",
        message: notFor(noun)
      });
      expect(await read(company, p)).toMatchObject({ [column]: null });
    }
  );

  test.for(["location", "contact"] as const)(
    `refuses a %s of another ${side} than the ${label.toLowerCase()} ${side}`,
    async (noun, { as, company }) => {
      const p = await partners(company, side);
      const column = noun === "location" ? location : contact;

      const result = await save(as.system(), p, {
        [column]: p.payeeAt[noun]
      });

      expect(result).toBeRefused({
        category: "notFound",
        message: notFor(noun)
      });
      expect(await read(company, p)).toMatchObject({ [column]: null });
    }
  );

  test(`saves the ${label.toLowerCase()} ${side} with its location and contact`, async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    const fields = {
      [party]: p.payee,
      [location]: p.payeeAt.location,
      [contact]: p.payeeAt.contact
    };

    expect(await save(as.system(), p, fields)).toBeOk();

    expect(await read(company, p)).toMatchObject(fields);
  });

  test(`saves the ${side}'s own location and contact with no ${label.toLowerCase()} ${side}`, async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    const fields = {
      [location]: p.own.location,
      [contact]: p.own.contact
    };

    await saveTo(company, p, { [party]: null });

    expect(await save(as.system(), p, fields)).toBeOk();

    expect(await read(company, p)).toMatchObject({ [party]: null, ...fields });
  });

  // The edit forms post the location and contact they still show.
  test.for([
    ["left out", false],
    ["sent back", true]
  ] as const)(
    `clears the location and contact %s when the ${label.toLowerCase()} ${side} changes`,
    async ([, sentBack], { as, company }) => {
      const p = await partners(company, side);
      const before = {
        [location]: p.payeeAt.location,
        [contact]: p.payeeAt.contact
      };

      for (const next of [p.owner, null]) {
        await saveTo(company, p, { [party]: p.payee, ...before });
        const result = await save(as.system(), p, {
          [party]: next,
          ...(sentBack ? before : {})
        });

        expect(result).toBeOk();
        expect(await read(company, p)).toMatchObject({
          [party]: next,
          [location]: null,
          [contact]: null
        });
      }
    }
  );

  test(`keeps the location when the ${side} itself is named ${label.toLowerCase()} ${side}`, async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    await saveTo(company, p, { [party]: null, [location]: p.own.location });

    expect(await save(as.system(), p, { [party]: p.owner })).toBeOk();

    expect(await read(company, p)).toMatchObject({
      [party]: p.owner,
      [location]: p.own.location
    });
  });

  test(`refuses a ${lookupName} of another company`, async ({
    as,
    company,
    otherCompany
  }) => {
    const p = await partners(company, side);
    const foreign = await partners(otherCompany, side);

    const result = await save(as.system(), p, {
      [lookupColumn]: lookupOf(foreign)
    });

    expect(result).toBeRefused({ category: "notFound" });
    expect(await read(company, p)).toMatchObject({ [lookupColumn]: null });
  });

  // Deleting a payment term or shipping method marks it inactive; the form
  // offers only active ones but shows one already stored.
  test(`refuses a deleted ${lookupName} and keeps one stored`, async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    const deleted = lookupOf(p);
    await company.db
      .updateTable(
        lookupColumn === "paymentTermId" ? "paymentTerm" : "shippingMethod"
      )
      .set({ active: false })
      .where("id", "=", deleted)
      .execute();

    expect(await save(as.system(), p, { [lookupColumn]: deleted })).toBeRefused(
      {
        category: "notFound",
        message: `The ${lookupName} could not be found. It may have been deleted, or it belongs to another company.`
      }
    );
    expect(await read(company, p)).toMatchObject({ [lookupColumn]: null });

    await saveTo(company, p, { [lookupColumn]: deleted });
    expect(
      await save(as.system(), p, { [lookupColumn]: deleted, [party]: p.payee })
    ).toBeOk();
    expect(await read(company, p)).toMatchObject({
      [lookupColumn]: deleted,
      [party]: p.payee
    });
  });

  test(`refuses a ${side} of another company`, async ({
    as,
    company,
    otherCompany
  }) => {
    const p = await partners(company, side);
    const foreign = await partners(otherCompany, side);

    const result = await update(as.system(), {
      [owner]: foreign.owner,
      [lookupColumn]: lookupOf(p)
    });

    expect(result).toBeRefused({
      category: "notFound",
      message: `${side === "supplier" ? "Supplier" : "Customer"} not found`
    });
    expect(
      await readRow(otherCompany, table, [owner, foreign.owner])
    ).toMatchObject({ [lookupColumn]: null });
  });

  // The location is checked against the party read; a party changed before
  // the write would leave it on a party it is not of.
  test(`refuses a location saved while the ${label.toLowerCase()} ${side} changed`, async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    await saveTo(company, p, { [party]: p.payee });
    let changed = false;
    const system = clientRefusing(async ({ method, path }) => {
      if (method === "PATCH" && path === table && !changed) {
        changed = true;
        await saveTo(company, p, { [party]: null });
      }
      return false;
    });

    const result = await save(as.system({ system }), p, {
      [location]: p.payeeAt.location
    });

    expect(result).toBeRefused({ category: "conflict" });
    expect(await read(company, p)).toMatchObject({
      [party]: null,
      [location]: null
    });
  });
});

const PARTY_FORMS = {
  supplier: {
    page: { module: "Purchasing", page: "purchasing.suppliers", level: "Edit" },
    payments: { route: saveSupplierPaymentForm, table: "supplierPayment" },
    shipping: { route: saveSupplierShippingForm, table: "supplierShipping" }
  },
  customer: {
    page: { module: "Sales", page: "sales.customers", level: "Edit" },
    payments: { route: saveCustomerPaymentForm, table: "customerPayment" },
    shipping: { route: saveCustomerShippingForm, table: "customerShipping" }
  }
} as const;

describe.each([
  ["supplier", "payments"],
  ["supplier", "shipping"],
  ["customer", "payments"],
  ["customer", "shipping"]
] as const)("the %s %s form", (side, form) => {
  const Side = side === "supplier" ? "Supplier" : "Customer";
  const { page } = PARTY_FORMS[side];
  const { route, table } = PARTY_FORMS[side][form];
  const role = form === "payments" ? `invoice${Side}` : `shipping${Side}`;
  const lookup = (p: Partners): Record<string, string> =>
    form === "payments"
      ? { paymentTermId: p.term }
      : { shippingMethodId: p.method };

  // The form keeps showing the location and contact of the party it had, and
  // posts them with the party it now names.
  test("clears the location and contact of a party it blanks", async ({
    company
  }) => {
    const p = await partners(company, side);
    await company.db
      .updateTable(table)
      .set({
        [`${role}Id`]: p.payee,
        [`${role}LocationId`]: p.payeeAt.location,
        [`${role}ContactId`]: p.payeeAt.contact
      } as never)
      .where(`${side}Id` as "supplierId", "=", p.owner)
      .where("companyId", "=", company.companyId)
      .execute();
    const { headers } = await employeeSession(company, [page]);
    const body = new URLSearchParams({
      [`${side}Id`]: p.owner,
      [`${role}Id`]: "",
      [`${role}LocationId`]: p.payeeAt.location,
      [`${role}ContactId`]: p.payeeAt.contact,
      ...lookup(p)
    });

    const saved = route({
      request: new Request(`http://localhost/x/${side}/${p.owner}/${form}`, {
        method: "POST",
        headers,
        body
      }),
      params: { [`${side}Id`]: p.owner },
      context: {}
    } as never);

    await expect(saved).rejects.toMatchObject({ status: 302 });
    expect(await readRow(company, table, [`${side}Id`, p.owner])).toMatchObject(
      {
        [`${role}Id`]: null,
        [`${role}LocationId`]: null,
        [`${role}ContactId`]: null,
        ...lookup(p)
      }
    );
  });
});

const TAX = {
  supplier: (ctx: Ctx, fields: Row) => updateSupplierTax(ctx, fields as never),
  customer: (ctx: Ctx, fields: Row) => updateCustomerTax(ctx, fields as never)
};

describe.each(["supplier", "customer"] as const)("a %s tax update", (side) => {
  const owner = `${side}Id`;
  const table = `${side}Tax`;
  const reasonRequired = "Exemption reason is required when tax exempt";
  const read = (company: Company, p: Partners) =>
    readRow(company, table, [owner, p.owner]);
  const save = (ctx: Ctx, p: Partners, fields: Row) =>
    TAX[side](ctx, { [owner]: p.owner, ...fields });
  const stored = (company: Company, p: Partners, fields: Row) =>
    company.db
      .updateTable(table as "supplierTax")
      .set(fields as never)
      .where(owner as "supplierId", "=", p.owner)
      .where("companyId", "=", company.companyId)
      .execute();

  test("refuses an exemption with the reason cleared", async ({
    as,
    company
  }) => {
    const p = await partners(company, side);

    const result = await save(as.system(), p, {
      taxExempt: true,
      taxExemptionReason: null
    });

    expect(result).toBeRefused({ category: "rule", message: reasonRequired });
    expect(await read(company, p)).toMatchObject({ taxExempt: false });
  });

  test.for([
    ["refuses", null],
    ["saves", "Resale"]
  ] as const)(
    "%s an exemption sent alone over a stored reason of %s",
    async ([verdict, reason], { as, company }) => {
      const p = await partners(company, side);
      await stored(company, p, { taxExemptionReason: reason });

      const result = await save(as.system(), p, { taxExempt: true });

      if (verdict === "saves") {
        expect(result).toBeOk();
      } else {
        expect(result).toBeRefused({
          category: "rule",
          message: reasonRequired
        });
      }
      expect(await read(company, p)).toMatchObject({
        taxExempt: verdict === "saves"
      });
    }
  );

  test("refuses to clear the reason of an exempt one", async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    await stored(company, p, {
      taxExempt: true,
      taxExemptionReason: "Resale"
    });

    const result = await save(as.system(), p, { taxExemptionReason: null });

    expect(result).toBeRefused({ category: "rule", message: reasonRequired });
    expect(await read(company, p)).toMatchObject({
      taxExempt: true,
      taxExemptionReason: "Resale"
    });
  });

  test("refuses another company's", async ({ as, company, otherCompany }) => {
    const p = await partners(company, side);
    const foreign = await partners(otherCompany, side);

    const result = await TAX[side](as.system(), {
      [owner]: foreign.owner,
      taxId: "12-345"
    });

    expect(result).toBeRefused({ category: "notFound" });
    expect(
      await readRow(otherCompany, table, [owner, foreign.owner])
    ).toMatchObject({ taxId: null });
    expect(await read(company, p)).toMatchObject({ taxId: null });
  });

  test("saves the company's tax code, clears it with null and refuses another company's", async ({
    as,
    company,
    otherCompany
  }) => {
    const p = await partners(company, side);
    const foreign = await partners(otherCompany, side);

    expect(await save(as.system(), p, { taxCodeId: p.taxCode })).toBeOk();
    expect(await read(company, p)).toMatchObject({ taxCodeId: p.taxCode });

    expect(
      await save(as.system(), p, { taxCodeId: foreign.taxCode })
    ).toBeRefused();
    expect(await read(company, p)).toMatchObject({ taxCodeId: p.taxCode });

    expect(await save(as.system(), p, { taxCodeId: null })).toBeOk();
    expect(await read(company, p)).toMatchObject({ taxCodeId: null });
  });
});

const MAIN = {
  supplier: {
    update: (ctx: Ctx, fields: Row) =>
      updateSupplier(ctx, { name: "Acme", ...fields } as never),
    contact: "purchasingContactId",
    lookups: [["supplierTypeId", "supplierType"]],
    name: "Supplier"
  },
  customer: {
    update: (ctx: Ctx, fields: Row) =>
      updateCustomer(ctx, { name: "Acme", taxPercent: 0, ...fields } as never),
    contact: "salesContactId",
    lookups: [
      ["customerTypeId", "customerType"],
      ["customerStatusId", "customerStatus"]
    ],
    name: "Customer"
  }
} as const;

/** A row of `table` in the company: a type or status. */
async function lookupRow(company: Company, table: string) {
  const id = `${company.prefix}-${table}`;
  // A type's insert makes a permission group, which a test company lacks.
  await withoutTriggers(company.db, (trx) =>
    trx
      .insertInto(table as "supplierType")
      .values({
        id,
        name: table,
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute()
  );
  return id;
}

describe.each(["supplier", "customer"] as const)("a %s update", (side) => {
  const { update, contact, lookups, name } = MAIN[side];
  const read = (company: Company, p: Partners) =>
    readRow(company, side, ["id", p.owner]);
  const save = (ctx: Ctx, p: Partners, fields: Row) =>
    update(ctx, { id: p.owner, ...fields });

  test.for([
    ["of another company", "foreign"],
    [`of another ${side}`, "payee"]
  ] as const)(
    "refuses a contact %s",
    async ([, whose], { as, company, otherCompany }) => {
      const p = await partners(company, side);
      const foreign = await partners(otherCompany, side);
      const contactId =
        whose === "foreign" ? foreign.own.contact : p.payeeAt.contact;

      const result = await save(as.system(), p, { [contact]: contactId });

      expect(result).toBeRefused({
        category: "notFound",
        message: `Contact not found for this ${side}`
      });
      expect(await read(company, p)).toMatchObject({ [contact]: null });
    }
  );

  test("saves its own contact and clears it with null", async ({
    as,
    company
  }) => {
    const p = await partners(company, side);

    expect(await save(as.system(), p, { [contact]: p.own.contact })).toBeOk();
    expect(await read(company, p)).toMatchObject({ [contact]: p.own.contact });

    expect(await save(as.system(), p, { [contact]: null })).toBeOk();
    expect(await read(company, p)).toMatchObject({ [contact]: null });
  });

  test("refuses a changed id and saves the same one", async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    await company.db
      .updateTable(side)
      .set({ readableId: "P-001" })
      .where("id", "=", p.owner)
      .where("companyId", "=", company.companyId)
      .execute();

    expect(await save(as.system(), p, { readableId: "P-002" })).toBeRefused({
      category: "rule",
      message: `${name} ID cannot be changed after creation`
    });
    expect(await save(as.system(), p, { readableId: "P-001" })).toBeOk();
    expect(await read(company, p)).toMatchObject({ readableId: "P-001" });
  });

  test("refuses a name of only spaces and trims one it saves", async ({
    as,
    company
  }) => {
    const p = await partners(company, side);

    expect(await save(as.system(), p, { name: "   " })).toBeRefused({
      category: "validation"
    });
    expect(await save(as.system(), p, { name: "  Acme Ltd " })).toBeOk();
    expect(await read(company, p)).toMatchObject({ name: "Acme Ltd" });
  });

  test.for(lookups.map(([column, table]) => [column, table] as const))(
    "refuses a %s of another company",
    async ([column, table], { as, company, otherCompany }) => {
      const p = await partners(company, side);
      const foreign = await lookupRow(otherCompany, table);

      const result = await save(as.system(), p, { [column]: foreign });

      expect(result).toBeRefused({ category: "notFound" });
      expect(await read(company, p)).toMatchObject({ [column]: null });
    }
  );

  test("refuses an account manager who is not an active employee, and keeps one stored", async ({
    as,
    company
  }) => {
    const p = await partners(company, side);
    const inactive = await createEmployee(company, { active: false });

    expect(
      await save(as.system(), p, { accountManagerId: inactive })
    ).toBeRefused({ category: "notFound" });

    await company.db
      .updateTable(side)
      .set({ accountManagerId: inactive })
      .where("id", "=", p.owner)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(
      await save(as.system(), p, {
        accountManagerId: inactive,
        website: "https://example.com"
      })
    ).toBeOk();
    expect(await read(company, p)).toMatchObject({
      accountManagerId: inactive,
      website: "https://example.com"
    });
  });
});
