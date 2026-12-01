// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { SCALE } from "@carbon/database/precision";
import { employee, testContext } from "@e2e/helpers/test-context";
import { describe, expect, it } from "vitest";
import { purchaseInvoiceLineValidator } from "~/modules/invoicing/invoicing.models";
import {
  createPurchaseInvoiceLine,
  updatePurchaseInvoiceLine
} from "~/modules/invoicing/invoicing.server";
import {
  upsertPurchaseInvoiceDelivery,
  upsertPurchaseInvoiceLine
} from "~/modules/invoicing/invoicing.service";
import { purchaseOrderLineValidator } from "~/modules/purchasing/purchasing.models";
import {
  createPurchaseOrderLine,
  updatePurchaseOrderLine
} from "~/modules/purchasing/purchasing.server";
import {
  roundSettlementAmounts,
  upsertPurchaseOrderLine
} from "~/modules/purchasing/purchasing.service";
import { unitPriceNote } from "~/modules/shared/shared.models";

type Write = { table: string; op: "insert" | "update"; values: unknown };

/** A Supabase client that answers each table's reads with `rows[table]` and
 *  records what is read and written. */
function fakeClient(rows: Record<string, unknown>) {
  const reads: string[] = [];
  const writes: Write[] = [];
  const from = (table: string) => {
    reads.push(table);
    const result = { data: rows[table] ?? null, error: null };
    const builder: unknown = new Proxy(
      {},
      {
        get(_target, method: string) {
          if (method === "then") {
            return (resolve: (value: typeof result) => void) => resolve(result);
          }
          return (values: unknown) => {
            if (method === "insert" || method === "update") {
              writes.push({ table, op: method, values });
            }
            return builder;
          };
        }
      }
    );
    return builder;
  };
  return { client: { from } as never, reads, writes };
}

const document = (currencyCode: string | null, decimalPlaces: number) => ({
  purchaseOrder: {
    currencyCode,
    company: { companyGroupId: "group-1", baseCurrencyCode: "USD" }
  },
  purchaseInvoice: {
    currencyCode,
    company: { companyGroupId: "group-1", baseCurrencyCode: "USD" }
  },
  currency: { decimalPlaces }
});

describe("roundSettlementAmounts", () => {
  it("rounds supplier tax and shipping to the document currency's decimals", async () => {
    const { client } = fakeClient(document("USD", 2));
    const rounded = await roundSettlementAmounts(
      client,
      "purchaseOrder",
      "po-1",
      {
        supplierTaxAmount: 302.8864,
        supplierShippingCost: 285.5779,
        supplierUnitPrice: 0.1893
      }
    );
    expect(rounded.data).toEqual({
      supplierTaxAmount: 302.89,
      supplierShippingCost: 285.58,
      supplierUnitPrice: 0.1893
    });
  });

  it("rounds half away from zero, at a currency with no minor unit too", async () => {
    const usd = fakeClient(document("USD", 2));
    const jpy = fakeClient(document("JPY", 0));
    const tax = (client: never, supplierTaxAmount: number) =>
      roundSettlementAmounts(client, "purchaseInvoice", "pi-1", {
        supplierTaxAmount
      }).then((rounded) => rounded.data?.supplierTaxAmount);

    expect(await tax(usd.client, 1.005)).toBe(1.01);
    expect(await tax(usd.client, -1.005)).toBe(-1.01);
    expect(await tax(jpy.client, 302.5)).toBe(303);
  });

  it("falls back to the company's base currency when the document has none", async () => {
    const { client } = fakeClient(document(null, 2));
    const rounded = await roundSettlementAmounts(
      client,
      "purchaseOrder",
      "po-1",
      {
        supplierShippingCost: 9.999
      }
    );
    expect(rounded.data).toEqual({ supplierShippingCost: 10 });
  });

  it("reads nothing for a row whose amounts are whole or not sent", async () => {
    const { client, reads } = fakeClient({});
    const row = { supplierTaxAmount: 0, supplierUnitPrice: 0.223229 };
    const rounded = await roundSettlementAmounts(
      client,
      "purchaseOrder",
      "po-1",
      row
    );
    expect(rounded.data).toBe(row);
    expect(reads).toEqual([]);
  });

  it("refuses when the document's currency is not set up", async () => {
    const { client } = fakeClient({ ...document("XTS", 2), currency: null });
    const rounded = await roundSettlementAmounts(
      client,
      "purchaseOrder",
      "po-1",
      {
        supplierTaxAmount: 1.234
      }
    );
    expect(rounded.error?.message).toBe(
      "Currency XTS is not set up for this company"
    );
  });
});

describe("saving a purchase order line", () => {
  it("stores its tax and shipping at the order currency's decimals", async () => {
    const { client, writes } = fakeClient({
      ...document("USD", 2),
      // The stored row the edit's completion flags are restated from.
      purchaseOrderLine: { purchaseQuantity: 3000 }
    });
    await upsertPurchaseOrderLine(client, {
      id: "line-1",
      purchaseOrderId: "po-1",
      purchaseOrderLineType: "G/L Account",
      accountId: "acc-1",
      description: "Freight",
      purchaseQuantity: 3000,
      supplierUnitPrice: 0.22323,
      supplierShippingCost: 285.5779,
      supplierTaxAmount: 302.8864,
      taxPercent: 0,
      companyId: "co-1",
      updatedBy: "user-1"
    });
    expect(
      writes.find((write) => write.table === "purchaseOrderLine")
    ).toMatchObject({
      op: "update",
      values: {
        supplierTaxAmount: 302.89,
        supplierShippingCost: 285.58,
        supplierUnitPrice: 0.22323
      }
    });
  });
});

describe("saving a purchase invoice line", () => {
  const line = {
    invoiceId: "pi-1",
    invoiceLineType: "Comment" as const,
    description: "Freight",
    quantity: 3000,
    supplierUnitPrice: 0.22323,
    supplierShippingCost: 285.5779,
    supplierTaxAmount: 302.8864,
    taxPercent: 0
  };

  it("stores a new line's tax and shipping at the invoice currency's decimals", async () => {
    const { client, writes } = fakeClient({
      ...document("USD", 2),
      purchaseInvoiceLine: []
    });
    await upsertPurchaseInvoiceLine(client, {
      ...line,
      companyId: "co-1",
      createdBy: "user-1"
    });
    expect(writes).toEqual([
      {
        table: "purchaseInvoiceLine",
        op: "insert",
        values: [
          expect.objectContaining({
            supplierTaxAmount: 302.89,
            supplierShippingCost: 285.58,
            supplierUnitPrice: 0.22323
          })
        ]
      }
    ]);
  });

  it("stores an edited line's tax and shipping the same way", async () => {
    const { client, writes } = fakeClient(document("USD", 2));
    await upsertPurchaseInvoiceLine(client, {
      ...line,
      id: "line-1",
      updatedBy: "user-1"
    });
    expect(writes[0]).toMatchObject({
      op: "update",
      values: { supplierTaxAmount: 302.89, supplierShippingCost: 285.58 }
    });
  });

  it("stores the invoice's header shipping cost the same way", async () => {
    const { client, writes } = fakeClient(document("USD", 2));
    await upsertPurchaseInvoiceDelivery(client, {
      id: "pi-1",
      supplierShippingCost: 12.345,
      companyId: "co-1",
      updatedBy: "user-1"
    });
    expect(writes[0]).toMatchObject({
      table: "purchaseInvoiceDelivery",
      values: { supplierShippingCost: 12.35 }
    });
  });
});

describe("a purchase line's unit price", () => {
  const message = "Unit price can have at most 5 decimal places";
  const orderLine = {
    purchaseOrderId: "po-1",
    purchaseOrderLineType: "G/L Account" as const,
    accountId: "acc-1",
    description: "Freight"
  };
  const invoiceLine = {
    invoiceId: "pi-1",
    invoiceLineType: "G/L Account" as const,
    accountId: "acc-1",
    description: "Freight"
  };

  it("is refused by the form validators past five decimals, and accepted at five", () => {
    for (const [validator, base] of [
      [purchaseOrderLineValidator, orderLine],
      [purchaseInvoiceLineValidator, invoiceLine]
    ] as const) {
      const refused = validator.safeParse({
        ...base,
        supplierUnitPrice: "0.223229"
      });
      expect(refused.error?.issues).toMatchObject([
        { path: ["supplierUnitPrice"], message }
      ]);
      const accepted = validator.safeParse({
        ...base,
        supplierUnitPrice: "0.22323"
      });
      expect(accepted.data?.supplierUnitPrice).toBe(0.22323);
    }
  });

  it("is refused by the API past five decimals, before anything is read or written", async () => {
    const ctx = () =>
      testContext({ actor: employee({ purchasing: "all", invoicing: "all" }) });
    const refusals = await Promise.all([
      createPurchaseOrderLine(ctx(), {
        ...orderLine,
        supplierUnitPrice: 0.223229
      }),
      updatePurchaseOrderLine(ctx(), {
        ...orderLine,
        id: "line-1",
        supplierUnitPrice: 0.276378
      }),
      createPurchaseInvoiceLine(ctx(), {
        ...invoiceLine,
        supplierUnitPrice: 0.223229
      }),
      updatePurchaseInvoiceLine(ctx(), {
        ...invoiceLine,
        id: "line-1",
        supplierUnitPrice: 0.276378
      })
    ]);
    for (const refusal of refusals) {
      expect(refusal.error).toMatchObject({ category: "validation" });
      expect(refusal.error?.message).toContain(message);
      expect(refusal.error?.message).toContain("supplierUnitPrice");
    }
  });

  it("is documented on the API schema at the scale it enforces", () => {
    expect(unitPriceNote).toContain(`At most ${SCALE} decimal places`);
  });

  it("passes the API's input check at five decimals", async () => {
    // The test context has no database: past the input check, the call
    // stops at its first read.
    const result = await createPurchaseOrderLine(
      testContext({ actor: employee({ purchasing: "all" }) }),
      { ...orderLine, supplierUnitPrice: 0.22323 }
    );
    expect(result.error).toMatchObject({ category: "internal" });
  });
});
