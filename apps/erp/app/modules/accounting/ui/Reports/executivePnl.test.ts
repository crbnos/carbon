// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { ChartPeriodSeries } from "~/modules/accounting/types";
import { computeExecutivePnl, type ExecutivePnlRowKey } from "./executivePnl";

// Minimal leaf-account factory — only the fields computeExecutivePnl reads.
function leaf(
  partial: Partial<ChartPeriodSeries> & {
    accountType: ChartPeriodSeries["accountType"];
    class: ChartPeriodSeries["class"];
    periods: ChartPeriodSeries["periods"];
  }
): ChartPeriodSeries {
  return {
    id: partial.id ?? Math.random().toString(36).slice(2),
    isGroup: false,
    ...partial
  } as ChartPeriodSeries;
}

const BUCKETS = ["2026-01"];

function valuesByKey(accounts: ChartPeriodSeries[]) {
  const rows = computeExecutivePnl(accounts, BUCKETS);
  const map = {} as Record<ExecutivePnlRowKey, number>;
  for (const row of rows) map[row.key] = row.values["2026-01"]!;
  return { rows, map };
}

describe("computeExecutivePnl", () => {
  it("keeps decimal amounts exact across category sums and subtotals", () => {
    const line = (
      accountType: ChartPeriodSeries["accountType"],
      netChange: number
    ) =>
      leaf({
        accountType,
        class:
          accountType === "Income" || accountType === "Other Income"
            ? "Revenue"
            : "Expense",
        periods: { "2026-01": { netChange, balanceAtDate: netChange } }
      });
    const { map } = valuesByKey([
      line("Income", 0.1),
      line("Income", 0.2),
      line("Cost of Goods Sold", 0.1),
      line("Expense", 0.15),
      line("Other Income", 0.1),
      line("Tax", 0.15)
    ]);

    expect(map.revenue).toBe(0.3);
    expect(map.grossProfit).toBe(0.2);
    expect(map.operatingIncome).toBe(0.05);
    expect(map.netIncome).toBe(0);
  });

  it("rolls leaves into categories and derives the subtotals", () => {
    const accounts = [
      leaf({
        accountType: "Income",
        class: "Revenue",
        periods: { "2026-01": { netChange: 1000, balanceAtDate: 1000 } }
      }),
      leaf({
        accountType: "Cost of Goods Sold",
        class: "Expense",
        periods: { "2026-01": { netChange: 400, balanceAtDate: 400 } }
      }),
      leaf({
        accountType: "Expense",
        class: "Expense",
        periods: { "2026-01": { netChange: 200, balanceAtDate: 200 } }
      }),
      leaf({
        accountType: "Other Income",
        class: "Revenue",
        periods: { "2026-01": { netChange: 50, balanceAtDate: 50 } }
      }),
      leaf({
        accountType: "Other Expense",
        class: "Expense",
        periods: { "2026-01": { netChange: 30, balanceAtDate: 30 } }
      }),
      leaf({
        accountType: "Tax",
        class: "Expense",
        periods: { "2026-01": { netChange: 100, balanceAtDate: 100 } }
      })
    ];

    const { map } = valuesByKey(accounts);

    expect(map.revenue).toBe(1000);
    expect(map.cogs).toBe(400);
    expect(map.grossProfit).toBe(600); // 1000 − 400
    expect(map.operatingExpenses).toBe(200);
    expect(map.operatingIncome).toBe(400); // 600 − 200
    expect(map.otherIncome).toBe(50);
    expect(map.otherExpense).toBe(30);
    expect(map.tax).toBe(100);
    expect(map.netIncome).toBe(320); // 400 + 50 − 30 − 100
  });

  it("translated: uses the translated period delta, not the cumulative balance", () => {
    // balanceAtDate is fiscal-YTD cumulative and differs from the period's
    // netChange; translatedBalance (cumulative × rate) must NOT leak into the P&L.
    const accounts = [
      leaf({
        accountType: "Income",
        class: "Revenue",
        periods: {
          "2026-01": {
            netChange: 1000,
            balanceAtDate: 3000,
            translatedNetChange: 1500, // 1000 × 1.5
            translatedBalance: 4500 // 3000 × 1.5
          }
        }
      }),
      leaf({
        accountType: "Cost of Goods Sold",
        class: "Expense",
        periods: {
          "2026-01": {
            netChange: 400,
            balanceAtDate: 1200,
            translatedNetChange: 600, // 400 × 1.5
            translatedBalance: 1800
          }
        }
      })
    ];

    const rows = computeExecutivePnl(accounts, BUCKETS, {
      showTranslated: true
    });
    const map = {} as Record<ExecutivePnlRowKey, number>;
    for (const row of rows) map[row.key] = row.values["2026-01"]!;

    expect(map.revenue).toBe(1500); // translatedNetChange, not 4500 (balance)
    expect(map.cogs).toBe(600);
    expect(map.grossProfit).toBe(900); // 1500 − 600
  });

  it("skips group rows and the synthetic Net Income line", () => {
    const accounts = [
      leaf({
        id: "grp",
        isGroup: true,
        accountType: "Income",
        class: "Revenue",
        periods: { "2026-01": { netChange: 9999, balanceAtDate: 9999 } }
      }),
      leaf({
        id: "net-income",
        accountType: null,
        class: "Equity",
        periods: { "2026-01": { netChange: 5555, balanceAtDate: 5555 } }
      }),
      leaf({
        accountType: "Income",
        class: "Revenue",
        periods: { "2026-01": { netChange: 100, balanceAtDate: 100 } }
      })
    ];

    const { map } = valuesByKey(accounts);
    expect(map.revenue).toBe(100);
  });

  it("marks margins null when revenue is zero", () => {
    const accounts = [
      leaf({
        accountType: "Expense",
        class: "Expense",
        periods: { "2026-01": { netChange: 200, balanceAtDate: 200 } }
      })
    ];
    const rows = computeExecutivePnl(accounts, BUCKETS);
    const netIncome = rows.find((r) => r.key === "netIncome")!;
    expect(netIncome.margins?.["2026-01"]).toBeNull();
    expect(netIncome.values["2026-01"]).toBe(-200);
  });

  it("computes margins as a fraction of revenue", () => {
    const accounts = [
      leaf({
        accountType: "Income",
        class: "Revenue",
        periods: { "2026-01": { netChange: 1000, balanceAtDate: 1000 } }
      }),
      leaf({
        accountType: "Cost of Goods Sold",
        class: "Expense",
        periods: { "2026-01": { netChange: 250, balanceAtDate: 250 } }
      })
    ];
    const rows = computeExecutivePnl(accounts, BUCKETS);
    const grossProfit = rows.find((r) => r.key === "grossProfit")!;
    expect(grossProfit.margins?.["2026-01"]).toBeCloseTo(0.75); // 750 / 1000
  });
});
