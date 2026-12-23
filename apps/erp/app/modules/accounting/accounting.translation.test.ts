// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";

import { translateBalances } from "./accounting.service";
import { closeBalanceSheetPriorFiscalYears } from "./accounting.utils";
import { NET_INCOME_ACCOUNT_ID } from "./types";

type Balance = Parameters<typeof translateBalances>[3][number];

const rates = {
  sourceCurrency: "EUR",
  closingRate: 1,
  averageRate: 1,
  historicalRate: 1
};

const balanced: Balance[] = [
  {
    id: "cash",
    balanceAtDate: 80,
    consolidatedRate: "Current",
    isGroup: false,
    class: "Asset"
  },
  {
    id: "sales",
    balanceAtDate: 100,
    consolidatedRate: "Average",
    isGroup: false,
    class: "Revenue"
  },
  {
    id: "expenses",
    balanceAtDate: 20,
    consolidatedRate: "Average",
    isGroup: false,
    class: "Expense"
  }
];

const translate = (balances: Balance[] = balanced, data: unknown = [rates]) =>
  translateBalances(data, "subsidiary", "USD", balances);

describe("translateBalances", () => {
  it("reports CTA 40 from closing cash 160 and translated income 120", () => {
    const result = translate(balanced, [
      { ...rates, closingRate: 2, averageRate: 1.5 }
    ]);
    expect(result.error).toBeNull();
    expect(result.cta).toBe(40);
    expect(result.data?.map((row) => row.translatedBalance)).toEqual([
      160, 150, 30
    ]);
  });

  it("subtracts liability and historical equity balances without changing their signs", () => {
    const result = translate(
      [
        {
          id: "cash",
          class: "Asset",
          balanceAtDate: 80,
          consolidatedRate: "Current",
          isGroup: false
        },
        {
          id: "payables",
          class: "Liability",
          balanceAtDate: 30,
          consolidatedRate: "Current",
          isGroup: false
        },
        {
          id: "capital",
          class: "Equity",
          balanceAtDate: 50,
          consolidatedRate: "Historical",
          isGroup: false
        }
      ],
      [{ ...rates, closingRate: 2, historicalRate: 1.5 }]
    );
    expect(result.error).toBeNull();
    expect(result.cta).toBe(25);
    expect(result.data?.map((row) => row.translatedBalance)).toEqual([
      160, 60, 75
    ]);
  });

  it("rejects a source imbalance instead of concealing it as CTA", () => {
    const result = translate(
      balanced.map((row) =>
        row.id === "cash" ? { ...row, balanceAtDate: 79 } : row
      )
    );
    expect(result).toEqual({
      data: null,
      cta: 0,
      error: expect.stringMatching(/source.*balanc/i)
    });
  });

  it.each(["Unknown", null])(
    "rejects invalid leaf account class %s",
    (accountClass) => {
      const result = translate(
        balanced.map((row) =>
          row.id === "cash" ? { ...row, class: accountClass } : row
        )
      );
      expect(result).toEqual({
        data: null,
        cta: 0,
        error: expect.stringMatching(/class.*cash|cash.*class/i)
      });
    }
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects nonfinite source balance %s",
    (balanceAtDate) => {
      const result = translate(
        balanced.map((row) =>
          row.id === "cash" ? { ...row, balanceAtDate } : row
        )
      );
      expect(result).toEqual({
        data: null,
        cta: 0,
        error: expect.stringMatching(/balanc.*cash|cash.*balanc/i)
      });
    }
  );

  it("excludes groups and synthetic income before both validation and translation", () => {
    const result = translate(
      [
        ...balanced,
        {
          id: "group-header",
          class: null,
          balanceAtDate: Number.NaN,
          consolidatedRate: "Historical",
          isGroup: true
        },
        {
          id: NET_INCOME_ACCOUNT_ID,
          class: "Equity",
          balanceAtDate: 80,
          consolidatedRate: "Historical",
          isGroup: false
        }
      ],
      [{ ...rates, historicalRate: null }]
    );
    expect(result.error).toBeNull();
    expect(result.cta).toBe(0);
    expect(result.data).toHaveLength(3);
  });

  it.each([
    { label: "null", payload: null },
    { label: "undefined", payload: undefined },
    { label: "empty array", payload: [] },
    { label: "empty object", payload: {} },
    { label: "null row", payload: [null] }
  ])("rejects empty or malformed rate payload $label", ({ payload }) => {
    const result = translateBalances(payload, "subsidiary", "USD", balanced);
    expect(result).toEqual({
      data: null,
      cta: 0,
      error: expect.stringMatching(/rate|currency/i)
    });
  });

  it.each([null, "", "   "])(
    "rejects missing source currency %j",
    (sourceCurrency) => {
      const result = translate(balanced, [{ ...rates, sourceCurrency }]);
      expect(result).toEqual({
        data: null,
        cta: 0,
        error: expect.stringMatching(/source currency/i)
      });
    }
  );

  it.each(["Average", "Historical"])(
    "validates applicable %s rates",
    (consolidatedRate) => {
      const result = translate(
        balanced.map((row) => ({ ...row, consolidatedRate })),
        [{ ...rates, averageRate: 0, historicalRate: Number.NaN }]
      );
      expect(result).toEqual({
        data: null,
        cta: 0,
        error: expect.stringMatching(/rate/i)
      });
    }
  );

  it("uses identity when the source currency equals the requested currency", () => {
    const result = translate(balanced, [
      { ...rates, sourceCurrency: "USD", closingRate: 2, averageRate: 1.5 }
    ]);
    expect(result.error).toBeNull();
    expect(result.cta).toBe(0);
    expect(result.data?.map((row) => row.exchangeRate)).toEqual([1, 1, 1]);
  });

  it("translates prior-FY earnings in Retained Earnings at the historical rate and current-FYTD income at the average rate", () => {
    // Prior FY: sales 100 - expense 40 = 60. Current FYTD: sales 50 - expense 10 = 40.
    // Total Cash = 100.
    const closed = closeBalanceSheetPriorFiscalYears(
      [
        {
          id: "cash",
          parentId: "assets",
          class: "Asset",
          incomeBalance: "Balance Sheet",
          isGroup: false,
          balanceAtDate: 100,
          netChange: 40,
          consolidatedRate: "Current"
        },
        {
          id: "retained-earnings",
          parentId: "equity",
          class: "Equity",
          incomeBalance: "Balance Sheet",
          isGroup: false,
          balanceAtDate: 0,
          netChange: 0,
          consolidatedRate: "Historical"
        },
        {
          id: "sales",
          parentId: "is",
          class: "Revenue",
          incomeBalance: "Income Statement",
          isGroup: false,
          balanceAtDate: 150,
          netChange: 50,
          consolidatedRate: "Average"
        },
        {
          id: "expense",
          parentId: "is",
          class: "Expense",
          incomeBalance: "Income Statement",
          isGroup: false,
          balanceAtDate: 50,
          netChange: 10,
          consolidatedRate: "Average"
        }
      ],
      {
        retainedEarningsAccountId: "retained-earnings",
        closedAtEnd: { sales: 100, expense: 40 }
      }
    );

    const result = translate(closed!, [
      { ...rates, closingRate: 2, averageRate: 1.5, historicalRate: 1.2 }
    ]);
    expect(result.error).toBeNull();
    // Cash = 100 * 2 = 200; RE = 60 * 1.2 = 72; current FYTD net = (50 - 10) * 1.5 = 60.
    // CTA = 200 - 72 - 60 = 68.
    expect(result.cta).toBe(68);
    expect(
      Object.fromEntries(
        (result.data ?? []).map((row) => [row.accountId, row.translatedBalance])
      )
    ).toEqual({
      cash: 200,
      "retained-earnings": 72,
      sales: 75,
      expense: 15
    });
  });
});
