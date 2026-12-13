// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Xero } from "../../models";
import {
  PurchaseOrderSyncer,
  type XeroPurchaseOrder,
  type XeroPurchaseOrderLine,
  xeroPurchaseOrderLineParts
} from "../purchase-order";
import { taxMapping, warning, xeroPush } from "./xero-push-test-fixture";

/**
 * A PO line names its item by `ItemCode`, which Xero resolves against the
 * items it holds. The item syncer pushes a revised item as
 * `readableIdWithRevision` (`PRT-001374.A`), so a line sending the bare
 * `readableId` is refused with "Item code 'PRT-001374' is not valid".
 */

/** The organisation's tax rates, as GET /TaxRates returns them. */
const XERO_TAX_RATES: Xero.TaxRate[] = [
  {
    TaxType: "OUTPUT2",
    Name: "20% (VAT on Income)",
    EffectiveRate: 20,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  {
    TaxType: "INPUT2",
    Name: "20% (VAT on Expenses)",
    EffectiveRate: 20,
    CanApplyToRevenue: false,
    CanApplyToExpenses: true,
    CanApplyToLiabilities: false
  },
  {
    TaxType: "ZERORATEDINPUT",
    Name: "Zero Rated Expenses",
    EffectiveRate: 0,
    CanApplyToRevenue: false,
    CanApplyToExpenses: true
  },
  { TaxType: "NONE", Name: "No VAT", EffectiveRate: 0 }
];

const UK20 = taxMapping("tc_uk20:purchase", "INPUT2", 0.2);

const orderPush = (options: Parameters<typeof xeroPush>[2] = {}) =>
  xeroPush<XeroPurchaseOrder, Xero.PurchaseOrder>(
    PurchaseOrderSyncer,
    "purchaseOrder",
    {
      linked: { "item:item-1": "xero-item-1" },
      taxRates: XERO_TAX_RATES,
      ...options,
      rows: {
        item: [
          {
            id: "item-1",
            readableId: "PRT-1",
            readableIdWithRevision: "PRT-1.A"
          }
        ],
        ...options.rows
      }
    }
  );

afterEach(() => vi.unstubAllGlobals());

const purchaseOrder = (
  line: Partial<XeroPurchaseOrderLine>
): XeroPurchaseOrder =>
  ({
    id: "po-1",
    companyId: "company-1",
    purchaseOrderId: "PO000709",
    supplierId: "supplier-1",
    supplierExternalId: "xero-contact-1",
    status: "To Receive",
    orderDate: "2026-09-30",
    currencyCode: "GBP",
    exchangeRate: 1,
    subtotal: 10,
    totalTax: 0,
    totalAmount: 10,
    supplierReference: null,
    currencyDecimalPlaces: 2,
    lines: [
      {
        id: "line-1",
        description: "Bracket",
        quantity: 1,
        unitPrice: 10,
        itemId: "item-1",
        itemCode: null,
        accountNumber: null,
        taxPercent: null,
        taxAmount: null,
        taxCodeId: null,
        shippingCost: 0,
        totalAmount: 10,
        quantityReceived: null,
        quantityInvoiced: null,
        ...line
      }
    ]
  }) as unknown as XeroPurchaseOrder;

describe("Xero PurchaseOrderSyncer.mapToRemote (line ItemCode)", () => {
  it("sends the code the item was pushed under, revision included", async () => {
    const payload = await orderPush().map(purchaseOrder({}));

    expect(payload.LineItems?.[0]?.ItemCode).toBe("PRT-1.A");
  });
});

describe("Xero PurchaseOrderSyncer.mapToRemote (account-class check)", () => {
  // Carbon's account number 2100 is also a liability code in this Xero chart.
  const chart = [
    { Code: "2100", Class: "LIABILITY" },
    { Code: "5000", Class: "EXPENSE" }
  ];
  const taxedLine = {
    taxCodeId: "tc_uk20",
    taxPercent: 0.2,
    taxAmount: 2,
    accountId: "acct_cogs",
    accountNumber: "2100"
  };

  it("refuses a line whose account mapping names that same Xero liability code", async () => {
    await expect(
      orderPush({
        taxMappings: [UK20],
        chart,
        accounts: { acct_cogs: "2100" }
      }).map(purchaseOrder(taxedLine))
    ).rejects.toMatchObject(warning("UNMAPPED_TAX_CODES"));
  });
});

describe("Xero PurchaseOrderSyncer.mapToRemote (order currency and shipping)", () => {
  it("sends shipping as its own line, each line's tax on its own LineAmount", async () => {
    // EUR 10 + EUR 2 shipping at 20%: EUR 2.40 on the line.
    const payload = await orderPush({ taxMappings: [UK20] }).map({
      ...purchaseOrder({
        taxCodeId: "tc_uk20",
        taxPercent: 0.2,
        taxAmount: 2.4,
        shippingCost: 2
      }),
      currencyCode: "EUR",
      exchangeRate: 1.17
    });
    expect(payload.CurrencyCode).toBe("EUR");
    expect(
      payload.LineItems?.map((line) => [
        line.Description,
        line.Quantity,
        line.UnitAmount,
        line.LineAmount,
        line.TaxType,
        line.TaxAmount,
        line.ItemCode
      ])
    ).toEqual([
      ["Bracket", 1, 10, 10, "INPUT2", 2, "PRT-1.A"],
      ["Shipping: Bracket", 1, 2, 2, "INPUT2", 0.4, undefined]
    ]);
  });
});

describe("xeroPurchaseOrderLineParts", () => {
  const line = (
    overrides: Partial<XeroPurchaseOrderLine>
  ): XeroPurchaseOrderLine =>
    purchaseOrder(overrides).lines[0] as XeroPurchaseOrderLine;

  it("keeps a line with no shipping as one part", () => {
    expect(
      xeroPurchaseOrderLineParts(
        line({ taxCodeId: "tc_uk20", taxPercent: 0.2, taxAmount: 2 }),
        2
      )
    ).toEqual([
      {
        shipping: false,
        taxCodeId: "tc_uk20",
        taxPercent: 0.2,
        netAmount: 10,
        taxAmount: 2
      }
    ]);
  });

  it("sends an untaxed line's shipping untaxed", () => {
    expect(
      xeroPurchaseOrderLineParts(line({ shippingCost: 5 }), 2).map((part) => [
        part.netAmount,
        part.taxAmount
      ])
    ).toEqual([
      [10, 0],
      [5, 0]
    ]);
  });
});
