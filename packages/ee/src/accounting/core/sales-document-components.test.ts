// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { EPSILON, round } from "@carbon/database/precision";
import { describe, expect, it } from "vitest";
import { SalesInvoiceSchema } from "./models";
import {
  assertNoAssetDisposalComponents,
  buildSalesDocumentComponents,
  hasSalesRevenueComponent,
  hasServiceRevenueComponent,
  isRevenueComponent,
  isServiceRevenueComponent
} from "./sales-document-components";
import {
  requirePostedSalesAccountId,
  requirePostedServiceRevenueAccountId,
  requirePostedShippingAccountId,
  resolveReplayedRevenueAccounts
} from "./sales-invoice-source";
import type { Accounting } from "./types";

/**
 * The structured facts a parked operation keeps: `failOperation` records
 * `errorCode`/`warning` from `JournalEntrySyncError.failure`, and the invoice id
 * is what tells a reader WHICH document to open — which is the whole point of
 * raising per invoice rather than per batch.
 */
function failureOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    const failure = (error as { failure?: Record<string, unknown> }).failure;
    return {
      errorCode: failure?.errorCode,
      warning: failure?.warning,
      invoiceId: (failure?.metadata as { invoiceId?: string } | undefined)
        ?.invoiceId
    };
  }
  return null;
}

function fixture() {
  return {
    id: "invoice",
    invoiceId: "INV-1",
    companyId: "company",
    customerId: "customer",
    customerExternalId: null,
    status: "Submitted",
    currencyCode: "EUR",
    exchangeRate: 0.8,
    baseCurrencyCode: "USD",
    baseCurrencyDecimalPlaces: 2,
    currencyDecimalPlaces: 2,
    headerShippingCost: 5,
    shippingRevenueAccountId: "acct-shipping",
    salesRevenueAccountId: "acct-sales",
    dateIssued: "2026-09-07",
    dateDue: null,
    datePaid: null,
    customerReference: null,
    subtotal: 133,
    totalTax: 13,
    totalDiscount: 0,
    totalAmount: 151,
    balance: 151,
    updatedAt: "2026-09-07T00:00:00.000Z",
    lines: [
      {
        id: "line",
        invoiceLineType: "Service",
        itemId: "item",
        itemCode: "SERVICE",
        description: "Work",
        quantity: 1,
        unitPrice: 100,
        convertedUnitPrice: 80,
        shippingCost: 10,
        addOnCost: 20,
        nonTaxableAddOnCost: 3,
        taxPercent: 0.1,
        taxCodeId: null as string | null,
        taxesShipping: false,
        lineAmount: 100
      }
    ]
  };
}
const build = (source: ReturnType<typeof fixture>) =>
  buildSalesDocumentComponents(source as Accounting.SalesInvoice);

describe("buildSalesDocumentComponents", () => {
  it("exports base151 as document120.80 with net98.40 Sales, net12 Shipping and native tax10.40", () => {
    const result = build(fixture());
    expect(result).toMatchObject({
      invoiceId: "invoice",
      currencyCode: "EUR",
      decimalPlaces: 2,
      subtotal: 110.4,
      totalTax: 10.4,
      totalAmount: 120.8,
      balance: 120.8
    });
    expect(
      result.components.map(
        ({
          id,
          kind,
          netAmount,
          taxAmount,
          quantity,
          taxPercent,
          sourceLineId
        }) => ({
          id,
          kind,
          netAmount,
          taxAmount,
          quantity,
          taxPercent,
          sourceLineId
        })
      )
    ).toEqual([
      {
        id: "line:Merchandise",
        kind: "Merchandise",
        netAmount: 80,
        taxAmount: 8,
        quantity: 1,
        taxPercent: 0.1,
        sourceLineId: "line"
      },
      {
        id: "line:TaxableAddOn",
        kind: "TaxableAddOn",
        netAmount: 16,
        taxAmount: 1.6,
        quantity: 1,
        taxPercent: 0.1,
        sourceLineId: "line"
      },
      {
        id: "line:NonTaxableAddOn",
        kind: "NonTaxableAddOn",
        netAmount: 2.4,
        taxAmount: 0,
        quantity: 1,
        taxPercent: 0,
        sourceLineId: "line"
      },
      {
        id: "line:LineShipping",
        kind: "LineShipping",
        netAmount: 8,
        taxAmount: 0.8,
        quantity: 1,
        taxPercent: 0.1,
        sourceLineId: "line"
      },
      {
        id: "invoice:HeaderShipping",
        kind: "HeaderShipping",
        netAmount: 4,
        taxAmount: 0,
        quantity: 1,
        taxPercent: 0,
        sourceLineId: null
      }
    ]);
    expect(result.components[0]).toMatchObject({
      itemId: "item",
      itemCode: "SERVICE",
      description: "Work",
      unitAmount: 80
    });
    expect(
      result.components.find((line) => line.kind === "HeaderShipping")?.itemId
    ).toBeNull();
  });

  it("ignores comments and retains positive add-ons when merchandise quantity is zero", () => {
    const source = fixture();
    source.headerShippingCost = 0;
    source.subtotal = 20;
    source.totalTax = 2;
    source.totalAmount = 22;
    source.balance = 22;
    source.lines[0] = {
      ...source.lines[0]!,
      quantity: 0,
      shippingCost: 0,
      nonTaxableAddOnCost: 0
    };
    source.lines.push({
      ...source.lines[0]!,
      id: "comment",
      invoiceLineType: "Comment",
      quantity: 100,
      unitPrice: 100
    });
    const result = build(source);
    expect(result.components).toHaveLength(1);
    expect(result.components[0]).toMatchObject({
      kind: "TaxableAddOn",
      netAmount: 16,
      taxAmount: 1.6,
      quantity: 1,
      itemId: "item"
    });
    expect(result.totalAmount).toBe(17.6);
  });

  it("taxes header shipping at the line's rate when its code taxes shipping", () => {
    const source = fixture();
    source.lines[0] = {
      ...source.lines[0]!,
      taxCodeId: "uk20",
      taxesShipping: true
    };
    // The view adds 5 × 10% of header shipping tax.
    source.totalTax = 13.5;
    source.totalAmount = 151.5;
    source.balance = 151.5;
    const result = build(source);
    expect(
      result.components.find((c) => c.kind === "HeaderShipping")
    ).toMatchObject({
      id: "invoice:HeaderShipping",
      taxCodeId: "uk20",
      taxPercent: 0.1,
      netAmount: 4,
      taxAmount: 0.4
    });
    expect(result.totalTax).toBe(10.8);
    expect(
      round(
        result.components.reduce((t, c) => t + c.taxAmount, 0),
        2
      )
    ).toBe(10.8);
  });

  it("sends a non-taxable add-on with no tax code, whatever the line's", () => {
    const source = fixture();
    source.lines[0] = { ...source.lines[0]!, taxCodeId: "uk20" };
    const components = build(source).components;
    expect(
      components.find((c) => c.kind === "NonTaxableAddOn")?.taxCodeId
    ).toBeNull();
    expect(components.find((c) => c.kind === "Merchandise")?.taxCodeId).toBe(
      "uk20"
    );
  });

  it("splits header shipping into a taxed and an untaxed share by line", () => {
    const source = fixture();
    source.currencyCode = "USD";
    source.exchangeRate = 1;
    source.headerShippingCost = 10;
    const plain = {
      ...source.lines[0]!,
      convertedUnitPrice: 100,
      shippingCost: 0,
      addOnCost: 0,
      nonTaxableAddOnCost: 0
    };
    source.lines = [
      {
        ...plain,
        id: "a",
        taxPercent: 0.2,
        taxCodeId: "a",
        taxesShipping: true
      },
      {
        ...plain,
        id: "b",
        taxPercent: 0.1,
        taxCodeId: "b",
        taxesShipping: false
      }
    ];
    source.subtotal = 200;
    source.totalTax = 31;
    source.totalAmount = 241;
    source.balance = 241;
    const header = build(source).components.filter(
      (c) => c.kind === "HeaderShipping"
    );
    expect(header).toEqual([
      expect.objectContaining({
        id: "invoice:HeaderShipping",
        taxCodeId: "a",
        taxPercent: 0.2,
        netAmount: 5,
        taxAmount: 1
      }),
      expect.objectContaining({
        id: "invoice:HeaderShipping:1",
        taxCodeId: null,
        taxPercent: 0,
        netAmount: 5,
        taxAmount: 0
      })
    ]);
  });

  it("exports a zero-weight header charge once with its invoice identity", () => {
    const source = fixture();
    source.headerShippingCost = 1;
    source.subtotal = 0;
    source.totalTax = 0;
    source.totalAmount = 1;
    source.balance = 1;
    source.lines = ["c", "a", "b"].map((id) => ({
      ...source.lines[0]!,
      id,
      quantity: 0,
      shippingCost: 0,
      addOnCost: 0,
      nonTaxableAddOnCost: 0
    }));
    const result = build(source);
    expect(result.components).toEqual([
      expect.objectContaining({
        id: "invoice:HeaderShipping",
        kind: "HeaderShipping",
        netAmount: 0.8,
        taxAmount: 0
      })
    ]);
    expect(result.totalAmount).toBe(0.8);
  });

  it.each([0, 3])(
    "honors %i-decimal document amounts and reconciles deterministic fractional residuals",
    (decimalPlaces) => {
      const source = fixture();
      source.currencyDecimalPlaces = decimalPlaces;
      source.currencyCode = decimalPlaces === 0 ? "JPY" : "BHD";
      source.headerShippingCost = 0;
      source.subtotal = 1;
      source.totalTax = 0;
      source.totalAmount = 1;
      source.balance = 0.5;
      source.lines = ["b", "c", "a"].map((id) => ({
        ...source.lines[0]!,
        id,
        unitPrice: 1 / 3,
        convertedUnitPrice: 0.8 / 3,
        shippingCost: 0,
        addOnCost: 0,
        nonTaxableAddOnCost: 0,
        taxPercent: 0
      }));
      const result = build(source);
      expect(result.totalAmount).toBe(decimalPlaces === 0 ? 1 : 0.8);
      expect(result.balance).toBe(decimalPlaces === 0 ? 0 : 0.4);
      expect(
        result.components.reduce((sum, line) => sum + line.netAmount, 0)
      ).toBeCloseTo(result.subtotal, decimalPlaces);
      const reversed = build({ ...source, lines: [...source.lines].reverse() });
      expect(
        Object.fromEntries(
          result.components.map((line) => [line.id, line.netAmount])
        )
      ).toEqual(
        Object.fromEntries(
          reversed.components.map((line) => [line.id, line.netAmount])
        )
      );
    }
  );

  it("refuses a discounted line when the view's subtotal is not net of the discount", () => {
    const source = fixture();
    expect(() =>
      buildSalesDocumentComponents({
        ...source,
        lines: [{ ...source.lines[0]!, discountPercent: 0.2 }]
      } as Accounting.SalesInvoice)
    ).toThrow(/subtotal does not reconcile/);
  });

  it("rejects a document mirror that contradicts the stored FX snapshot", () => {
    const source = fixture();
    source.lines[0]!.convertedUnitPrice = 100;
    expect(() => build(source)).toThrow(/mirror|exchange/i);
  });

  it("rejects an otherwise scale-valid mirror when a large quantity makes it contradict document net", () => {
    const source = fixture();
    source.headerShippingCost = 0;
    source.subtotal = 1;
    source.totalTax = 0;
    source.totalAmount = 1;
    source.balance = 1;
    source.lines[0] = {
      ...source.lines[0]!,
      quantity: 100000,
      unitPrice: 0.00001,
      convertedUnitPrice: 0.00001,
      shippingCost: 0,
      addOnCost: 0,
      nonTaxableAddOnCost: 0,
      taxPercent: 0
    };
    // Stored base × rate implies EUR0.80, but the rounded mirror extends to EUR1.
    expect(() => build(source)).toThrow(/unit price.*reconcile/i);
  });

  it("requires authoritative currency precision and an identity rate for the base currency", () => {
    const source = fixture();
    expect(() =>
      build({ ...source, currencyDecimalPlaces: Number.NaN })
    ).toThrow(/precision|decimal/i);
    expect(() => build({ ...source, currencyDecimalPlaces: -1 })).toThrow(
      /precision|decimal/i
    );
    expect(() => build({ ...source, baseCurrencyCode: "" })).toThrow(
      /currency/i
    );
    expect(() => build({ ...source, currencyCode: "USD" })).toThrow(
      /identity|rate/i
    );
  });

  it("omits zero components and rejects header shipping without a postable source line", () => {
    const source = fixture();
    source.headerShippingCost = 0;
    source.subtotal = 0;
    source.totalTax = 0;
    source.totalAmount = 0;
    source.balance = 0;
    source.lines = [];
    expect(build(source).components).toEqual([]);
    source.headerShippingCost = 5;
    source.totalAmount = 5;
    source.balance = 5;
    expect(() => build(source)).toThrow(/shipping.*line/i);
  });
});

describe("normalized sales invoice currency/component contract", () => {
  it("retains authoritative currency metadata and charge columns through parsing", () => {
    const parsed = SalesInvoiceSchema.parse(fixture());
    expect(parsed).toMatchObject({
      baseCurrencyCode: "USD",
      baseCurrencyDecimalPlaces: 2,
      currencyDecimalPlaces: 2,
      headerShippingCost: 5
    });
    expect(parsed.lines[0]).toMatchObject({
      shippingCost: 10,
      addOnCost: 20,
      nonTaxableAddOnCost: 3,
      convertedUnitPrice: 80
    });
  });
});

// The original revenue account a provider document replays, per role, from the
// invoice's posted journal lines. A defect belongs to ONE invoice: the loader
// is a batch, and a throw there parks every sibling invoice drained beside it.
describe("resolveReplayedRevenueAccounts", () => {
  const posting = (
    documentId: string,
    accountId: string,
    overrides: Partial<{
      description: string;
      accountClass: string;
      isGroup: boolean;
    }> = {}
  ) => ({
    documentId,
    accountId,
    description: "Sales Account",
    accountClass: "Revenue",
    isGroup: false,
    ...overrides
  });
  const shipping = (documentId: string, accountId: string) =>
    posting(documentId, accountId, { description: "Shipping Revenue" });
  const replay = (rows: ReturnType<typeof posting>[], invoiceId: string) => {
    const resolve = resolveReplayedRevenueAccounts(rows);
    return {
      sales: resolve("SalesRevenue", invoiceId),
      shipping: resolve("ShippingRevenue", invoiceId)
    };
  };
  const clean = (documentId: string) => [
    posting(documentId, "sales-4000"),
    shipping(documentId, "shipping-4100")
  ];

  // Carbon posts all merchandise revenue to one account and all shipping to
  // another, so two of either means the journal is not the shape replayed.
  it.each([
    [
      "merchandise",
      [posting("bad", "sales-4000"), posting("bad", "sales-4001")],
      { sales: null, shipping: null }
    ],
    [
      "shipping",
      [shipping("bad", "shipping-a"), shipping("bad", "shipping-b")],
      { sales: null, shipping: null }
    ],
    [
      "a group merchandise",
      [posting("bad", "sales-parent", { isGroup: true })],
      { sales: null, shipping: null }
    ],
    // Only the broken role is unresolved; an invoice with no shipping still syncs.
    [
      "a non-Revenue shipping",
      [
        posting("bad", "sales-4000"),
        posting("bad", "shipping-asset", {
          description: "Shipping Revenue",
          accountClass: "Asset"
        })
      ],
      { sales: "sales-4000", shipping: null }
    ],
    // Half-broken is still broken: picking the surviving account is a guess.
    [
      "a group posting beside a valid merchandise",
      [
        posting("bad", "sales-parent", { isGroup: true }),
        posting("bad", "sales-4000")
      ],
      { sales: null, shipping: null }
    ]
  ])(
    "leaves the role unresolved for %s posting without touching a sibling invoice",
    (_case, badRows, expected) => {
      const rows = [...clean("good"), ...badRows];
      expect(replay(rows, "bad")).toEqual(expected);
      expect(replay(rows, "good")).toEqual({
        sales: "sales-4000",
        shipping: "shipping-4100"
      });
    }
  );
});

describe("requirePosted*AccountId", () => {
  it.each([
    ["sales", "salesRevenueAccountId", requirePostedSalesAccountId],
    ["shipping", "shippingRevenueAccountId", requirePostedShippingAccountId]
  ] as const)("returns the replayed %s account", (_role, field, require) => {
    expect(require(fixture() as Accounting.SalesInvoice)).toBe(
      fixture()[field]
    );
  });

  it.each([
    ["sales", "salesRevenueAccountId", requirePostedSalesAccountId],
    ["shipping", "shippingRevenueAccountId", requirePostedShippingAccountId]
  ] as const)(
    "parks the one invoice whose %s account is unresolved as an UNMAPPED_ACCOUNTS warning",
    (_role, field, require) => {
      const invoice = { ...fixture(), id: "bad", [field]: null };
      expect(
        failureOf(() => require(invoice as Accounting.SalesInvoice))
      ).toEqual({
        errorCode: "UNMAPPED_ACCOUNTS",
        warning: true,
        invoiceId: "bad"
      });
    }
  );
});

/**
 * A service job line credits "Service Revenue" for what its job's accrual did
 * not cover and "Contract Assets" for what it did (`planServiceJobLine`). The
 * provider receives the whole line as Service Revenue: the run journals that
 * accrued the revenue never sync.
 */
describe("replayed service revenue account", () => {
  const posting = (
    accountId: string,
    description: string,
    accountClass = "Revenue"
  ) => ({
    documentId: "a",
    accountId,
    description,
    amount: 95,
    accountClass,
    isGroup: false
  });

  it("extracts the Service Revenue account and ignores the Contract Assets leg", () => {
    const resolve = resolveReplayedRevenueAccounts([
      posting("service-4300", "Service Revenue"),
      posting("contract-1250", "Contract Assets", "Asset")
    ]);
    expect(resolve("ServiceRevenue", "a")).toBe("service-4300");
    expect(resolve("SalesRevenue", "a")).toBeNull();
    expect(
      requirePostedServiceRevenueAccountId({
        ...fixture(),
        id: "a",
        serviceRevenueAccountId: "service-4300"
      } as Accounting.SalesInvoice)
    ).toBe("service-4300");
  });

  it("replays the accrual's credit account when the accrual covered every service line", () => {
    // Accrued 285, invoiced 285: the line credits Contract Assets in full and
    // the journal has no Service Revenue line to read.
    const resolve = resolveReplayedRevenueAccounts(
      [posting("contract-1250", "Contract Assets", "Asset")],
      [
        {
          invoiceId: "a",
          accountId: "service-4300",
          accountClass: "Revenue",
          isGroup: false
        }
      ]
    );
    expect(resolve("ServiceRevenue", "a")).toBe("service-4300");
  });

  it("refuses a service invoice whose Service Revenue hit two accounts", () => {
    const resolve = resolveReplayedRevenueAccounts([
      posting("service-4300", "Service Revenue"),
      posting("service-4301", "Service Revenue")
    ]);
    expect(resolve("ServiceRevenue", "a")).toBeNull();
    expect(
      failureOf(() =>
        requirePostedServiceRevenueAccountId({
          ...fixture(),
          id: "a",
          serviceRevenueAccountId: null
        } as Accounting.SalesInvoice)
      )
    ).toEqual({
      errorCode: "UNMAPPED_ACCOUNTS",
      warning: true,
      invoiceId: "a"
    });
  });

  it("puts a service job's revenue components on Service Revenue and its shipping on Shipping", () => {
    const source = fixture();
    source.lines[0] = { ...source.lines[0]!, serviceJobId: "sj-1" } as never;
    const { components } = build(source);
    expect(
      components.map((component) => [
        component.kind,
        isServiceRevenueComponent(component)
      ])
    ).toEqual([
      ["Merchandise", true],
      ["TaxableAddOn", true],
      ["NonTaxableAddOn", true],
      ["LineShipping", false],
      ["HeaderShipping", false]
    ]);
    // A service-only invoice posts no "Sales Account" line, so it must not
    // need one.
    expect(hasSalesRevenueComponent(components)).toBe(false);
    expect(hasServiceRevenueComponent(components)).toBe(true);
    expect(hasSalesRevenueComponent(build(fixture()).components)).toBe(true);
    expect(hasServiceRevenueComponent(build(fixture()).components)).toBe(false);
  });
});

describe("fixed-asset disposal components", () => {
  /**
   * `post-sales-invoice` posts NO "Sales Account" line for a Fixed Asset line
   * (`sales-posting-amounts.ts`, `if (!isAsset)`) — the proceeds go to the
   * disposal accounts. Before `invoiceLineType` reached the component, a disposal
   * was indistinguishable from a part and every provider reported it as sales
   * revenue.
   */
  const assetComponent = {
    id: "line-1:Merchandise",
    sourceLineId: "line-1",
    kind: "Merchandise" as const,
    itemId: null,
    itemCode: null,
    invoiceLineType: "Fixed Asset",
    serviceJobId: null as string | null,
    description: "Haas VF-2 disposal",
    quantity: 1,
    unitAmount: 5000,
    netAmount: 5000,
    taxPercent: 0,
    taxAmount: 0,
    taxCodeId: null
  };
  const partComponent = {
    ...assetComponent,
    id: "line-2:Merchandise",
    sourceLineId: "line-2",
    invoiceLineType: "Part",
    description: "Bracket",
    unitAmount: 100,
    netAmount: 100
  };
  const document = (components: (typeof assetComponent)[]) => ({
    invoiceId: "a",
    currencyCode: "USD",
    decimalPlaces: 2,
    components,
    subtotal: 0,
    totalTax: 0,
    totalAmount: 0,
    balance: 0
  });

  it("does not count a disposal as revenue", () => {
    expect(isRevenueComponent(assetComponent)).toBe(false);
    expect(isRevenueComponent(partComponent)).toBe(true);
  });

  it("refuses a document carrying a disposal, naming the line", () => {
    // The failure this replaces was silent: a mixed part + asset invoice pushed
    // BOTH lines against the sales-revenue account, so the provider GL showed
    // 5,100 of sales revenue and nothing as a disposal gain.
    try {
      assertNoAssetDisposalComponents(
        document([partComponent, assetComponent])
      );
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as Error).message).toMatch(/fixed-asset disposal/i);
      const { failure } = error as {
        failure: {
          errorCode: string;
          warning?: boolean;
          metadata?: { lineIds?: string[] };
        };
      };
      expect(failure.errorCode).toBe("UNMAPPED_ACCOUNTS");
      expect(failure.warning).toBe(true);
      expect(failure.metadata?.lineIds).toEqual(["line-1"]);
    }
  });
});

describe("document rounding residual distribution", () => {
  function uniformLines(count: number, unitPrice: number, taxPercent: number) {
    const lines = Array.from({ length: count }, (_, index) => ({
      id: `l${String(index).padStart(3, "0")}`,
      invoiceLineType: "Service",
      itemId: "item",
      itemCode: "SVC",
      description: "Work",
      quantity: 1,
      unitPrice,
      convertedUnitPrice: unitPrice,
      shippingCost: 0,
      addOnCost: 0,
      nonTaxableAddOnCost: 0,
      taxPercent,
      lineAmount: unitPrice
    }));
    const subtotal = round(count * unitPrice);
    const totalTax = round(subtotal * taxPercent);
    return {
      ...fixture(),
      currencyCode: "USD",
      exchangeRate: 1,
      headerShippingCost: 0,
      subtotal,
      totalTax,
      totalAmount: round(subtotal + totalTax),
      balance: round(subtotal + totalTax),
      lines
    };
  }

  // Each case below concentrated its whole residual on one component before
  // largest-remainder distribution, producing a line whose tax no percentage
  // could reproduce. QuickBooks refuses exactly that (invoice-tax.ts), and the
  // 30 x 0.10 case previously emitted a negative tax on positive revenue.
  it.each([
    [20, 1.99, 0.0825],
    [30, 0.1, 0.0625],
    [40, 0.07, 0.07],
    [15, 0.5, 0.13],
    [3, 1.2, 0.0625]
  ])(
    "keeps every component of %i x %d @ %d within one minor unit of its own rate",
    (count, unitPrice, taxPercent) => {
      const document = build(
        uniformLines(count, unitPrice, taxPercent) as ReturnType<typeof fixture>
      );
      const net = round(
        document.components.reduce((sum, c) => sum + c.netAmount, 0),
        document.decimalPlaces
      );
      const tax = round(
        document.components.reduce((sum, c) => sum + c.taxAmount, 0),
        document.decimalPlaces
      );
      expect(net).toBe(
        round(document.totalAmount - document.totalTax, document.decimalPlaces)
      );
      expect(tax).toBe(document.totalTax);
      for (const component of document.components) {
        const implied = round(
          component.netAmount * component.taxPercent,
          document.decimalPlaces
        );
        // The exact envelope QuickBooks' `tax = net x percent` preflight uses
        // (invoice-tax.ts), so passing here means the push is accepted.
        expect(Math.abs(implied - component.taxAmount)).toBeLessThanOrEqual(
          1 / 10 ** document.decimalPlaces + EPSILON
        );
        // A negative tax on positive revenue is silently postable in Xero.
        if (component.taxAmount !== 0) {
          expect(Math.sign(component.taxAmount)).toBe(
            Math.sign(component.netAmount)
          );
        }
        expect(
          round(
            component.quantity * component.unitAmount,
            document.decimalPlaces
          )
        ).toBe(component.netAmount);
      }
    }
  );
});
