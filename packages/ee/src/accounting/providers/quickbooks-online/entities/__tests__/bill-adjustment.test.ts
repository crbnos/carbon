// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { isBookedBillCurrent } from "../../../../core/bill-adjustment";
import type { Qbo } from "../../models";
import { readQboHeldBill } from "../bill-adjustment";

const bill = (overrides: Partial<Qbo.Bill> = {}): Qbo.Bill => ({
  Id: "41",
  SyncToken: "0",
  VendorRef: { value: "7" },
  Line: [
    {
      Amount: 100,
      DetailType: "AccountBasedExpenseLineDetail",
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: "62", name: "Materials" }
      }
    }
  ],
  ...overrides
});

// A EUR bill of 100 plus 20 tax, which the other system coded at its gross 120.
const taxExcluded = bill({
  GlobalTaxCalculation: "TaxExcluded",
  TxnTaxDetail: { TotalTax: 20, TaxLine: [] },
  TotalAmt: 120,
  CurrencyRef: { value: "EUR" },
  ExchangeRate: 1.1
});

describe("readQboHeldBill", () => {
  it("counts the tax QuickBooks books outside the lines", () => {
    expect(readQboHeldBill(taxExcluded, "EUR")).toEqual({
      exchangeRate: 1.1,
      total: 120,
      tax: 20,
      lines: [{ accountId: "62", accountName: "Materials", amount: 100 }]
    });
  });

  it("adds the tax to the lines when QuickBooks gives no total", () => {
    expect(
      readQboHeldBill({ ...taxExcluded, TotalAmt: undefined }, "EUR")
    ).toMatchObject({ total: 120, tax: 20 });
  });

  it("matches a correct bill whose lines are without tax", () => {
    const held = readQboHeldBill(taxExcluded, "EUR");
    expect(
      isBookedBillCurrent({
        held: held.total,
        exchangeRate: held.exchangeRate,
        coding: [{ accountId: "62", accountName: null, amount: 120 }],
        payables: 132,
        decimalPlaces: 2
      })
    ).toBe(true);
  });

  it.each([
    ["with multicurrency off", bill()],
    [
      "entered in the home currency",
      bill({ CurrencyRef: { value: "USD" }, ExchangeRate: 1 })
    ]
  ])("has no rate for a bill held %s", (_, remote) => {
    expect(readQboHeldBill(remote, "EUR")).toMatchObject({
      exchangeRate: null,
      total: 100,
      tax: 0
    });
  });
});
