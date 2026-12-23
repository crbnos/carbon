// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  buildIndirectCashFlowSeries,
  type CashFlowAccountInput,
  defaultCashFlowCategory,
  resolveCashFlowCategory
} from "./cash-flow";

function bsAccount(
  id: string,
  overrides: Partial<CashFlowAccountInput> & {
    number: string;
    name: string;
    class: "Asset" | "Liability" | "Equity";
    accountType: string | null;
    periods: CashFlowAccountInput["periods"];
  }
): CashFlowAccountInput {
  return {
    id,
    incomeBalance: "Balance Sheet",
    isGroup: false,
    isSystem: false,
    cashFlowCategory: null,
    ...overrides
  };
}

function isAccount(
  id: string,
  overrides: Partial<CashFlowAccountInput> & {
    number: string;
    name: string;
    class: "Revenue" | "Expense";
    accountType: string;
    periods: CashFlowAccountInput["periods"];
  }
): CashFlowAccountInput {
  return {
    id,
    incomeBalance: "Income Statement",
    isGroup: false,
    isSystem: false,
    cashFlowCategory: null,
    ...overrides
  };
}

describe("resolveCashFlowCategory", () => {
  it("maps every standard Balance Sheet accountType deterministically when cashFlowCategory is NULL", () => {
    expect(defaultCashFlowCategory("Bank")).toBe("Cash");
    expect(defaultCashFlowCategory("Cash")).toBe("Cash");
    expect(defaultCashFlowCategory("Accumulated Depreciation")).toBe(
      "Operating"
    );
    expect(defaultCashFlowCategory("Accounts Receivable")).toBe("Operating");
    expect(defaultCashFlowCategory("Inventory")).toBe("Operating");
    expect(defaultCashFlowCategory("Accounts Payable")).toBe("Operating");
    expect(defaultCashFlowCategory("Credit Card")).toBe("Operating");
    expect(defaultCashFlowCategory("Tax")).toBe("Operating");
    expect(defaultCashFlowCategory("Fixed Asset")).toBe("Investing");
    expect(defaultCashFlowCategory("Investments")).toBe("Investing");
    expect(defaultCashFlowCategory("Other Asset")).toBe("Investing");
    expect(defaultCashFlowCategory("Long Term Liability")).toBe("Financing");
    expect(defaultCashFlowCategory("Equity - No Close")).toBe("Financing");
    expect(defaultCashFlowCategory("Retained Earnings")).toBe("Financing");
    // Unrecognized or NULL Balance Sheet accountType never drops out of Operating
    expect(defaultCashFlowCategory("Custom Type")).toBe("Operating");
    expect(defaultCashFlowCategory(null)).toBe("Operating");
  });

  it("honors explicit cashFlowCategory overrides on Balance Sheet accounts and returns null on Income Statement accounts", () => {
    expect(
      resolveCashFlowCategory({
        incomeBalance: "Balance Sheet",
        accountType: "Other Current Liability",
        cashFlowCategory: "Financing"
      })
    ).toBe("Financing");

    expect(
      resolveCashFlowCategory({
        incomeBalance: "Income Statement",
        accountType: "Income",
        cashFlowCategory: "Operating"
      })
    ).toBeNull();
  });
});

describe("buildIndirectCashFlowSeries", () => {
  // Two consecutive months (2026-01, 2026-02), starting with Cash $10,000 and
  // Equity $10,000.
  //
  // Month 1 (2026-01):
  // - Sales on account $5,000 (Dr AR 5,000, Cr Sales 5,000); collect $3,000 cash
  // - Purchase inventory $1,500 on AP (Dr Inventory 1,500, Cr AP 1,500)
  // - Buy CNC machine for $4,000 cash (Dr Fixed Asset 4,000, Cr Cash 4,000)
  // - Record $500 depreciation (Dr Depr Exp 500, Cr Accum Depr -500 natural Asset)
  // - Draw $2,500 term loan (Dr Cash 2,500, Cr Long Term Debt 2,500)
  //   Net Income = 5,000 - 500 = 4,500
  //   Non-Cash Adjustments = +500
  //   Working Capital = -2,000 (AR) - 1,500 (Inv) + 1,500 (AP) = -2,000
  //   Operating = 4,500 + 500 - 2,000 = +3,000
  //   Investing = -4,000
  //   Financing = +2,500
  //   Net Change in Cash = +1,500; Beginning = 10,000; Ending = 11,500
  //
  // Month 2 (2026-02):
  // - Collect remaining $2,000 AR, pay $1,000 AP, pay $400 dividend from Retained Earnings
  // - Record $500 depreciation and $800 cash rent expense
  //   Net Income = -1,300
  //   Non-Cash Adjustments = +500
  //   Working Capital = +2,000 (AR) - 1,000 (AP) = +1,000
  //   Operating = -1,300 + 500 + 1,000 = +200
  //   Investing = 0
  //   Financing = -400
  //   Net Change in Cash = -200; Beginning = 11,500; Ending = 11,300
  const manufacturingBooks: CashFlowAccountInput[] = [
    bsAccount("bs-root", {
      number: "0",
      name: "Balance Sheet",
      class: "Asset",
      accountType: null,
      isGroup: true,
      isSystem: true,
      periods: {
        "2026-01": { netChange: 0, balanceAtDate: 0 },
        "2026-02": { netChange: 0, balanceAtDate: 0 }
      }
    }),
    bsAccount("1010", {
      number: "1010",
      name: "Operating Checking",
      class: "Asset",
      accountType: "Bank",
      periods: {
        "2026-01": { netChange: 1500, balanceAtDate: 11500 },
        "2026-02": { netChange: -200, balanceAtDate: 11300 }
      }
    }),
    bsAccount("1100", {
      number: "1100",
      name: "Accounts Receivable",
      class: "Asset",
      accountType: "Accounts Receivable",
      periods: {
        "2026-01": { netChange: 2000, balanceAtDate: 2000 },
        "2026-02": { netChange: -2000, balanceAtDate: 0 }
      }
    }),
    bsAccount("1200", {
      number: "1200",
      name: "Raw Materials Inventory",
      class: "Asset",
      accountType: "Inventory",
      periods: {
        "2026-01": { netChange: 1500, balanceAtDate: 1500 },
        "2026-02": { netChange: 0, balanceAtDate: 1500 }
      }
    }),
    bsAccount("1300", {
      number: "1300",
      name: "Machinery & Equipment",
      class: "Asset",
      accountType: "Fixed Asset",
      periods: {
        "2026-01": {
          netChange: 4000,
          balanceAtDate: 4000,
          cashFlowChange: 4000
        },
        "2026-02": { netChange: 0, balanceAtDate: 4000 }
      }
    }),
    bsAccount("1330", {
      number: "1330",
      name: "Accumulated Depreciation",
      class: "Asset",
      accountType: "Accumulated Depreciation",
      periods: {
        "2026-01": { netChange: -500, balanceAtDate: -500 },
        "2026-02": { netChange: -500, balanceAtDate: -1000 }
      }
    }),
    bsAccount("2000", {
      number: "2000",
      name: "Accounts Payable",
      class: "Liability",
      accountType: "Accounts Payable",
      periods: {
        "2026-01": { netChange: 1500, balanceAtDate: 1500 },
        "2026-02": { netChange: -1000, balanceAtDate: 500 }
      }
    }),
    bsAccount("2500", {
      number: "2500",
      name: "Equipment Term Loan",
      class: "Liability",
      accountType: "Long Term Liability",
      periods: {
        "2026-01": {
          netChange: 2500,
          balanceAtDate: 2500,
          cashFlowChange: 2500
        },
        "2026-02": { netChange: 0, balanceAtDate: 2500 }
      }
    }),
    bsAccount("3000", {
      number: "3000",
      name: "Common Stock",
      class: "Equity",
      accountType: "Equity - No Close",
      periods: {
        "2026-01": { netChange: 0, balanceAtDate: 10000 },
        "2026-02": { netChange: 0, balanceAtDate: 10000 }
      }
    }),
    bsAccount("3100", {
      number: "3100",
      name: "Retained Earnings",
      class: "Equity",
      accountType: "Retained Earnings",
      periods: {
        "2026-01": { netChange: 0, balanceAtDate: 0 },
        "2026-02": {
          netChange: -400,
          balanceAtDate: -400,
          cashFlowChange: -400
        }
      }
    }),
    // Synthetic Net Income row defensively excluded even if caller passed it
    bsAccount("net-income", {
      number: "",
      name: "Net Income",
      class: "Equity",
      accountType: "Equity - Close",
      periods: {
        "2026-01": { netChange: 4500, balanceAtDate: 4500 },
        "2026-02": { netChange: -1300, balanceAtDate: 3200 }
      }
    }),
    isAccount("4000", {
      number: "4000",
      name: "Product Sales",
      class: "Revenue",
      accountType: "Income",
      periods: {
        "2026-01": { netChange: 5000, balanceAtDate: 5000 },
        "2026-02": { netChange: 0, balanceAtDate: 5000 }
      }
    }),
    isAccount("6100", {
      number: "6100",
      name: "Depreciation Expense",
      class: "Expense",
      accountType: "Expense",
      periods: {
        "2026-01": { netChange: 500, balanceAtDate: 500 },
        "2026-02": { netChange: 500, balanceAtDate: 1000 }
      }
    }),
    isAccount("6200", {
      number: "6200",
      name: "Facility Rent",
      class: "Expense",
      accountType: "Expense",
      periods: {
        "2026-01": { netChange: 0, balanceAtDate: 0 },
        "2026-02": { netChange: 800, balanceAtDate: 800 }
      }
    })
  ];

  it("ties Operating, Investing, and Financing to Beginning and Ending Cash to $0.00 across multiple periods", () => {
    const result = buildIndirectCashFlowSeries(manufacturingBooks, {
      bucketKeys: ["2026-01", "2026-02"]
    });

    expect(result.netIncome).toEqual({ "2026-01": 4500, "2026-02": -1300 });
    expect(result.nonCashAdjustmentsTotal).toEqual({
      "2026-01": 500,
      "2026-02": 500
    });
    expect(result.workingCapitalTotal).toEqual({
      "2026-01": -2000,
      "2026-02": 1000
    });
    expect(result.operatingTotal).toEqual({ "2026-01": 3000, "2026-02": 200 });
    expect(result.investingTotal).toEqual({ "2026-01": -4000, "2026-02": 0 });
    expect(result.financingTotal).toEqual({
      "2026-01": 2500,
      "2026-02": -400
    });
    expect(result.fxEffectOnCash).toEqual({ "2026-01": 0, "2026-02": 0 });
    expect(result.showFxEffect).toBe(false);
    expect(result.beginningCash).toEqual({
      "2026-01": 10000,
      "2026-02": 11500
    });
    expect(result.netChangeInCash).toEqual({
      "2026-01": 1500,
      "2026-02": -200
    });
    expect(result.endingCash).toEqual({ "2026-01": 11500, "2026-02": 11300 });

    // Accumulated Depreciation sits in Non-Cash Adjustments as a positive add-back
    const nonCash = result.sections.operating.subSections?.find(
      (s) => s.key === "nonCashAdjustments"
    );
    expect(nonCash?.lines).toHaveLength(1);
    expect(nonCash?.lines[0]).toMatchObject({
      accountId: "1330",
      values: { "2026-01": 500, "2026-02": 500 }
    });
  });

  it("moves an overridden Other Current Liability from Operating to Financing while keeping Ending Cash tied", () => {
    const withCurrentDebt: CashFlowAccountInput[] = [
      bsAccount("1010", {
        number: "1010",
        name: "Bank",
        class: "Asset",
        accountType: "Bank",
        periods: { "2026-01": { netChange: 1000, balanceAtDate: 1000 } }
      }),
      bsAccount("2150", {
        number: "2150",
        name: "Current Portion of Long-Term Debt",
        class: "Liability",
        accountType: "Other Current Liability",
        cashFlowCategory: "Financing",
        periods: {
          "2026-01": {
            netChange: 1000,
            balanceAtDate: 1000,
            cashFlowChange: 1000
          }
        }
      })
    ];

    const result = buildIndirectCashFlowSeries(withCurrentDebt, {
      bucketKeys: ["2026-01"]
    });

    expect(result.operatingTotal).toEqual({ "2026-01": 0 });
    expect(result.financingTotal).toEqual({ "2026-01": 1000 });
    expect(result.sections.financing.lines.map((l) => l.accountId)).toEqual([
      "2150"
    ]);
    expect(result.netChangeInCash).toEqual({ "2026-01": 1000 });
    expect(result.endingCash).toEqual({ "2026-01": 1000 });
  });

  it("distinguishes equipment acquired for a note from two cash transactions with the same ending balances", () => {
    const purchase = (cashFlowChange?: number) => {
      const periods = {
        july: { netChange: 10000, balanceAtDate: 10000, cashFlowChange }
      };
      return buildIndirectCashFlowSeries(
        [
          bsAccount("asset", {
            number: "1300",
            name: "Machine",
            class: "Asset",
            accountType: "Fixed Asset",
            periods
          }),
          bsAccount("loan", {
            number: "2500",
            name: "Note",
            class: "Liability",
            accountType: "Long Term Liability",
            periods
          })
        ],
        { bucketKeys: ["july"] }
      );
    };
    // The lender paid the vendor directly. The purchaser paid no cash.
    expect(purchase(0)).toMatchObject({
      investingTotal: { july: 0 },
      financingTotal: { july: 0 }
    });
    expect(purchase(10000)).toMatchObject({
      investingTotal: { july: -10000 },
      financingTotal: { july: 10000 }
    });
    expect(() => purchase()).toThrow();
  });

  it("never reports a credit sale translation difference as FX on cash", () => {
    // The sale translates at $1.10 per euro. At month end the receivable
    // translates at $1.20. None of the $10 difference came from cash.
    const creditSale = (cashFlowChange?: number) => {
      const sale = {
        netChange: 100,
        balanceAtDate: 100,
        translatedNetChange: 110,
        translatedBalance: 110
      };
      return buildIndirectCashFlowSeries(
        [
          bsAccount("ar", {
            number: "1100",
            name: "Receivable",
            class: "Asset",
            accountType: "Accounts Receivable",
            periods: {
              july: {
                ...sale,
                translatedNetChange: 120,
                translatedBalance: 120,
                cashFlowChange
              }
            }
          }),
          isAccount("sales", {
            number: "4000",
            name: "Sales",
            class: "Revenue",
            accountType: "Income",
            periods: { july: sale }
          })
        ],
        { bucketKeys: ["july"], useTranslated: true, openingCashAtStart: 0 }
      );
    };
    expect(creditSale(110)).toMatchObject({
      operatingTotal: { july: 0 },
      fxEffectOnCash: { july: 0 }
    });
    expect(() => creditSale()).toThrow();
  });

  const translatedBank = bsAccount("bank", {
    number: "1010",
    name: "EUR Bank",
    class: "Asset",
    accountType: "Bank",
    periods: {
      june: {
        netChange: 0,
        balanceAtDate: 100,
        cashFlowChange: 0,
        translatedBalance: 120,
        translatedNetChange: 0
      }
    }
  });
  it.each([
    { translatedBalance: undefined },
    { translatedNetChange: undefined },
    { translatedNetChange: NaN },
    { cashFlowChange: undefined }
  ])(
    "refuses an incomplete cash translation %o before mixing currencies",
    (translation) => {
      const june = { ...translatedBank.periods.june!, ...translation };
      expect(() =>
        buildIndirectCashFlowSeries(
          [{ ...translatedBank, periods: { june } }],
          {
            bucketKeys: ["june"],
            useTranslated: true,
            openingCashAtStart: 110
          }
        )
      ).toThrow();
    }
  );

  it("requires an opening translation for each separate range even when no cash changed hands", () => {
    const bank = {
      ...translatedBank,
      periods: {
        ...translatedBank.periods,
        august: translatedBank.periods.june!
      }
    };
    const ranges = {
      bucketKeys: ["june", "august"],
      useTranslated: true,
      contiguousBuckets: false
    };
    expect(() => buildIndirectCashFlowSeries([bank], ranges)).toThrow();
    expect(() =>
      buildIndirectCashFlowSeries([bank], {
        ...ranges,
        openingCashAtStart: 110
      })
    ).toThrow();
    // Both months close at $120. An intervening change in July belongs outside these columns.
    expect(
      buildIndirectCashFlowSeries([bank], {
        ...ranges,
        openingCashAtStart: { june: 110, august: 125 }
      }).fxEffectOnCash
    ).toEqual({ june: 10, august: -5 });
  });

  it("requires a valid account class before deciding the sign of cash", () => {
    expect(() =>
      buildIndirectCashFlowSeries([{ ...translatedBank, class: null }], {
        bucketKeys: ["june"]
      })
    ).toThrow();
  });

  it("refuses a jump in cash between contiguous native periods", () => {
    const bank = {
      ...translatedBank,
      periods: {
        june: { netChange: 0, balanceAtDate: 100 },
        july: { netChange: 0, balanceAtDate: 150 }
      }
    };
    expect(() =>
      buildIndirectCashFlowSeries([bank], { bucketKeys: ["june", "july"] })
    ).toThrow();
  });

  it("reconciles Effect of Exchange Rate Changes on Cash on consolidated multi-currency series", () => {
    // Foreign EUR subsidiary translated to USD:
    // - End of June: EUR 100 cash @ 1.10 closing = $110
    // - July: EUR 50 cash sale @ 1.15 average ($57.50); ending cash EUR 150 @ 1.20 closing = $180
    //   Net Change in Cash = $180 - $110 = $70
    //   Operating Cash Flow = $57.50
    //   FX Effect on Cash = $70 - $57.50 = $12.50
    //     (= EUR 100 * (1.20 - 1.10) + EUR 50 * (1.20 - 1.15) = $10.00 + $2.50)
    const translated: CashFlowAccountInput[] = [
      bsAccount("1010", {
        number: "1010",
        name: "EUR Operating Bank",
        class: "Asset",
        accountType: "Bank",
        periods: {
          "2026-06": {
            netChange: 100,
            balanceAtDate: 100,
            translatedNetChange: 110,
            cashFlowChange: 105,
            translatedBalance: 110
          },
          "2026-07": {
            netChange: 50,
            balanceAtDate: 150,
            translatedNetChange: 60,
            cashFlowChange: 57.5,
            translatedBalance: 180
          }
        }
      }),
      bsAccount("3000", {
        number: "3000",
        name: "Capital",
        class: "Equity",
        accountType: "Equity - No Close",
        periods: {
          "2026-06": {
            netChange: 100,
            balanceAtDate: 100,
            translatedNetChange: 105,
            cashFlowChange: 105,
            translatedBalance: 105
          },
          "2026-07": {
            netChange: 0,
            balanceAtDate: 100,
            translatedNetChange: 0,
            translatedBalance: 105
          }
        }
      }),
      isAccount("4000", {
        number: "4000",
        name: "Sales",
        class: "Revenue",
        accountType: "Income",
        periods: {
          "2026-06": {
            netChange: 0,
            balanceAtDate: 0,
            translatedNetChange: 0,
            translatedBalance: 0
          },
          "2026-07": {
            netChange: 50,
            balanceAtDate: 50,
            translatedNetChange: 57.5,
            translatedBalance: 57.5
          }
        }
      })
    ];

    const result = buildIndirectCashFlowSeries(translated, {
      bucketKeys: ["2026-06", "2026-07"],
      useTranslated: true,
      openingCashAtStart: 0
    });

    expect(result.showFxEffect).toBe(true);
    expect(result.beginningCash).toEqual({ "2026-06": 0, "2026-07": 110 });
    expect(result.operatingTotal).toEqual({ "2026-06": 0, "2026-07": 57.5 });
    expect(result.financingTotal).toEqual({ "2026-06": 105, "2026-07": 0 });
    expect(result.fxEffectOnCash).toEqual({ "2026-06": 5, "2026-07": 12.5 });
    expect(result.netChangeInCash).toEqual({ "2026-06": 110, "2026-07": 70 });
    expect(result.endingCash).toEqual({ "2026-06": 110, "2026-07": 180 });
  });
});
