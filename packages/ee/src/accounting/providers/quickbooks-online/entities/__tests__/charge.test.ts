// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Qbo } from "../../models";
import {
  mapChargeToQboPurchase,
  type QboCardCharge,
  type QboChargeCosting,
  type QboChargeCostingLine
} from "../charge";

const charge = (overrides: Partial<QboCardCharge> = {}): QboCardCharge => ({
  id: "ct_1",
  companyId: "company-1",
  chargeId: "CARD-2026-09-0001",
  type: "Charge",
  status: "Posted",
  supplierId: "sup_delta",
  supplierExternalId: "vendor-99",
  merchantName: "Delta Air Lines",
  memo: "SFO→ORD for the Apollo kickoff",
  updatedAt: null,
  ...overrides
});

// The posted journal's coded lines, card-liability line already excluded.
const lines: QboChargeCostingLine[] = [
  {
    id: "jl-travel",
    accountId: "acct_travel",
    amount: 431.68,
    description: "Airfare",
    dimensions: [
      { dimensionId: "dim_cc", valueId: "cc_apollo" },
      { dimensionId: "dim_loc", valueId: "loc_sfo" }
    ]
  }
];

const costing = (
  overrides: Partial<QboChargeCosting> = {}
): QboChargeCosting => ({
  lines,
  documentTotal: 431.68,
  decimalPlaces: 2,
  baseCurrencyCode: "USD",
  postingDate: "2026-09-08",
  transactionDate: "2026-09-07",
  currencyCode: "USD",
  exchangeRate: 1,
  cardAccountId: "acct_ramp",
  ...overrides
});

// Carbon account.id -> QBO AccountRef (mapping externalId = QBO Account.Id)
const ACCOUNT_REFS: ReadonlyMap<string, Qbo.Ref> = new Map([
  ["acct_travel", { value: "61", name: "Travel" }],
  ["acct_ramp", { value: "21", name: "Ramp Card" }]
]);

const base = {
  vendorRemoteId: "vendor-99",
  accountRefsById: ACCOUNT_REFS
};

describe("mapChargeToQboPurchase", () => {
  it("builds a CreditCard Purchase QBO posts exactly like Carbon's journal (debit lines, credit the card)", () => {
    const payload = mapChargeToQboPurchase({
      charge: charge(),
      costing: costing(),
      ...base
    });
    expect(payload).toEqual({
      PaymentType: "CreditCard",
      AccountRef: { value: "21", name: "Ramp Card" },
      EntityRef: { value: "vendor-99", type: "Vendor" },
      DocNumber: "CARD-2026-09-0001",
      PrivateNote: "SFO→ORD for the Apollo kickoff",
      TxnDate: "2026-09-08",
      Line: [
        {
          Amount: 431.68,
          // Merchant identity leads the line description now that all card spend
          // shares one catch-all vendor (the vendor no longer carries it).
          Description: "Delta Air Lines",
          DetailType: "AccountBasedExpenseLineDetail",
          AccountBasedExpenseLineDetail: {
            AccountRef: { value: "61", name: "Travel" }
          }
        }
      ]
    });
    // A charge is the plain case: no Credit flag, no FX, no department.
    expect("Credit" in payload).toBe(false);
    expect("CurrencyRef" in payload).toBe(false);
    expect("DepartmentRef" in payload).toBe(false);
  });

  it("sends a merchant refund as Credit: true with the refund's positive magnitude", () => {
    const payload = mapChargeToQboPurchase({
      charge: charge({ type: "Credit" }),
      // A Credit's journal lines come out credit-signed (negative).
      costing: costing({
        lines: [{ ...lines[0]!, amount: -431.68 }],
        documentTotal: -431.68
      }),
      ...base
    });
    expect(payload.Credit).toBe(true);
    expect(payload.PaymentType).toBe("CreditCard");
    expect(payload.Line.map((line) => line.Amount)).toEqual([431.68]);
  });

  it("carries a class slot on the line and a department slot on the transaction", () => {
    const payload = mapChargeToQboPurchase({
      charge: charge(),
      costing: costing(),
      ...base,
      dimensions: {
        slots: [
          { dimensionId: "dim_cc", target: "class" },
          { dimensionId: "dim_loc", target: "department" }
        ],
        refsByValue: new Map([
          ["dim_cc:cc_apollo", { value: "500", name: "Apollo" }],
          ["dim_loc:loc_sfo", { value: "300", name: "San Francisco" }]
        ])
      }
    });
    expect(payload.Line[0]?.AccountBasedExpenseLineDetail).toEqual({
      AccountRef: { value: "61", name: "Travel" },
      ClassRef: { value: "500", name: "Apollo" }
    });
    expect(payload.DepartmentRef).toEqual({
      value: "300",
      name: "San Francisco"
    });
  });

  it("converts a foreign charge to its transaction currency and pins the reciprocal QBO rate", () => {
    // A CAD charge: base USD lines × 1.25 CAD per USD; QBO quotes USD per CAD.
    const payload = mapChargeToQboPurchase({
      charge: charge(),
      costing: costing({
        lines: [{ ...lines[0]!, amount: 345.34 }],
        documentTotal: 431.68,
        currencyCode: "CAD",
        exchangeRate: 1.25
      }),
      ...base
    });
    expect(payload.CurrencyRef).toEqual({ value: "CAD" });
    expect(payload.ExchangeRate).toBe(1 / 1.25);
    expect(payload.Line.map((line) => line.Amount)).toEqual([431.68]);
  });
});

// ── shouldSync mirrors isDocBackedCharge ──────────────────────────
