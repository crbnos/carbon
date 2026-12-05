// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A document keeps its currency and that currency's rate together: whatever
// changes the one stamps the other.

import { expectOk } from "@carbon/testing/result";
import type { callersOf } from "@tests/helpers/callers";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import {
  updatePurchaseInvoiceField,
  updateSalesInvoiceField
} from "~/modules/invoicing/invoicing.server";
import {
  updatePurchaseOrders,
  updateReturnOrders,
  updateSupplierQuotes
} from "~/modules/purchasing/purchasing.server";
import {
  updateQuoteField,
  updateSalesOrderField,
  updateSalesReturnOrderField
} from "~/modules/sales/sales.server";

type EuroParties = { customer: string; supplier: string };
type Context = ReturnType<ReturnType<typeof callersOf>["system"]>;

/** Each Draft document, how its currency is set, and how it is given a party
 *  who trades in euros. */
const DOCUMENTS = [
  {
    table: "quote",
    setCurrency: (ctx: Context, ids: string[]) =>
      updateQuoteField(ctx, { ids, field: "currencyCode", value: "EUR" }),
    setParty: (ctx: Context, ids: string[], { customer }: EuroParties) =>
      updateQuoteField(ctx, { ids, field: "customerId", value: customer })
  },
  {
    table: "salesOrder",
    setCurrency: (ctx: Context, ids: string[]) =>
      updateSalesOrderField(ctx, { ids, field: "currencyCode", value: "EUR" }),
    setParty: (ctx: Context, ids: string[], { customer }: EuroParties) =>
      updateSalesOrderField(ctx, { ids, field: "customerId", value: customer })
  },
  {
    table: "salesReturnOrder",
    setCurrency: (ctx: Context, ids: string[]) =>
      updateSalesReturnOrderField(ctx, {
        ids,
        field: "currencyCode",
        value: "EUR"
      }),
    setParty: (ctx: Context, ids: string[], { customer }: EuroParties) =>
      updateSalesReturnOrderField(ctx, {
        ids,
        field: "customerId",
        value: customer
      })
  },
  {
    table: "salesInvoice",
    setCurrency: (ctx: Context, ids: string[]) =>
      updateSalesInvoiceField(ctx, {
        ids,
        field: "currencyCode",
        value: "EUR"
      }),
    setParty: (ctx: Context, ids: string[], { customer }: EuroParties) =>
      updateSalesInvoiceField(ctx, {
        ids,
        field: "invoiceCustomerId",
        value: customer
      })
  },
  {
    table: "supplierQuote",
    setCurrency: (ctx: Context, ids: string[]) =>
      updateSupplierQuotes(ctx, { ids, field: "currencyCode", value: "EUR" }),
    setParty: (ctx: Context, ids: string[], { supplier }: EuroParties) =>
      updateSupplierQuotes(ctx, { ids, field: "supplierId", value: supplier })
  },
  {
    table: "purchaseOrder",
    setCurrency: (ctx: Context, ids: string[]) =>
      updatePurchaseOrders(ctx, { ids, field: "currencyCode", value: "EUR" }),
    setParty: (ctx: Context, ids: string[], { supplier }: EuroParties) =>
      updatePurchaseOrders(ctx, { ids, field: "supplierId", value: supplier })
  },
  {
    table: "purchaseReturnOrder",
    setCurrency: (ctx: Context, ids: string[]) =>
      updateReturnOrders(ctx, { ids, field: "currencyCode", value: "EUR" }),
    setParty: (ctx: Context, ids: string[], { supplier }: EuroParties) =>
      updateReturnOrders(ctx, { ids, field: "supplierId", value: supplier })
  },
  {
    table: "purchaseInvoice",
    setCurrency: (ctx: Context, ids: string[]) =>
      updatePurchaseInvoiceField(ctx, {
        ids,
        field: "currencyCode",
        value: "EUR"
      }),
    setParty: (ctx: Context, ids: string[], { supplier }: EuroParties) =>
      updatePurchaseInvoiceField(ctx, {
        ids,
        field: "invoiceSupplierId",
        value: supplier
      })
  }
] as const;

/** One Draft of each document in US dollars at 1, a euro rate of 0.8, and a
 *  customer and a supplier who trade in euros. Each document's id is
 *  `<prefix>-<table>`. */
async function draftDocuments(company: Company): Promise<EuroParties> {
  const { prefix, companyId, customerId, supplierId, today } = company;
  const customer = `${prefix}-euro-customer`;
  const supplier = `${prefix}-euro-supplier`;
  const supplierInteractionId = `${prefix}-interaction`;
  const header = (table: string) => ({
    id: `${prefix}-${table}`,
    currencyCode: "USD",
    exchangeRate: 1,
    companyId,
    createdBy: USER
  });
  await seed(company, async (trx) => {
    await trx
      .insertInto("currency")
      .values({
        code: "EUR",
        decimalPlaces: 2,
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("exchangeRateOverride")
      .values({ companyId, currencyCode: "EUR", rate: 0.8, createdBy: USER })
      .execute();
    await trx
      .insertInto("customer")
      .values({
        id: customer,
        readableId: "EURO",
        name: customer,
        currencyCode: "EUR",
        companyId
      })
      .execute();
    await trx
      .insertInto("supplier")
      .values({
        id: supplier,
        readableId: "EURO",
        name: supplier,
        currencyCode: "EUR",
        companyId
      })
      .execute();
    await trx
      .insertInto("supplierInteraction")
      .values({ id: supplierInteractionId, supplierId, companyId })
      .execute();
    await trx
      .insertInto("quote")
      .values({ ...header("quote"), quoteId: "Q-1", customerId })
      .execute();
    await trx
      .insertInto("salesOrder")
      .values({ ...header("salesOrder"), salesOrderId: "SO-1", customerId })
      .execute();
    await trx
      .insertInto("salesReturnOrder")
      .values({
        ...header("salesReturnOrder"),
        salesReturnOrderId: "SRO-1",
        orderDate: today,
        customerId
      })
      .execute();
    await trx
      .insertInto("salesInvoice")
      .values({
        ...header("salesInvoice"),
        invoiceId: "SI-1",
        dateIssued: today,
        customerId
      })
      .execute();
    await trx
      .insertInto("supplierQuote")
      .values({
        ...header("supplierQuote"),
        supplierQuoteId: "SQ-1",
        status: "Draft",
        supplierInteractionId,
        supplierId
      })
      .execute();
    await trx
      .insertInto("purchaseOrder")
      .values({
        ...header("purchaseOrder"),
        purchaseOrderId: "PO-1",
        supplierInteractionId,
        supplierId
      })
      .execute();
    await trx
      .insertInto("purchaseReturnOrder")
      .values({
        ...header("purchaseReturnOrder"),
        purchaseReturnOrderId: "PRO-1",
        orderDate: today,
        supplierId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        ...header("purchaseInvoice"),
        invoiceId: "PI-1",
        dateIssued: today,
        supplierInteractionId,
        supplierId
      })
      .execute();
  });
  return { customer, supplier };
}

async function currencyOf(company: Company, table: string) {
  const { rows } = await sql<{ currencyCode: string; exchangeRate: string }>`
    SELECT "currencyCode", "exchangeRate" FROM ${sql.table(table)}
    WHERE "id" = ${`${company.prefix}-${table}`}
      AND "companyId" = ${company.companyId}
  `.execute(company.db);
  return rows.map((row) => [row.currencyCode, Number(row.exchangeRate)]);
}

describe.for(DOCUMENTS)(
  "a Draft $table",
  ({ table, setCurrency, setParty }) => {
    test("takes the rate of its new currency", async ({
      company,
      as,
      connect
    }) => {
      await draftDocuments(company);
      // An edit of a purchase order holds one connection for its lock.
      const pg = await connect({ maxConnections: 2 });

      const result = await setCurrency(as.system({ pg }), [
        `${company.prefix}-${table}`
      ]);

      expectOk(result);
      expect(await currencyOf(company, table)).toEqual([["EUR", 0.8]]);
    });

    test("takes its new customer's or supplier's currency and that currency's rate", async ({
      company,
      as,
      connect
    }) => {
      const parties = await draftDocuments(company);
      const pg = await connect({ maxConnections: 2 });

      const result = await setParty(
        as.system({ pg }),
        [`${company.prefix}-${table}`],
        parties
      );

      expectOk(result);
      expect(await currencyOf(company, table)).toEqual([["EUR", 0.8]]);
    });
  }
);
