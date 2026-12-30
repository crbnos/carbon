// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  buildIndirectCashFlowSeries,
  type CashFlowAccountInput
} from "@carbon/database/cash-flow";
import { cldrCurrencyDecimals, formatMoney } from "@carbon/utils/format";
import { describe, expect, it } from "vitest";
import {
  buildCashFlowTree,
  type CashFlowLabels,
  cashFlowRowTotal
} from "./cashFlowReport";

const labels: CashFlowLabels = {
  operatingActivities: "Operating Activities",
  netIncome: "Net Income",
  nonCashAdjustments: "Adjustments for Non-Cash Items",
  workingCapital: "Changes in Operating Assets and Liabilities",
  netCashFromOperating: "Net Cash from Operating Activities",
  investingActivities: "Investing Activities",
  netCashFromInvesting: "Net Cash from Investing Activities",
  financingActivities: "Financing Activities",
  netCashFromFinancing: "Net Cash from Financing Activities",
  fxEffectOnCash: "Effect of Exchange Rate Changes on Cash",
  cashSummary: "Cash Summary",
  netChangeInCash: "Net Increase (Decrease) in Cash",
  beginningCash: "Cash at Beginning of Period",
  endingCash: "Cash at End of Period"
};

const accounts: CashFlowAccountInput[] = [
  {
    id: "cash",
    number: "1010",
    name: "Operating Checking",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Bank",
    cashFlowCategory: null,
    isGroup: false,
    isSystem: false,
    periods: {
      "2026-01": { netChange: 1000, balanceAtDate: 3000 },
      "2026-02": { netChange: -200, balanceAtDate: 2800 }
    }
  },
  {
    id: "accum-depr",
    number: "1330",
    name: "Accumulated Depreciation",
    class: "Asset",
    incomeBalance: "Balance Sheet",
    accountType: "Accumulated Depreciation",
    cashFlowCategory: null,
    isGroup: false,
    isSystem: false,
    periods: {
      "2026-01": { netChange: -300, balanceAtDate: -300 },
      "2026-02": { netChange: -300, balanceAtDate: -600 }
    }
  },
  {
    id: "sales",
    number: "4000",
    name: "Product Sales",
    class: "Revenue",
    incomeBalance: "Income Statement",
    accountType: "Income",
    cashFlowCategory: null,
    isGroup: false,
    isSystem: false,
    periods: {
      "2026-01": { netChange: 1000, balanceAtDate: 1000 },
      "2026-02": { netChange: 0, balanceAtDate: 1000 }
    }
  },
  {
    id: "depr-exp",
    number: "6100",
    name: "Depreciation Expense",
    class: "Expense",
    incomeBalance: "Income Statement",
    accountType: "Expense",
    cashFlowCategory: null,
    isGroup: false,
    isSystem: false,
    periods: {
      "2026-01": { netChange: 300, balanceAtDate: 300 },
      "2026-02": { netChange: 300, balanceAtDate: 600 }
    }
  },
  {
    id: "rent",
    number: "6200",
    name: "Facility Rent",
    class: "Expense",
    incomeBalance: "Income Statement",
    accountType: "Expense",
    cashFlowCategory: null,
    isGroup: false,
    isSystem: false,
    periods: {
      "2026-01": { netChange: 0, balanceAtDate: 0 },
      "2026-02": { netChange: 200, balanceAtDate: 200 }
    }
  }
];

describe("buildCashFlowTree", () => {
  const bucketKeys = ["2026-01", "2026-02"];
  const statement = buildIndirectCashFlowSeries(accounts, { bucketKeys });

  it("keeps sixth-place ledger amounts through cash totals and export", () => {
    const periods = {
      "2026-01": { netChange: 4500.794999, balanceAtDate: 29500.794999 },
      "2026-02": { netChange: 125, balanceAtDate: 29625.794999 }
    };
    const series = buildIndirectCashFlowSeries(
      [accounts[0]!, accounts[2]!].map((account) => ({ ...account, periods })),
      { bucketKeys }
    );
    const rows = buildCashFlowTree(series, labels);
    const totals = Object.fromEntries(
      rows.map(({ id, data }) => [id, cashFlowRowTotal(data, bucketKeys)])
    );
    expect(totals["cash:cash"]).toBe(29625.794999);
    expect(totals["summary:ending-cash"]).toBe(29625.794999);
    const ending = totals["summary:ending-cash"]!;
    const display = (code: string) =>
      formatMoney(ending, "en-US", code, cldrCurrencyDecimals(code));
    expect(display("USD")).toBe("$29,625.79");
    expect(display("JPY")).toBe("¥29,626");
    expect(display("KWD")).toContain("29,625.795");
    expect(totals["summary:net-change"]).toBe(4625.794999);
    expect(totals["subtotal:operating"]).toBe(4625.794999);
  });

  it("builds sections in GAAP order and computes telescoping totals across periods", () => {
    const tree = buildCashFlowTree(statement, labels);
    const byId = new Map(tree.map((item) => [item.id, item.data]));

    expect(tree.map((item) => item.id)).toEqual([
      "section:operating",
      "cash-flow:net-income",
      "subsection:non-cash",
      "account:accum-depr",
      "subtotal:operating",
      "section:investing",
      "subtotal:investing",
      "section:financing",
      "subtotal:financing",
      "section:cash-summary",
      "summary:net-change",
      "summary:beginning-cash",
      "cash:cash",
      "summary:ending-cash"
    ]);

    expect(cashFlowRowTotal(byId.get("subtotal:operating")!, bucketKeys)).toBe(
      800
    );
    expect(cashFlowRowTotal(byId.get("summary:net-change")!, bucketKeys)).toBe(
      800
    );
    expect(
      cashFlowRowTotal(byId.get("summary:beginning-cash")!, bucketKeys)
    ).toBe(2000);
    expect(cashFlowRowTotal(byId.get("summary:ending-cash")!, bucketKeys)).toBe(
      2800
    );
  });

  it("filters accounts by search while keeping ancestor sections visible", () => {
    const filtered = buildCashFlowTree(statement, labels, "1330");
    expect(filtered.map((item) => item.id)).toEqual([
      "section:operating",
      "subsection:non-cash",
      "account:accum-depr"
    ]);
  });
});
