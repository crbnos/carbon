// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { buildTaxCodeMappingLookup } from "../../../../core/tax-mapping";
import type { Xero } from "../../models";
import { toXeroTaxRateOptions } from "../../provider";
import {
  resolveXeroTaxType,
  verifiedXeroAccountCode,
  type XeroTaxContext
} from "../../tax";
import { xeroItemCode } from "../item";
import {
  type XeroPurchaseOrder,
  type XeroPurchaseOrderLine,
  xeroPurchaseOrderLineItems,
  xeroPurchaseOrderLineParts
} from "../purchase-order";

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

/** "UK Standard 20%" mapped to INPUT2 for purchases. */
const TAX_CONTEXT: XeroTaxContext = {
  mappings: buildTaxCodeMappingLookup([
    {
      taxCodeId: "tc_uk20",
      direction: "purchase",
      externalId: "INPUT2",
      externalName: "INPUT2",
      externalRate: 0.2
    }
  ]),
  options: toXeroTaxRateOptions(XERO_TAX_RATES),
  catalogLoaded: true,
  reverseChargeCodeIds: new Set(),
  noTaxCodeFallback: new Set(),
  accountClassByCode: new Map()
};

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

// Xero refuses a line naming the item by a code it was not pushed under.
it("names an item by the code it was pushed under, revision included", () => {
  expect(
    xeroItemCode({ readableId: "PRT-1", readableIdWithRevision: "PRT-1.A" })
  ).toBe("PRT-1.A");
  expect(
    xeroItemCode({ readableId: "PRT-1", readableIdWithRevision: null })
  ).toBe("PRT-1");
});

// A PO line sends Carbon's own account number, which may only share its
// number with a Xero account of another class.
it("class-checks a line only against the Xero code its account mapping names", () => {
  const line = { accountId: "acct_cogs", accountNumber: "2100" };
  expect(verifiedXeroAccountCode(line, new Map([["acct_cogs", "2100"]]))).toBe(
    "2100"
  );
  expect(
    verifiedXeroAccountCode(line, new Map([["acct_cogs", "5000"]]))
  ).toBeNull();
  expect(verifiedXeroAccountCode(line, new Map())).toBeNull();
});

it("sends shipping as its own line, each line's tax on its own LineAmount", () => {
  // 10 + 2 shipping at 20%: 2.40 on the line.
  const line = purchaseOrder({
    taxCodeId: "tc_uk20",
    taxPercent: 0.2,
    taxAmount: 2.4,
    shippingCost: 2
  }).lines[0]!;
  const parts = xeroPurchaseOrderLineParts(line, 2);
  const taxTypes = parts.map((part) =>
    resolveXeroTaxType({
      context: TAX_CONTEXT,
      documentId: "po-1",
      direction: "purchase",
      ...part,
      decimalPlaces: 2,
      accountCode: null
    })
  );
  expect(
    xeroPurchaseOrderLineItems(line, parts, taxTypes, "PRT-1.A").map((item) => [
      item.Description,
      item.Quantity,
      item.UnitAmount,
      item.LineAmount,
      item.TaxType,
      item.TaxAmount,
      item.ItemCode
    ])
  ).toEqual([
    ["Bracket", 1, 10, 10, "INPUT2", 2, "PRT-1.A"],
    ["Shipping: Bracket", 1, 2, 2, "INPUT2", 0.4, undefined]
  ]);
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
