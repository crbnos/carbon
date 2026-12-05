// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The
// tax a document line is written with. The decisions are pure and tested in
// accounting/tax.test.ts; here, what each write reads to decide, and from
// which company.

import { errorIn, expectOk, expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import {} from "@tests/helpers/database";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import { deleteTaxCode } from "~/modules/accounting/accounting.service";
import * as invoicing from "~/modules/invoicing/invoicing.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";
import {
  newPurchaseOrderLineTaxes,
  supplierQuotePriceTaxes
} from "~/modules/purchasing/purchasing.service";
import * as sales from "~/modules/sales/sales.server";
import {
  insertContractLines,
  recalculateSalesDocumentTaxes,
  updateContractLine
} from "~/modules/sales/sales.service";
import { serviceInvoiceLineTaxes } from "~/modules/service/service.service";

const DATE = "2026-10-01";
const INVOICING = { invoicing: "all" } as const;

type Code = "standard" | "reverse" | "expired" | "reduced";

/**
 * The company's tax codes: a standard one of two components (6.25% + 2%), a
 * Reverse Charge one, one out of force on `DATE` and a reduced one at 5%. Its
 * customer and its supplier take the standard one, whatever their own bare
 * percent says. Returns a code's id.
 */
async function taxCodes(company: Company) {
  const id = (code: Code) => `${company.prefix}-${code}`;
  await seed(company, async (trx) => {
    const codes: [Code, { taxPercent: number; expirationDate?: string }[]][] = [
      ["standard", [{ taxPercent: 0.0625 }, { taxPercent: 0.02 }]],
      ["reverse", [{ taxPercent: 0.2 }]],
      ["expired", [{ taxPercent: 0.0825, expirationDate: "2026-06-30" }]],
      ["reduced", [{ taxPercent: 0.05 }]]
    ];
    for (const [code, components] of codes) {
      await trx
        .insertInto("taxCode")
        .values({
          id: id(code),
          name: code,
          calculationType: code === "reverse" ? "Reverse Charge" : "Normal",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("taxCodeComponent")
        .values(
          components.map((component, index) => ({
            ...component,
            taxCodeId: id(code),
            name: `${code} ${index + 1}`,
            sequence: index + 1,
            companyId: company.companyId,
            createdBy: USER
          }))
        )
        .execute();
    }
  });
  await assign(company, id("standard"));
  await seed(company, async (trx) => {
    await trx
      .updateTable("customer")
      .set({ taxPercent: 0.5 })
      .where("id", "=", company.customerId)
      .execute();
    await trx
      .updateTable("supplier")
      .set({ taxPercent: 0.5 })
      .where("id", "=", company.supplierId)
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: free(company),
        readableId: free(company),
        name: "Exempt service",
        type: "Service",
        itemTrackingType: "Non-Inventory",
        taxable: false,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

/** A non-taxable item of the company. */
const free = (company: Company) => `${company.prefix}-free`;

/** Gives the customer and the supplier a tax code. */
async function assign(company: Company, taxCodeId: string) {
  await seed(company, async (trx) => {
    await trx
      .insertInto("customerTax")
      .values({
        customerId: company.customerId,
        taxCodeId,
        companyId: company.companyId
      })
      .onConflict((oc) => oc.column("customerId").doUpdateSet({ taxCodeId }))
      .execute();
    await trx
      .insertInto("supplierTax")
      .values({
        supplierId: company.supplierId,
        taxCodeId,
        companyId: company.companyId
      })
      .onConflict((oc) => oc.column("supplierId").doUpdateSet({ taxCodeId }))
      .execute();
  });
}

const interaction = async (company: Company) => {
  const id = `${company.prefix}-interaction`;
  await seed(company, (trx) =>
    trx
      .insertInto("supplierInteraction")
      .values({
        id,
        supplierId: company.supplierId,
        companyId: company.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
  return id;
};

describe("a purchase invoice line", () => {
  async function invoice(company: Company) {
    const id = `${company.prefix}-pi`;
    const supplierInteractionId = await interaction(company);
    await seed(company, (trx) =>
      trx
        .insertInto("purchaseInvoice")
        .values({
          id,
          invoiceId: "PI-1",
          supplierId: company.supplierId,
          supplierInteractionId,
          dateIssued: DATE,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }
  /** A stored line of 2 at 100 on `taxCodeId`, at 8.25%. */
  async function storedLine(
    company: Company,
    invoiceId: string,
    taxCodeId: string | null,
    itemId = company.partId
  ) {
    const id = `${company.prefix}-pil`;
    await seed(company, (trx) =>
      trx
        .insertInto("purchaseInvoiceLine")
        .values({
          id,
          invoiceId,
          invoiceLineType: "Part",
          itemId,
          quantity: 2,
          supplierUnitPrice: 100,
          taxCodeId,
          taxPercent: 0.0825,
          supplierTaxAmount: 16.5,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }
  const linesOf = (company: Company) =>
    company.db
      .selectFrom("purchaseInvoiceLine")
      .select([
        "taxCodeId",
        "taxPercent",
        "supplierTaxAmount",
        "quantity",
        "description"
      ])
      .where("companyId", "=", company.companyId)
      .execute();
  const line = (company: Company, invoiceId: string) => ({
    invoiceId,
    invoiceLineType: "Part" as const,
    itemId: company.partId,
    quantity: 2,
    supplierUnitPrice: 100,
    locationId: company.locationId
  });

  test("sent with no code takes the supplier's, at its rate on the invoice's date", async ({
    as,
    company,
    otherCompany
  }) => {
    const code = await taxCodes(company);
    await taxCodes(otherCompany);
    const invoiceId = await invoice(company);

    const result = await invoicing.createPurchaseInvoiceLine(
      as.employee(INVOICING),
      line(company, invoiceId)
    );

    expectOk(result);
    expect(await linesOf(company)).toMatchObject([
      {
        taxCodeId: code("standard"),
        taxPercent: 0.0825,
        supplierTaxAmount: 16.5
      }
    ]);
  });

  test("takes a sent code's rate, with the amount the supplier charged", async ({
    as,
    company
  }) => {
    const code = await taxCodes(company);
    const invoiceId = await invoice(company);

    const result = await invoicing.createPurchaseInvoiceLine(
      as.employee(INVOICING),
      {
        ...line(company, invoiceId),
        taxCodeId: code("standard"),
        taxPercent: 0.05,
        supplierTaxAmount: 16.51
      }
    );

    expectOk(result);
    expect(await linesOf(company)).toMatchObject([
      {
        taxCodeId: code("standard"),
        taxPercent: 0.0825,
        supplierTaxAmount: 16.51
      }
    ]);
  });

  test("is refused another company's code, a code out of force, and a charged amount on Reverse Charge, sent or the supplier's own", async ({
    as,
    company,
    otherCompany
  }) => {
    const code = await taxCodes(company);
    const foreign = await taxCodes(otherCompany);
    const invoiceId = await invoice(company);
    const create = (sent: { taxCodeId?: string; supplierTaxAmount?: number }) =>
      invoicing.createPurchaseInvoiceLine(as.employee(INVOICING), {
        ...line(company, invoiceId),
        ...sent
      });

    for (const sent of [
      { taxCodeId: foreign("standard") },
      { taxCodeId: code("expired") },
      { taxCodeId: code("reverse"), supplierTaxAmount: 40 }
    ]) {
      // Refused as it is decided, before the database sees the line.
      const settled = await create(sent);
      const error = errorIn(settled);
      expect(error?.category, JSON.stringify(sent)).toBe("validation");
    }
    await assign(company, code("reverse"));
    expect(
      expectRefusal(await create({ supplierTaxAmount: 40 }))
    ).toMatchObject({
      category: "validation",
      message: expect.stringMatching(
        /^This line has a Reverse Charge tax code and a tax amount of 40\./
      )
    });
    expect(await linesOf(company)).toEqual([]);

    expect(errorIn(await create({ taxCodeId: code("reverse") }))).toBeNull();
    expect(await linesOf(company)).toMatchObject([
      { taxCodeId: code("reverse"), taxPercent: 0, supplierTaxAmount: 0 }
    ]);
  });

  test("updated with a percent alone is held to its stored code's rate, and with neither keeps its tax", async ({
    as,
    company
  }) => {
    const code = await taxCodes(company);
    const invoiceId = await invoice(company);
    const id = await storedLine(company, invoiceId, code("standard"));
    const update = async (sent: object) => {
      const result = await invoicing.updatePurchaseInvoiceLine(
        as.employee(INVOICING),
        { id, invoiceId, invoiceLineType: "Part", ...sent }
      );
      expectOk(result);
      return linesOf(company);
    };
    const tax = {
      taxCodeId: code("standard"),
      taxPercent: 0.0825,
      supplierTaxAmount: 16.5
    };

    expect(await update({ taxPercent: 0.05 })).toMatchObject([tax]);
    expect(await update({ quantity: 3 })).toMatchObject([
      { ...tax, quantity: 3 }
    ]);
    // The field sent empty clears the code.
    expect(
      await update({ taxCodeId: "", taxPercent: 0.03, supplierTaxAmount: 6 })
    ).toMatchObject([
      { taxCodeId: null, taxPercent: 0.03, supplierTaxAmount: 6 }
    ]);
  });

  test("on a code out of force takes an edit that leaves the tax alone, and refuses a changed amount", async ({
    as,
    company
  }) => {
    const code = await taxCodes(company);
    const invoiceId = await invoice(company);
    const id = await storedLine(company, invoiceId, code("expired"));
    const update = (supplierTaxAmount: number) =>
      invoicing.updatePurchaseInvoiceLine(as.employee(INVOICING), {
        id,
        invoiceId,
        invoiceLineType: "Part",
        description: "Renamed",
        taxCodeId: code("expired"),
        taxPercent: 0.0825,
        supplierTaxAmount
      });

    expect(expectRefusal(await update(17))).toMatchObject({
      category: "validation",
      message: expect.stringMatching(/^The tax code has no rate in force on /)
    });
    expect(await linesOf(company)).toMatchObject([{ description: null }]);

    expectOk(await update(16.5));
    expect(await linesOf(company)).toMatchObject([
      {
        description: "Renamed",
        taxCodeId: code("expired"),
        taxPercent: 0.0825,
        supplierTaxAmount: 16.5
      }
    ]);
  });

  test("reads its stored item and code: no tax on an exempt item, no amount on Reverse Charge", async ({
    as,
    company
  }) => {
    const code = await taxCodes(company);
    const invoiceId = await invoice(company);
    const id = await storedLine(
      company,
      invoiceId,
      code("standard"),
      free(company)
    );
    const update = (sent: {
      taxPercent?: number;
      supplierTaxAmount?: number;
    }) =>
      invoicing.updatePurchaseInvoiceLine(as.employee(INVOICING), {
        id,
        invoiceId,
        invoiceLineType: "Part",
        ...sent
      });

    expectOk(await update({ taxPercent: 0.0825 }));
    expect(await linesOf(company)).toMatchObject([
      { taxCodeId: null, taxPercent: 0, supplierTaxAmount: 0 }
    ]);

    await seed(company, (trx) =>
      trx
        .updateTable("purchaseInvoiceLine")
        .set({ itemId: company.partId, taxCodeId: code("reverse") })
        .where("id", "=", id)
        .execute()
    );
    expect(
      expectRefusal(await update({ supplierTaxAmount: 40 }))
    ).toMatchObject({
      category: "validation",
      message: expect.stringMatching(
        /^This line has a Reverse Charge tax code and a tax amount of 40\./
      )
    });
    expect(await linesOf(company)).toMatchObject([{ supplierTaxAmount: 0 }]);
  });
});

describe("a purchase order's lines", () => {
  async function order(company: Company) {
    const id = `${company.prefix}-po`;
    const supplierInteractionId = await interaction(company);
    await seed(company, async (trx) => {
      await trx
        .insertInto("purchaseOrder")
        .values({
          id,
          purchaseOrderId: "PO-1",
          supplierId: company.supplierId,
          supplierInteractionId,
          orderDate: DATE,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderDelivery")
        .values({ id, companyId: company.companyId })
        .onConflict((oc) => oc.doNothing())
        .execute();
    });
    return id;
  }

  test("refuse a charged amount on Reverse Charge, and another company's code", async ({
    as,
    company,
    otherCompany: theirs
  }) => {
    const code = await taxCodes(company);
    const foreign = await taxCodes(theirs);
    const purchaseOrderId = await order(company);
    const create = (sent: { taxCodeId: string; supplierTaxAmount?: number }) =>
      purchasing.createPurchaseOrderLine(as.employee({ purchasing: "all" }), {
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 2,
        supplierUnitPrice: 100,
        locationId: company.locationId,
        ...sent
      });

    const charged = await create({
      taxCodeId: code("reverse"),
      supplierTaxAmount: 40
    });
    const otherCompany = await create({ taxCodeId: foreign("standard") });

    expect(expectRefusal(charged).category).toBe("validation");
    expect(expectRefusal(otherCompany).category).toBe("validation");
    expect(
      await company.db
        .selectFrom("purchaseOrderLine")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);
  });

  test("made by the server take the supplier's code, rate and amount, and none on an exempt item", async ({
    client,
    company,
    otherCompany
  }) => {
    const code = await taxCodes(company);
    await taxCodes(otherCompany);
    const purchaseOrderId = await order(company);
    const taxes = (itemIds: string[]) =>
      newPurchaseOrderLineTaxes(client, {
        companyId: company.companyId,
        companyGroupId: company.groupId,
        purchaseOrderId,
        lines: itemIds.map((itemId) => ({ itemId, base: 200 }))
      });

    expect(await taxes([company.partId, free(company)])).toEqual({
      data: [
        {
          taxCodeId: code("standard"),
          taxPercent: 0.0825,
          supplierTaxAmount: 16.5
        },
        { taxCodeId: null, taxPercent: 0, supplierTaxAmount: 0 }
      ],
      error: null
    });

    await assign(company, code("expired"));
    expect((await taxes([company.partId])).error).toContain(DATE);
  });
});

describe("a supplier quote's prices", () => {
  test("take the supplier's code at its rate with the supplier's own amount, and no amount on Reverse Charge", async ({
    client,
    company
  }) => {
    const code = await taxCodes(company);
    const price = {
      itemId: company.partId,
      storedTaxCodeId: undefined as string | null | undefined,
      supplierTaxAmount: 16.51,
      base: 200
    };
    const taxes = (prices: (typeof price)[]) =>
      supplierQuotePriceTaxes(client, {
        companyId: company.companyId,
        supplierId: company.supplierId,
        date: DATE,
        prices
      });

    expect(
      await taxes([
        price,
        { ...price, storedTaxCodeId: null, supplierTaxAmount: 10 }
      ])
    ).toEqual({
      data: [
        {
          taxCodeId: code("standard"),
          taxPercent: 0.0825,
          supplierTaxAmount: 16.51
        },
        // A stored price with no code: the rate the amounts give.
        { taxCodeId: null, taxPercent: 0.05, supplierTaxAmount: 10 }
      ],
      error: null
    });
    const reverse = await taxes([
      { ...price, storedTaxCodeId: code("reverse"), supplierTaxAmount: 40 }
    ]);
    expect(reverse.error).toEqual(expect.any(String));
  });
});

/** A Draft sales invoice of the fixture's customer. */
async function salesInvoice(company: Company) {
  const id = `${company.prefix}-si`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id,
        invoiceId: "SI-1",
        customerId: company.customerId,
        dateIssued: DATE,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({ id, companyId: company.companyId, createdBy: USER })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  return id;
}

async function salesInvoiceLine(
  company: Company,
  invoiceId: string,
  key: string,
  tax: { taxCodeId: string | null; taxPercent: number }
) {
  const id = `${company.prefix}-sil-${key}`;
  await seed(company, (trx) =>
    trx
      .insertInto("salesInvoiceLine")
      .values({
        id,
        invoiceId,
        invoiceLineType: "Service",
        itemId: company.serviceId,
        quantity: 1,
        unitPrice: 1000,
        unitOfMeasureCode: "EA",
        ...tax,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const salesLinesOf = (company: Company) =>
  company.db
    .selectFrom("salesInvoiceLine")
    .select(["id", "taxCodeId", "taxPercent", "quantity", "updatedBy"])
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();

describe("a sales invoice line", () => {
  const line = (company: Company, invoiceId: string) => ({
    invoiceId,
    invoiceLineType: "Service" as const,
    itemId: company.serviceId,
    methodType: "Pull from Inventory" as const,
    unitOfMeasureCode: "EA",
    quantity: 1,
    unitPrice: 1000,
    customFields: {}
  });

  for (const [name, sent, expected] of [
    [
      "sent with no code takes the customer's, at its rate",
      {},
      ["standard", 0.0825]
    ],
    [
      "takes a sent code's rate, not a percent that disagrees with it",
      { code: "reduced", taxPercent: 0.2 },
      ["reduced", 0.05]
    ],
    [
      "keeps a typed percent with no code when the form cleared the code",
      { code: "", taxPercent: 0.03 },
      [null, 0.03]
    ]
  ] as const) {
    test(name, async ({ as, company }) => {
      const code = await taxCodes(company);
      const invoiceId = await salesInvoice(company);
      const { code: sentCode, taxPercent = 0 } = sent as {
        code?: Code | "";
        taxPercent?: number;
      };

      const result = await invoicing.createSalesInvoiceLine(
        as.employee(INVOICING),
        {
          ...line(company, invoiceId),
          taxPercent,
          ...(sentCode === undefined
            ? {}
            : { taxCodeId: sentCode && code(sentCode) })
        }
      );

      expectOk(result);
      expect(await salesLinesOf(company)).toMatchObject([
        {
          taxCodeId: expected[0] && code(expected[0]),
          taxPercent: expected[1]
        }
      ]);
    });
  }

  test("is refused another company's code", async ({
    as,
    company,
    otherCompany
  }) => {
    await taxCodes(company);
    const foreign = await taxCodes(otherCompany);

    const result = await invoicing.createSalesInvoiceLine(
      as.employee(INVOICING),
      {
        ...line(company, await salesInvoice(company)),
        taxCodeId: foreign("standard"),
        taxPercent: 0.0825
      }
    );

    expect(expectRefusal(result).category).toBe("validation");
    expect(await salesLinesOf(company)).toEqual([]);
  });

  test("updated is held to its stored code's rate, and on one out of force keeps only an unchanged tax", async ({
    as,
    company
  }) => {
    const code = await taxCodes(company);
    const invoiceId = await salesInvoice(company);
    const current = await salesInvoiceLine(company, invoiceId, "1", {
      taxCodeId: code("standard"),
      taxPercent: 0.0825
    });
    const expired = await salesInvoiceLine(company, invoiceId, "2", {
      taxCodeId: code("expired"),
      taxPercent: 0.0825
    });
    const update = (
      id: string,
      sent: { taxCodeId?: string; taxPercent: number; quantity?: number }
    ) =>
      invoicing.updateSalesInvoiceLine(as.employee(INVOICING), {
        ...line(company, invoiceId),
        id,
        ...sent
      });

    expectOk(await update(current, { taxPercent: 0.2 }));
    const changed = await update(expired, {
      taxCodeId: code("expired"),
      taxPercent: 0.1
    });
    expect(expectRefusal(changed).message).toContain(DATE);
    const unchanged = await update(expired, {
      taxCodeId: code("expired"),
      taxPercent: 0.0825,
      quantity: 3
    });
    expectOk(unchanged);

    expect(await salesLinesOf(company)).toMatchObject([
      { id: current, taxCodeId: code("standard"), taxPercent: 0.0825 },
      {
        id: expired,
        taxCodeId: code("expired"),
        taxPercent: 0.0825,
        quantity: 3
      }
    ]);
  });
});

describe("recalculating a sales invoice's taxes", () => {
  const recalculate = (
    company: Company,
    client: Parameters<typeof recalculateSalesDocumentTaxes>[0],
    documentId: string,
    db = company.db
  ) =>
    recalculateSalesDocumentTaxes(client, db, {
      companyId: company.companyId,
      userId: USER,
      document: "salesInvoice",
      documentId
    });
  /** An invoice with a line whose code was cleared, and one already right. */
  async function invoice(company: Company, code: (code: Code) => string) {
    const id = await salesInvoice(company);
    await salesInvoiceLine(company, id, "cleared", {
      taxCodeId: null,
      taxPercent: 0.03
    });
    await salesInvoiceLine(company, id, "right", {
      taxCodeId: code("standard"),
      taxPercent: 0.0825
    });
    return id;
  }

  test("gives a cleared code back, and writes only the lines that change", async ({
    client,
    company
  }) => {
    const code = await taxCodes(company);
    const id = await invoice(company, code);

    const result = await recalculate(company, client, id);

    expect(result).toEqual({ data: { updated: 1 }, error: null });
    const standard = { taxCodeId: code("standard"), taxPercent: 0.0825 };
    expect(await salesLinesOf(company)).toMatchObject([
      { ...standard, updatedBy: USER },
      { ...standard, updatedBy: null }
    ]);
  });

  test("writes nothing on another company's invoice, or with a code out of force", async ({
    client,
    company,
    otherCompany
  }) => {
    const code = await taxCodes(company);
    const id = await invoice(company, code);
    const before = await salesLinesOf(company);

    await recalculate(otherCompany, client, id);
    expect(await salesLinesOf(company)).toEqual(before);

    await assign(company, code("expired"));
    const result = await recalculate(company, client, id);
    expect(result).toMatchObject({
      refused: true,
      error: expect.stringContaining(DATE)
    });
    expect(await salesLinesOf(company)).toEqual(before);
  });

  // The invoice posts after the recalculation read its lines.
  test("takes the invoice's lock before it writes, and writes nothing once it is posted", async ({
    connect,
    client,
    company
  }) => {
    const code = await taxCodes(company);
    const id = await invoice(company, code);
    const before = await salesLinesOf(company);
    const [posting, waiting] = await Promise.all([connect(), connect()]);
    const waiterPid = await backendPid(waiting);
    const holderPid = await backendPid(posting);
    let done = false;
    let recalculated: ReturnType<typeof recalculate> | undefined;
    await seed({ db: posting }, async (trx) => {
      await trx
        .updateTable("salesInvoice")
        .set({ status: "Submitted" })
        .where("id", "=", id)
        .execute();
      recalculated = recalculate(company, client, id, waiting).finally(() => {
        done = true;
      });
      await waitUntilBlocked(company.db, holderPid, waiterPid, () => done);
      expect(done).toBe(false);
    });

    expect(await recalculated).toMatchObject({ refused: true });
    expect(await salesLinesOf(company)).toEqual(before);
  });
});

describe("a contract line", () => {
  async function contract(company: Company, code: string | null) {
    const id = `${company.prefix}-contract`;
    const lineId = `${company.prefix}-contract-line`;
    await seed(company, async (trx) => {
      await trx
        .insertInto("customerContract")
        .values({
          id,
          customerContractId: "CON-1",
          name: "Support",
          customerId: company.customerId,
          closeDate: DATE,
          startDate: DATE,
          currencyCode: "USD",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      if (code) {
        await trx
          .insertInto("customerContractLine")
          .values({
            id: lineId,
            customerContractId: id,
            revenueType: "Recurring",
            itemId: company.serviceId,
            quantity: 1,
            rate: 100,
            rateUnit: "Month",
            startDate: DATE,
            taxCodeId: code,
            taxPercent: 0.0825,
            companyId: company.companyId,
            createdBy: USER
          })
          .execute();
      }
    });
    return { id, lineId };
  }
  const contractLines = (company: Company) =>
    company.db
      .selectFrom("customerContractLine")
      .select(["itemId", "taxCodeId", "taxPercent", "description"])
      .where("companyId", "=", company.companyId)
      .execute();
  const add = (
    company: Company,
    client: Parameters<typeof insertContractLines>[0],
    customerContractId: string,
    itemIds: string[]
  ) =>
    insertContractLines(client, {
      customerContractId,
      companyId: company.companyId,
      createdBy: USER,
      itemIds,
      revenueType: "Recurring",
      rateUnit: "Month",
      startDate: DATE,
      projectId: null
    });

  test("takes the customer's code, and none on an exempt service", async ({
    client,
    company
  }) => {
    const code = await taxCodes(company);
    const { id } = await contract(company, null);

    const result = await add(company, client, id, [
      company.serviceId,
      free(company)
    ]);

    expect(result.error).toBeNull();
    expect(await contractLines(company)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: company.serviceId,
          taxCodeId: code("standard"),
          taxPercent: 0.0825
        }),
        expect.objectContaining({
          itemId: free(company),
          taxCodeId: null,
          taxPercent: 0
        })
      ])
    );
  });

  test("is added for exempt services only, while the customer's code is out of force", async ({
    client,
    company
  }) => {
    const code = await taxCodes(company);
    await assign(company, code("expired"));
    const { id } = await contract(company, null);

    const taxed = await add(company, client, id, [
      free(company),
      company.serviceId
    ]);
    expect(taxed.error).toMatchObject({ code: "CONTRACT_LINE_TAX" });
    expect(await contractLines(company)).toEqual([]);

    expect((await add(company, client, id, [free(company)])).error).toBeNull();
    expect(await contractLines(company)).toHaveLength(1);
  });

  test("updated is held to its stored code's rate, and on one out of force keeps only an unchanged tax", async ({
    client,
    company
  }) => {
    const code = await taxCodes(company);
    const { id, lineId } = await contract(company, code("standard"));
    const update = (sent: object) =>
      updateContractLine(client, company.db, {
        id: lineId,
        customerContractId: id,
        revenueType: "Recurring",
        itemId: company.serviceId,
        quantity: 1,
        rate: 100,
        rateUnit: "Month",
        discountPercent: 0,
        startDate: DATE,
        billingMethod: "Fixed",
        revenueMethod: "Daily",
        updatedBy: USER,
        expectedUpdatedAt: null,
        ...sent
      } as never);

    expect((await update({ taxPercent: 5 })).error).toBeNull();
    expect(await contractLines(company)).toMatchObject([
      { taxCodeId: code("standard"), taxPercent: 0.0825 }
    ]);

    await seed(company, (trx) =>
      trx
        .updateTable("customerContractLine")
        .set({ taxCodeId: code("expired"), updatedAt: null })
        .where("id", "=", lineId)
        .execute()
    );
    const changed = await update({ taxPercent: 10 });
    expect(changed.error?.message).toContain(DATE);
    const unchanged = await update({
      description: "Renamed",
      taxCodeId: code("expired"),
      taxPercent: 8.25
    });
    expect(unchanged.error).toBeNull();
    expect(await contractLines(company)).toMatchObject([
      { taxCodeId: code("expired"), taxPercent: 0.0825, description: "Renamed" }
    ]);
  });
});

describe("a rental agreement's charge", () => {
  async function agreementLine(company: Company, taxCodeId: string) {
    const id = `${company.prefix}-rental`;
    const lineId = `${company.prefix}-rental-line`;
    await seed(company, async (trx) => {
      // No triggers: an Active agreement is reached through its own posting.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("rentalAgreement")
        .values({
          id,
          rentalAgreementId: "RA-1",
          status: "Active",
          customerId: company.customerId,
          locationId: company.locationId,
          startDate: DATE,
          currencyCode: "USD",
          discountRate: 0.05,
          taxCodeId,
          taxPercent: 0.0825,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("rentalAgreementLine")
        .values({
          id: lineId,
          rentalAgreementId: id,
          status: "On Rent",
          itemId: company.serviceId,
          rate: 100,
          companyId: company.companyId,
          createdBy: USER
        } as never)
        .execute();
    });
    return lineId;
  }
  const charge = (rentalAgreementLineId: string, taxCodeId?: string) => ({
    rentalAgreementLineId,
    chargeDate: DATE,
    description: "Damage",
    amount: 100,
    taxPercent: 0.05,
    invoiceSeparately: false,
    ...(taxCodeId === undefined ? {} : { taxCodeId })
  });
  const chargesOf = (company: Company) =>
    company.db
      .selectFrom("rentalAgreementCharge")
      .select(["taxCodeId", "taxPercent"])
      .where("companyId", "=", company.companyId)
      .execute();

  test("takes the agreement's code at its rate, or the sent percent for an empty one", async ({
    as,
    company
  }) => {
    const code = await taxCodes(company);
    const lineId = await agreementLine(company, code("standard"));
    const ctx = as.employee({ sales: "all" });

    const coded = await sales.createRentalAgreementCharge(ctx, charge(lineId));
    expectOk(coded);
    expect(await chargesOf(company)).toEqual([
      { taxCodeId: code("standard"), taxPercent: 0.0825 }
    ]);

    const empty = await sales.createRentalAgreementCharge(
      ctx,
      charge(lineId, "")
    );
    expectOk(empty);
    expect(await chargesOf(company)).toContainEqual({
      taxCodeId: null,
      taxPercent: 0.05
    });
  });

  test("is not added to another company's agreement", async ({
    as,
    otherCompany
  }) => {
    const code = await taxCodes(otherCompany);
    const lineId = await agreementLine(otherCompany, code("standard"));

    const result = await sales.createRentalAgreementCharge(
      as.employee({ sales: "all" }),
      charge(lineId)
    );

    expect(expectRefusal(result).category).toBe("notFound");
    expect(await chargesOf(otherCompany)).toEqual([]);
  });
});

describe("a service job's invoice lines", () => {
  test("take the customer's code on the invoice date, and none on an exempt item", async ({
    as,
    company,
    otherCompany
  }) => {
    const code = await taxCodes(company);
    await taxCodes(otherCompany);
    const taxed = { taxCodeId: code("standard"), taxPercent: 0.0825 };

    await company.db.transaction().execute(async (trx) => {
      const taxOf = await serviceInvoiceLineTaxes(as.system(), trx, {
        customerId: company.customerId,
        customerLocationId: null,
        date: DATE,
        itemIds: [null, company.serviceId, free(company)]
      });

      // A labor line has no item: taxed as any line.
      expect(taxOf(null)).toEqual(taxed);
      expect(taxOf(company.serviceId)).toEqual(taxed);
      expect(taxOf(free(company))).toEqual({ taxCodeId: null, taxPercent: 0 });
    });
  });
});

describe("retiring a tax code", () => {
  const activeOf = (company: Company, id: string) =>
    company.db
      .selectFrom("taxCode")
      .select(["active", "updatedBy"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  test("is refused while a customer names it, and stamps who retired it once none does", async ({
    client,
    company
  }) => {
    const code = await taxCodes(company);
    const retire = (taxCodeId: string) =>
      deleteTaxCode(client, company.db, {
        taxCodeId,
        companyId: company.companyId,
        userId: USER
      });

    expect((await retire(code("standard"))).error).toContain("1 customer");
    expect(await activeOf(company, code("standard"))).toEqual({
      active: true,
      updatedBy: null
    });

    expect((await retire(code("reduced"))).error).toBeNull();
    expect(await activeOf(company, code("reduced"))).toEqual({
      active: false,
      updatedBy: USER
    });
  });

  test("reports a retire that reached no row: another company's, or one its access hides", async ({
    client,
    company,
    otherCompany
  }) => {
    const foreign = (await taxCodes(otherCompany))("reduced");

    const result = await deleteTaxCode(client, company.db, {
      taxCodeId: foreign,
      companyId: company.companyId,
      userId: USER
    });

    expect(result.error).toBe(
      "The tax code was not found, or you cannot change it"
    );
    expect(await activeOf(otherCompany, foreign)).toMatchObject({
      active: true
    });
  });
});
