// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mapChargeToXeroBankTransaction,
  type XeroCardCharge,
  type XeroChargeCosting,
  type XeroChargePostingJournalLine
} from "../charge";

/**
 * Xero card charges are spend/receive-money bank transactions on the card
 * account: an account-costed replay of the posted Charge journal
 * (AccountCode = the journal's mapped account, TaxType NONE), direction on
 * Type (SPEND for a Charge, RECEIVE for a Credit), transaction-currency
 * amounts with CurrencyRate pinned for foreign charges.
 */

const charge = (overrides: Partial<XeroCardCharge> = {}): XeroCardCharge => ({
  id: "ct_1",
  companyId: "company-1",
  chargeId: "CARD-2026-09-0001",
  type: "Charge",
  status: "Posted",
  supplierId: "sup_delta",
  supplierExternalId: "contact-uuid",
  merchantName: "Delta Air Lines",
  memo: "SFO→ORD for the Apollo kickoff",
  updatedAt: null,
  ...overrides
});

// The posted journal's coded lines, card-liability line already excluded.
const lines: XeroChargePostingJournalLine[] = [
  {
    id: "jl-travel",
    accountId: "acct_travel",
    amount: 431.68,
    description: "Airfare",
    dimensions: [{ dimensionId: "dim_cc", valueId: "cc_apollo" }]
  }
];

const costing = (
  overrides: Partial<XeroChargeCosting> = {}
): XeroChargeCosting => ({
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

const codes = new Map([
  ["acct_travel", "6100"],
  ["acct_ramp", "2100"]
]);

const base = {
  vendorRemoteId: "contact-uuid",
  accountCodesById: codes
};

const TRACKING_CATEGORY_ID = "11111111-1111-1111-1111-111111111111";

describe("mapChargeToXeroBankTransaction", () => {
  it("builds a SPEND on the card account that Xero posts exactly like Carbon's journal", () => {
    const payload = mapChargeToXeroBankTransaction({
      charge: charge(),
      costing: costing(),
      ...base
    });
    expect(payload).toEqual({
      Type: "SPEND",
      Contact: { ContactID: "contact-uuid" },
      BankAccount: { Code: "2100" },
      Date: "2026-09-08",
      Reference: "CARD-2026-09-0001 [carbon:company-1:ct_1]",
      Status: "AUTHORISED",
      LineAmountTypes: "NoTax",
      CurrencyCode: "USD",
      CurrencyRate: undefined,
      LineItems: [
        {
          // Merchant identity leads the line description now that all card spend
          // shares one catch-all vendor (the vendor no longer carries it).
          Description: "Delta Air Lines",
          Quantity: 1,
          UnitAmount: 431.68,
          AccountCode: "6100",
          TaxType: "NONE"
        }
      ]
    });
  });

  it("builds a RECEIVE with positive line amounts for a Credit (merchant refund)", () => {
    const payload = mapChargeToXeroBankTransaction({
      charge: charge({ type: "Credit" }),
      costing: costing({
        lines: [{ ...lines[0]!, amount: -431.68 }],
        documentTotal: -431.68
      }),
      ...base
    });
    expect(payload.Type).toBe("RECEIVE");
    expect(payload.BankAccount).toEqual({ Code: "2100" });
    expect(payload.LineItems).toEqual([
      {
        // Merchant identity leads the line description (catch-all vendor).
        Description: "Delta Air Lines",
        Quantity: 1,
        UnitAmount: 431.68,
        AccountCode: "6100",
        TaxType: "NONE"
      }
    ]);
  });

  it("attaches tracking from the dimension slots (cost center → tracking option)", () => {
    const payload = mapChargeToXeroBankTransaction({
      charge: charge(),
      costing: costing(),
      ...base,
      dimensions: {
        slots: [
          { dimensionId: "dim_cc", target: `tracking:${TRACKING_CATEGORY_ID}` }
        ],
        optionIdsByValue: new Map([["dim_cc:cc_apollo", "option-uuid"]])
      }
    });
    expect(payload.LineItems[0]?.Tracking).toEqual([
      {
        TrackingCategoryID: TRACKING_CATEGORY_ID,
        TrackingOptionID: "option-uuid"
      }
    ]);
  });

  it("converts a foreign charge to its transaction currency and pins CurrencyRate", () => {
    // A CAD charge: base USD lines × 1.25 CAD per USD.
    const payload = mapChargeToXeroBankTransaction({
      charge: charge(),
      costing: costing({
        lines: [{ ...lines[0]!, amount: 345.34 }],
        documentTotal: 431.68,
        currencyCode: "CAD",
        exchangeRate: 1.25
      }),
      ...base
    });
    expect(payload.CurrencyCode).toBe("CAD");
    expect(payload.CurrencyRate).toBe(1.25);
    expect(payload.LineItems.map((line) => line.UnitAmount)).toEqual([431.68]);
  });
});

afterEach(() => vi.unstubAllGlobals());

/** The syncer over stored mappings and a real XeroProvider; `answer` is what
 *  Xero answers each request. */
