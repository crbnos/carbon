// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. The
// tax a document line is written with. The decisions are pure and tested in
// accounting/tax.test.ts; here, what each write reads to decide, and from
// which company.

import { sql } from "kysely";
import { describe, expect } from "vitest";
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
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { connectLocalTestDatabase } from "./fixtures/local-database";
import { backendPid, waitUntilBlocked } from "./fixtures/row-lock-race";
import { twoCompanyTest } from "./two-companies";

const DATE = "2026-10-01";
const INVOICING = { invoicing: "all" } as const;

type Code = "standard" | "reverse" | "expired" | "reduced";

/**
 * The company's tax codes: a standard one of two components (6.25% + 2%), a
 * Reverse Charge one, one out of force on `DATE` and a reduced one at 5%. Its
 * customer and its supplier take the standard one, whatever their own bare
 * percent says. Returns a code's id.
 */
async function taxCodes(f: Fixture) {
  const id = (code: Code) => `${f.prefix}-${code}`;
  await seed(f, async (trx) => {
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
          companyId: f.companyId,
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
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    }
  });
  await assign(f, id("standard"));
  await seed(f, async (trx) => {
    await trx
      .updateTable("customer")
      .set({ taxPercent: 0.5 })
      .where("id", "=", f.customerId)
      .execute();
    await trx
      .updateTable("supplier")
      .set({ taxPercent: 0.5 })
      .where("id", "=", f.supplierId)
      .execute();
    await trx
      .insertInto("item")
      .values({
        id: free(f),
        readableId: free(f),
        name: "Exempt service",
        type: "Service",
        itemTrackingType: "Non-Inventory",
        taxable: false,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

/** A non-taxable item of the company. */
const free = (f: Fixture) => `${f.prefix}-free`;

/** Gives the customer and the supplier a tax code. */
async function assign(f: Fixture, taxCodeId: string) {
  await seed(f, async (trx) => {
    await trx
      .insertInto("customerTax")
      .values({ customerId: f.customerId, taxCodeId, companyId: f.companyId })
      .onConflict((oc) => oc.column("customerId").doUpdateSet({ taxCodeId }))
      .execute();
    await trx
      .insertInto("supplierTax")
      .values({ supplierId: f.supplierId, taxCodeId, companyId: f.companyId })
      .onConflict((oc) => oc.column("supplierId").doUpdateSet({ taxCodeId }))
      .execute();
  });
}

const interaction = async (f: Fixture) => {
  const id = `${f.prefix}-interaction`;
  await seed(f, (trx) =>
    trx
      .insertInto("supplierInteraction")
      .values({ id, supplierId: f.supplierId, companyId: f.companyId })
      .onConflict((oc) => oc.doNothing())
      .execute()
  );
  return id;
};

describe("a purchase invoice line", () => {
  async function invoice(f: Fixture) {
    const id = `${f.prefix}-pi`;
    const supplierInteractionId = await interaction(f);
    await seed(f, (trx) =>
      trx
        .insertInto("purchaseInvoice")
        .values({
          id,
          invoiceId: "PI-1",
          supplierId: f.supplierId,
          supplierInteractionId,
          dateIssued: DATE,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }
  /** A stored line of 2 at 100 on `taxCodeId`, at 8.25%. */
  async function storedLine(
    f: Fixture,
    invoiceId: string,
    taxCodeId: string | null,
    itemId = f.partId
  ) {
    const id = `${f.prefix}-pil`;
    await seed(f, (trx) =>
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
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
    return id;
  }
  const linesOf = (f: Fixture) =>
    f.db
      .selectFrom("purchaseInvoiceLine")
      .select([
        "taxCodeId",
        "taxPercent",
        "supplierTaxAmount",
        "quantity",
        "description"
      ])
      .where("companyId", "=", f.companyId)
      .execute();
  const line = (f: Fixture, invoiceId: string) => ({
    invoiceId,
    invoiceLineType: "Part" as const,
    itemId: f.partId,
    quantity: 2,
    supplierUnitPrice: 100,
    locationId: f.locationId
  });

  twoCompanyTest("sent with no code takes the supplier's, at its rate on the invoice's date", async ({ ours, theirs, as }) => {
    const code = await taxCodes(ours);
    await taxCodes(theirs);
    const invoiceId = await invoice(ours);

    const result = await invoicing.createPurchaseInvoiceLine(
      as.employee(INVOICING),
      line(ours, invoiceId)
    );

    expect(result.error).toBeNull();
    expect(await linesOf(ours)).toMatchObject([
      { taxCodeId: code("standard"), taxPercent: 0.0825, supplierTaxAmount: 16.5 }
    ]);
  });

  twoCompanyTest("takes a sent code's rate, with the amount the supplier charged", async ({ ours, as }) => {
    const code = await taxCodes(ours);
    const invoiceId = await invoice(ours);

    const result = await invoicing.createPurchaseInvoiceLine(
      as.employee(INVOICING),
      {
        ...line(ours, invoiceId),
        taxCodeId: code("standard"),
        taxPercent: 0.05,
        supplierTaxAmount: 16.51
      }
    );

    expect(result.error).toBeNull();
    expect(await linesOf(ours)).toMatchObject([
      { taxCodeId: code("standard"), taxPercent: 0.0825, supplierTaxAmount: 16.51 }
    ]);
  });

  twoCompanyTest("is refused another company's code, a code out of force, and a charged amount on Reverse Charge, sent or the supplier's own", async ({ ours, theirs, as }) => {
    const code = await taxCodes(ours);
    const foreign = await taxCodes(theirs);
    const invoiceId = await invoice(ours);
    const create = (sent: { taxCodeId?: string; supplierTaxAmount?: number }) =>
      invoicing.createPurchaseInvoiceLine(as.employee(INVOICING), {
        ...line(ours, invoiceId),
        ...sent
      });

    for (const sent of [
      { taxCodeId: foreign("standard") },
      { taxCodeId: code("expired") },
      { taxCodeId: code("reverse"), supplierTaxAmount: 40 }
    ]) {
      // Refused as it is decided, before the database sees the line.
      const { error } = await create(sent);
      expect(error?.category, JSON.stringify(sent)).toBe("validation");
    }
    await assign(ours, code("reverse"));
    expect((await create({ supplierTaxAmount: 40 })).error).not.toBeNull();
    expect(await linesOf(ours)).toEqual([]);

    expect((await create({ taxCodeId: code("reverse") })).error).toBeNull();
    expect(await linesOf(ours)).toMatchObject([
      { taxCodeId: code("reverse"), taxPercent: 0, supplierTaxAmount: 0 }
    ]);
  });

  twoCompanyTest("updated with a percent alone is held to its stored code's rate, and with neither keeps its tax", async ({ ours, as }) => {
    const code = await taxCodes(ours);
    const invoiceId = await invoice(ours);
    const id = await storedLine(ours, invoiceId, code("standard"));
    const update = async (sent: object) => {
      const result = await invoicing.updatePurchaseInvoiceLine(
        as.employee(INVOICING),
        { id, invoiceId, invoiceLineType: "Part", ...sent }
      );
      expect(result.error).toBeNull();
      return linesOf(ours);
    };
    const tax = {
      taxCodeId: code("standard"),
      taxPercent: 0.0825,
      supplierTaxAmount: 16.5
    };

    expect(await update({ taxPercent: 0.05 })).toMatchObject([tax]);
    expect(await update({ quantity: 3 })).toMatchObject([{ ...tax, quantity: 3 }]);
    // The field sent empty clears the code.
    expect(
      await update({ taxCodeId: "", taxPercent: 0.03, supplierTaxAmount: 6 })
    ).toMatchObject([
      { taxCodeId: null, taxPercent: 0.03, supplierTaxAmount: 6 }
    ]);
  });

  twoCompanyTest("on a code out of force takes an edit that leaves the tax alone, and refuses a changed amount", async ({ ours, as }) => {
    const code = await taxCodes(ours);
    const invoiceId = await invoice(ours);
    const id = await storedLine(ours, invoiceId, code("expired"));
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

    expect((await update(17)).error).not.toBeNull();
    expect(await linesOf(ours)).toMatchObject([{ description: null }]);

    expect((await update(16.5)).error).toBeNull();
    expect(await linesOf(ours)).toMatchObject([
      {
        description: "Renamed",
        taxCodeId: code("expired"),
        taxPercent: 0.0825,
        supplierTaxAmount: 16.5
      }
    ]);
  });

  twoCompanyTest("reads its stored item and code: no tax on an exempt item, no amount on Reverse Charge", async ({ ours, as }) => {
    const code = await taxCodes(ours);
    const invoiceId = await invoice(ours);
    const id = await storedLine(ours, invoiceId, code("standard"), free(ours));
    const update = (sent: { taxPercent?: number; supplierTaxAmount?: number }) =>
      invoicing.updatePurchaseInvoiceLine(as.employee(INVOICING), {
        id,
        invoiceId,
        invoiceLineType: "Part",
        ...sent
      });

    expect((await update({ taxPercent: 0.0825 })).error).toBeNull();
    expect(await linesOf(ours)).toMatchObject([
      { taxCodeId: null, taxPercent: 0, supplierTaxAmount: 0 }
    ]);

    await seed(ours, (trx) =>
      trx
        .updateTable("purchaseInvoiceLine")
        .set({ itemId: ours.partId, taxCodeId: code("reverse") })
        .where("id", "=", id)
        .execute()
    );
    expect((await update({ supplierTaxAmount: 40 })).error).not.toBeNull();
    expect(await linesOf(ours)).toMatchObject([{ supplierTaxAmount: 0 }]);
  });
});

describe("a purchase order's lines", () => {
  async function order(f: Fixture) {
    const id = `${f.prefix}-po`;
    const supplierInteractionId = await interaction(f);
    await seed(f, async (trx) => {
      await trx
        .insertInto("purchaseOrder")
        .values({
          id,
          purchaseOrderId: "PO-1",
          supplierId: f.supplierId,
          supplierInteractionId,
          orderDate: DATE,
          currencyCode: "USD",
          exchangeRate: 1,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseOrderDelivery")
        .values({ id, companyId: f.companyId })
        .onConflict((oc) => oc.doNothing())
        .execute();
    });
    return id;
  }

  twoCompanyTest("refuse a charged amount on Reverse Charge, and another company's code", async ({ ours, theirs, as }) => {
    const code = await taxCodes(ours);
    const foreign = await taxCodes(theirs);
    const purchaseOrderId = await order(ours);
    const create = (sent: { taxCodeId: string; supplierTaxAmount?: number }) =>
      purchasing.createPurchaseOrderLine(as.employee({ purchasing: "all" }), {
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: ours.partId,
        purchaseQuantity: 2,
        supplierUnitPrice: 100,
        locationId: ours.locationId,
        ...sent
      });

    const charged = await create({
      taxCodeId: code("reverse"),
      supplierTaxAmount: 40
    });
    const otherCompany = await create({ taxCodeId: foreign("standard") });

    expect(charged.error?.category).toBe("validation");
    expect(otherCompany.error?.category).toBe("validation");
    expect(
      await ours.db
        .selectFrom("purchaseOrderLine")
        .select("id")
        .where("companyId", "=", ours.companyId)
        .execute()
    ).toEqual([]);
  });

  twoCompanyTest("made by the server take the supplier's code, rate and amount, and none on an exempt item", async ({ ours, theirs, client }) => {
    const code = await taxCodes(ours);
    await taxCodes(theirs);
    const purchaseOrderId = await order(ours);
    const taxes = (itemIds: string[]) =>
      newPurchaseOrderLineTaxes(client, {
        companyId: ours.companyId,
        companyGroupId: ours.groupId,
        purchaseOrderId,
        lines: itemIds.map((itemId) => ({ itemId, base: 200 }))
      });

    expect(await taxes([ours.partId, free(ours)])).toEqual({
      data: [
        { taxCodeId: code("standard"), taxPercent: 0.0825, supplierTaxAmount: 16.5 },
        { taxCodeId: null, taxPercent: 0, supplierTaxAmount: 0 }
      ],
      error: null
    });

    await assign(ours, code("expired"));
    expect((await taxes([ours.partId])).error).toContain(DATE);
  });
});

describe("a supplier quote's prices", () => {
  twoCompanyTest("take the supplier's code at its rate with the supplier's own amount, and no amount on Reverse Charge", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    const price = {
      itemId: ours.partId,
      storedTaxCodeId: undefined as string | null | undefined,
      supplierTaxAmount: 16.51,
      base: 200
    };
    const taxes = (prices: (typeof price)[]) =>
      supplierQuotePriceTaxes(client, {
        companyId: ours.companyId,
        supplierId: ours.supplierId,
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
        { taxCodeId: code("standard"), taxPercent: 0.0825, supplierTaxAmount: 16.51 },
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
async function salesInvoice(f: Fixture) {
  const id = `${f.prefix}-si`;
  await seed(f, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id,
        invoiceId: "SI-1",
        customerId: f.customerId,
        dateIssued: DATE,
        currencyCode: "USD",
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({ id, companyId: f.companyId, createdBy: USER })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  return id;
}

async function salesInvoiceLine(
  f: Fixture,
  invoiceId: string,
  key: string,
  tax: { taxCodeId: string | null; taxPercent: number }
) {
  const id = `${f.prefix}-sil-${key}`;
  await seed(f, (trx) =>
    trx
      .insertInto("salesInvoiceLine")
      .values({
        id,
        invoiceId,
        invoiceLineType: "Service",
        itemId: f.serviceId,
        quantity: 1,
        unitPrice: 1000,
        unitOfMeasureCode: "EA",
        ...tax,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

const salesLinesOf = (f: Fixture) =>
  f.db
    .selectFrom("salesInvoiceLine")
    .select(["id", "taxCodeId", "taxPercent", "quantity", "updatedBy"])
    .where("companyId", "=", f.companyId)
    .orderBy("id")
    .execute();

describe("a sales invoice line", () => {
  const line = (f: Fixture, invoiceId: string) => ({
    invoiceId,
    invoiceLineType: "Service" as const,
    itemId: f.serviceId,
    methodType: "Pull from Inventory" as const,
    unitOfMeasureCode: "EA",
    quantity: 1,
    unitPrice: 1000,
    customFields: {}
  });

  for (const [name, sent, expected] of [
    ["sent with no code takes the customer's, at its rate", {}, ["standard", 0.0825]],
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
    twoCompanyTest(name, async ({ ours, as }) => {
      const code = await taxCodes(ours);
      const invoiceId = await salesInvoice(ours);
      const { code: sentCode, taxPercent = 0 } = sent as {
        code?: Code | "";
        taxPercent?: number;
      };

      const result = await invoicing.createSalesInvoiceLine(
        as.employee(INVOICING),
        {
          ...line(ours, invoiceId),
          taxPercent,
          ...(sentCode === undefined
            ? {}
            : { taxCodeId: sentCode && code(sentCode) })
        }
      );

      expect(result.error).toBeNull();
      expect(await salesLinesOf(ours)).toMatchObject([
        {
          taxCodeId: expected[0] && code(expected[0]),
          taxPercent: expected[1]
        }
      ]);
    });
  }

  twoCompanyTest("is refused another company's code", async ({ ours, theirs, as }) => {
    await taxCodes(ours);
    const foreign = await taxCodes(theirs);

    const result = await invoicing.createSalesInvoiceLine(
      as.employee(INVOICING),
      {
        ...line(ours, await salesInvoice(ours)),
        taxCodeId: foreign("standard"),
        taxPercent: 0.0825
      }
    );

    expect(result.error?.category).toBe("validation");
    expect(await salesLinesOf(ours)).toEqual([]);
  });

  twoCompanyTest("updated is held to its stored code's rate, and on one out of force keeps only an unchanged tax", async ({ ours, as }) => {
    const code = await taxCodes(ours);
    const invoiceId = await salesInvoice(ours);
    const current = await salesInvoiceLine(ours, invoiceId, "1", {
      taxCodeId: code("standard"),
      taxPercent: 0.0825
    });
    const expired = await salesInvoiceLine(ours, invoiceId, "2", {
      taxCodeId: code("expired"),
      taxPercent: 0.0825
    });
    const update = (
      id: string,
      sent: { taxCodeId?: string; taxPercent: number; quantity?: number }
    ) =>
      invoicing.updateSalesInvoiceLine(as.employee(INVOICING), {
        ...line(ours, invoiceId),
        id,
        ...sent
      });

    expect((await update(current, { taxPercent: 0.2 })).error).toBeNull();
    const changed = await update(expired, {
      taxCodeId: code("expired"),
      taxPercent: 0.1
    });
    expect(changed.error?.message).toContain(DATE);
    const unchanged = await update(expired, {
      taxCodeId: code("expired"),
      taxPercent: 0.0825,
      quantity: 3
    });
    expect(unchanged.error).toBeNull();

    expect(await salesLinesOf(ours)).toMatchObject([
      { id: current, taxCodeId: code("standard"), taxPercent: 0.0825 },
      { id: expired, taxCodeId: code("expired"), taxPercent: 0.0825, quantity: 3 }
    ]);
  });
});

describe("recalculating a sales invoice's taxes", () => {
  const recalculate = (
    f: Fixture,
    client: Parameters<typeof recalculateSalesDocumentTaxes>[0],
    documentId: string,
    db = f.db
  ) =>
    recalculateSalesDocumentTaxes(client, db, {
      companyId: f.companyId,
      userId: USER,
      document: "salesInvoice",
      documentId
    });
  /** An invoice with a line whose code was cleared, and one already right. */
  async function invoice(f: Fixture, code: (code: Code) => string) {
    const id = await salesInvoice(f);
    await salesInvoiceLine(f, id, "cleared", {
      taxCodeId: null,
      taxPercent: 0.03
    });
    await salesInvoiceLine(f, id, "right", {
      taxCodeId: code("standard"),
      taxPercent: 0.0825
    });
    return id;
  }

  twoCompanyTest("gives a cleared code back, and writes only the lines that change", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    const id = await invoice(ours, code);

    const result = await recalculate(ours, client, id);

    expect(result).toEqual({ data: { updated: 1 }, error: null });
    const standard = { taxCodeId: code("standard"), taxPercent: 0.0825 };
    expect(await salesLinesOf(ours)).toMatchObject([
      { ...standard, updatedBy: USER },
      { ...standard, updatedBy: null }
    ]);
  });

  twoCompanyTest("writes nothing on another company's invoice, or with a code out of force", async ({ ours, theirs, client }) => {
    const code = await taxCodes(ours);
    const id = await invoice(ours, code);
    const before = await salesLinesOf(ours);

    await recalculate(theirs, client, id);
    expect(await salesLinesOf(ours)).toEqual(before);

    await assign(ours, code("expired"));
    const result = await recalculate(ours, client, id);
    expect(result).toMatchObject({
      refused: true,
      error: expect.stringContaining(DATE)
    });
    expect(await salesLinesOf(ours)).toEqual(before);
  });

  // The invoice posts after the recalculation read its lines.
  twoCompanyTest("takes the invoice's lock before it writes, and writes nothing once it is posted", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    const id = await invoice(ours, code);
    const before = await salesLinesOf(ours);
    const [posting, waiting] = await Promise.all([
      connectLocalTestDatabase(),
      connectLocalTestDatabase()
    ]);
    try {
      const waiterPid = await backendPid(waiting);
      const holderPid = await backendPid(posting);
      let done = false;
      let recalculated: ReturnType<typeof recalculate> | undefined;
      await posting.transaction().execute(async (trx) => {
        await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
        await trx
          .updateTable("salesInvoice")
          .set({ status: "Submitted" })
          .where("id", "=", id)
          .execute();
        recalculated = recalculate(ours, client, id, waiting).finally(() => {
          done = true;
        });
        await waitUntilBlocked(ours.db, holderPid, waiterPid, () => done);
        expect(done).toBe(false);
      });

      expect(await recalculated).toMatchObject({ refused: true });
      expect(await salesLinesOf(ours)).toEqual(before);
    } finally {
      await posting.destroy();
      await waiting.destroy();
    }
  });
});

describe("a contract line", () => {
  async function contract(f: Fixture, code: string | null) {
    const id = `${f.prefix}-contract`;
    const lineId = `${f.prefix}-contract-line`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("customerContract")
        .values({
          id,
          customerContractId: "CON-1",
          name: "Support",
          customerId: f.customerId,
          closeDate: DATE,
          startDate: DATE,
          currencyCode: "USD",
          companyId: f.companyId,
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
            itemId: f.serviceId,
            quantity: 1,
            rate: 100,
            rateUnit: "Month",
            startDate: DATE,
            taxCodeId: code,
            taxPercent: 0.0825,
            companyId: f.companyId,
            createdBy: USER
          })
          .execute();
      }
    });
    return { id, lineId };
  }
  const contractLines = (f: Fixture) =>
    f.db
      .selectFrom("customerContractLine")
      .select(["itemId", "taxCodeId", "taxPercent", "description"])
      .where("companyId", "=", f.companyId)
      .execute();
  const add = (
    f: Fixture,
    client: Parameters<typeof insertContractLines>[0],
    customerContractId: string,
    itemIds: string[]
  ) =>
    insertContractLines(client, {
      customerContractId,
      companyId: f.companyId,
      createdBy: USER,
      itemIds,
      revenueType: "Recurring",
      rateUnit: "Month",
      startDate: DATE,
      projectId: null
    });

  twoCompanyTest("takes the customer's code, and none on an exempt service", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    const { id } = await contract(ours, null);

    const result = await add(ours, client, id, [ours.serviceId, free(ours)]);

    expect(result.error).toBeNull();
    expect(await contractLines(ours)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: ours.serviceId,
          taxCodeId: code("standard"),
          taxPercent: 0.0825
        }),
        expect.objectContaining({
          itemId: free(ours),
          taxCodeId: null,
          taxPercent: 0
        })
      ])
    );
  });

  twoCompanyTest("is added for exempt services only, while the customer's code is out of force", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    await assign(ours, code("expired"));
    const { id } = await contract(ours, null);

    const taxed = await add(ours, client, id, [free(ours), ours.serviceId]);
    expect(taxed.error).not.toBeNull();
    expect(await contractLines(ours)).toEqual([]);

    expect((await add(ours, client, id, [free(ours)])).error).toBeNull();
    expect(await contractLines(ours)).toHaveLength(1);
  });

  twoCompanyTest("updated is held to its stored code's rate, and on one out of force keeps only an unchanged tax", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    const { id, lineId } = await contract(ours, code("standard"));
    const update = (sent: object) =>
      updateContractLine(client, ours.db, {
        id: lineId,
        customerContractId: id,
        revenueType: "Recurring",
        itemId: ours.serviceId,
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
    expect(await contractLines(ours)).toMatchObject([
      { taxCodeId: code("standard"), taxPercent: 0.0825 }
    ]);

    await seed(ours, (trx) =>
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
    expect(await contractLines(ours)).toMatchObject([
      { taxCodeId: code("expired"), taxPercent: 0.0825, description: "Renamed" }
    ]);
  });
});

describe("a rental agreement's charge", () => {
  async function agreementLine(f: Fixture, taxCodeId: string) {
    const id = `${f.prefix}-rental`;
    const lineId = `${f.prefix}-rental-line`;
    await seed(f, async (trx) => {
      // No triggers: an Active agreement is reached through its own posting.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("rentalAgreement")
        .values({
          id,
          rentalAgreementId: "RA-1",
          status: "Active",
          customerId: f.customerId,
          locationId: f.locationId,
          startDate: DATE,
          currencyCode: "USD",
          discountRate: 0.05,
          taxCodeId,
          taxPercent: 0.0825,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("rentalAgreementLine")
        .values({
          id: lineId,
          rentalAgreementId: id,
          status: "On Rent",
          itemId: f.serviceId,
          rate: 100,
          companyId: f.companyId,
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
  const chargesOf = (f: Fixture) =>
    f.db
      .selectFrom("rentalAgreementCharge")
      .select(["taxCodeId", "taxPercent"])
      .where("companyId", "=", f.companyId)
      .execute();

  twoCompanyTest("takes the agreement's code at its rate, or the sent percent for an empty one", async ({ ours, as }) => {
    const code = await taxCodes(ours);
    const lineId = await agreementLine(ours, code("standard"));
    const ctx = as.employee({ sales: "all" });

    const coded = await sales.createRentalAgreementCharge(ctx, charge(lineId));
    expect(coded.error).toBeNull();
    expect(await chargesOf(ours)).toEqual([
      { taxCodeId: code("standard"), taxPercent: 0.0825 }
    ]);

    const empty = await sales.createRentalAgreementCharge(ctx, charge(lineId, ""));
    expect(empty.error).toBeNull();
    expect(await chargesOf(ours)).toContainEqual({
      taxCodeId: null,
      taxPercent: 0.05
    });
  });

  twoCompanyTest("is not added to another company's agreement", async ({ theirs, as }) => {
    const code = await taxCodes(theirs);
    const lineId = await agreementLine(theirs, code("standard"));

    const result = await sales.createRentalAgreementCharge(
      as.employee({ sales: "all" }),
      charge(lineId)
    );

    expect(result.error?.category).toBe("notFound");
    expect(await chargesOf(theirs)).toEqual([]);
  });
});

describe("a service job's invoice lines", () => {
  twoCompanyTest("take the customer's code on the invoice date, and none on an exempt item", async ({ ours, theirs, as }) => {
    const code = await taxCodes(ours);
    await taxCodes(theirs);
    const taxed = { taxCodeId: code("standard"), taxPercent: 0.0825 };

    await ours.db.transaction().execute(async (trx) => {
      const taxOf = await serviceInvoiceLineTaxes(as.system(), trx, {
        customerId: ours.customerId,
        customerLocationId: null,
        date: DATE,
        itemIds: [null, ours.serviceId, free(ours)]
      });

      // A labor line has no item: taxed as any line.
      expect(taxOf(null)).toEqual(taxed);
      expect(taxOf(ours.serviceId)).toEqual(taxed);
      expect(taxOf(free(ours))).toEqual({ taxCodeId: null, taxPercent: 0 });
    });
  });
});

describe("retiring a tax code", () => {
  const activeOf = (f: Fixture, id: string) =>
    f.db
      .selectFrom("taxCode")
      .select(["active", "updatedBy"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  twoCompanyTest("is refused while a customer names it, and stamps who retired it once none does", async ({ ours, client }) => {
    const code = await taxCodes(ours);
    const retire = (taxCodeId: string) =>
      deleteTaxCode(client, ours.db, {
        taxCodeId,
        companyId: ours.companyId,
        userId: USER
      });

    expect((await retire(code("standard"))).error).toContain("1 customer");
    expect(await activeOf(ours, code("standard"))).toEqual({
      active: true,
      updatedBy: null
    });

    expect((await retire(code("reduced"))).error).toBeNull();
    expect(await activeOf(ours, code("reduced"))).toEqual({
      active: false,
      updatedBy: USER
    });
  });

  twoCompanyTest("reports a retire that reached no row: another company's, or one its access hides", async ({ ours, theirs, client }) => {
    const foreign = (await taxCodes(theirs))("reduced");

    const result = await deleteTaxCode(client, ours.db, {
      taxCodeId: foreign,
      companyId: ours.companyId,
      userId: USER
    });

    expect(result.error).not.toBeNull();
    expect(await activeOf(theirs, foreign)).toMatchObject({ active: true });
  });
});
