// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toDisplayCredit, toDisplayDebit } from "@carbon/utils/accounting";
import { endOfMonth, parseDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import {
  accountClassMatchesIncomeBalance,
  accountValidator
} from "./accounting.models";
import {
  acquisitionLines,
  activationCutoverDates,
  type BalanceSheetCloseAccount,
  type BalanceSheetSeriesCloseAccount,
  buildDepreciationLines,
  calculateDepreciation,
  calculateMacrsDepreciation,
  calculateTaxDepreciation,
  closeBalanceSheetPriorFiscalYears,
  closeBalanceSheetSeriesPriorFiscalYears,
  depreciationFloor,
  depreciationRunLineDisplay,
  depreciationRunLinesMatch,
  diffJournalLines,
  generalLedgerCounterparty,
  getMacrsPercentage,
  getMonthsBetween,
  getNextPeriodEnd,
  getNextRevenueRecognitionPeriodEnd,
  hasAccountingCutover,
  isFutureRunPeriod,
  monthEndOf,
  priorFiscalYearEndDate,
  reversalDateRefusal,
  runPostingTargets,
  straightLineShortfall,
  usageKey
} from "./accounting.utils";

describe("acquisitionLines", () => {
  // Map each line's role to the account class its amount is stored against, so
  // we can assert the entry balances (display debits === display credits).
  const roleClass = {
    asset: "Asset",
    accumulatedDepreciation: "Asset",
    offset: "Equity"
  } as const;

  const totals = (lines: ReturnType<typeof acquisitionLines>) =>
    lines.reduce(
      (acc, line) => {
        const cls = roleClass[line.role];
        acc.debit += toDisplayDebit(line.amount, cls);
        acc.credit += toDisplayCredit(line.amount, cls);
        return acc;
      },
      { debit: 0, credit: 0 }
    );

  it("emits the original two-line entry when there is no prior depreciation", () => {
    const lines = acquisitionLines(100000);
    expect(lines).toHaveLength(2);
    // Dr Fixed Asset at gross cost, Cr owner equity at full cost (NBV === cost)
    expect(lines[0]).toMatchObject({ role: "asset", amount: 100000 });
    expect(lines[1]).toMatchObject({ role: "offset", amount: 100000 });

    const { debit, credit } = totals(lines);
    expect(debit).toBe(100000);
    expect(credit).toBe(100000);
  });

  it("emits a three-line entry crediting opening accumulated depreciation", () => {
    // cost 100k, prior accum dep 40k → NBV 60k
    const lines = acquisitionLines(100000, 40000);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ role: "asset", amount: 100000 });
    // credit to a natural-debit (Asset contra) account is stored negative
    expect(lines[1]).toMatchObject({
      role: "accumulatedDepreciation",
      amount: -40000
    });
    // owner equity is credited only the net book value, not gross cost
    expect(lines[2]).toMatchObject({ role: "offset", amount: 60000 });

    const { debit, credit } = totals(lines);
    // Dr 100k === Cr (40k accum dep + 60k equity)
    expect(debit).toBe(100000);
    expect(credit).toBe(100000);
  });

  it("throws when accumulated depreciation exceeds acquisition cost", () => {
    expect(() => acquisitionLines(100000, 120000)).toThrow(
      /Accumulated depreciation cannot exceed/
    );
  });
});

describe("depreciationRunLineDisplay", () => {
  it("starts a later month from the earlier months of the same run", () => {
    // Two months of 1,800 on a 120,000 asset with 10,000 already depreciated.
    const draftSecond = depreciationRunLineDisplay({
      acquisitionCost: 120000,
      accumulatedDepreciation: 10000,
      amount: 1800,
      isPosted: false,
      earlierAmount: 1800,
      runAmount: 3600
    });
    const postedSecond = depreciationRunLineDisplay({
      acquisitionCost: 120000,
      accumulatedDepreciation: 13600,
      amount: 1800,
      isPosted: true,
      earlierAmount: 1800,
      runAmount: 3600
    });
    const expected = {
      accumulatedDepreciationBefore: 11800,
      netBookValueAfter: 106400
    };
    expect(draftSecond).toEqual(expected);
    expect(postedSecond).toEqual(expected);
  });

  // cost 100k, 20k already depreciated, this run adds 4k → NBV after = 76k.
  const cost = 100_000;
  const amount = 4_000;
  const priorAccumulated = 20_000;

  it("computes accumulated-before and NBV-after for a Draft run", () => {
    // Draft: the asset's live accumulated depreciation is still the pre-run
    // balance (this run has not posted yet).
    const { accumulatedDepreciationBefore, netBookValueAfter } =
      depreciationRunLineDisplay({
        acquisitionCost: cost,
        accumulatedDepreciation: priorAccumulated,
        amount,
        isPosted: false
      });
    expect(accumulatedDepreciationBefore).toBe(20_000);
    expect(netBookValueAfter).toBe(76_000);
  });
});

describe("depreciationRunLinesMatch", () => {
  const P = "2026-09-30";
  const computed = [
    { fixedAssetId: "fa1", periodEnd: P, amount: 100, taxAmount: null },
    { fixedAssetId: "fa2", periodEnd: P, amount: 50.5, taxAmount: null }
  ];

  it("matches the same assets and amounts in any order, numeric strings included", () => {
    expect(
      depreciationRunLinesMatch(
        [
          {
            fixedAssetId: "fa2",
            periodEnd: P,
            amount: "50.50",
            taxAmount: null
          },
          { fixedAssetId: "fa1", periodEnd: P, amount: 100, taxAmount: null }
        ],
        computed
      )
    ).toBe(true);
  });

  it("is stale when an asset was disposed since the draft", () => {
    expect(
      depreciationRunLinesMatch(
        [
          ...computed,
          { fixedAssetId: "fa3", periodEnd: P, amount: 10, taxAmount: null }
        ],
        computed
      )
    ).toBe(false);
  });

  it("is stale when an amount changed", () => {
    expect(
      depreciationRunLinesMatch(
        [computed[0], { ...computed[1], amount: 40 }],
        computed
      )
    ).toBe(false);
  });

  it("is stale when tax depreciation was switched on or the tax amount moved", () => {
    const taxed = computed.map((line) => ({ ...line, taxAmount: 80 }));
    expect(depreciationRunLinesMatch(computed, taxed)).toBe(false);
    expect(
      depreciationRunLinesMatch(
        taxed.map((line) => ({ ...line, taxAmount: 70 })),
        taxed
      )
    ).toBe(false);
    expect(depreciationRunLinesMatch(taxed, taxed)).toBe(true);
  });
});

describe("isFutureRunPeriod", () => {
  it("allows the current month and earlier ones", () => {
    expect(isFutureRunPeriod("2026-10-31", "2026-10-04")).toBe(false);
    expect(isFutureRunPeriod("2026-09-30", "2026-10-04")).toBe(false);
  });

  it("refuses a month that has not started", () => {
    expect(isFutureRunPeriod("2026-11-30", "2026-10-04")).toBe(true);
  });
});

describe("monthEndOf", () => {
  it("returns the last day of the date's month, leap years included", () => {
    expect(monthEndOf("2026-10-04")).toBe("2026-10-31");
    expect(monthEndOf("2024-02-10T12:00:00Z")).toBe("2024-02-29");
  });
});

describe("runPostingTargets", () => {
  it("posts each month in its own period, and a Closed month in the run's", () => {
    expect(
      runPostingTargets({
        months: ["2026-08-31", "2026-09-30", "2026-10-31"],
        runPeriodEnd: "2026-10-31",
        closedMonths: new Set(["2026-08-31"])
      })
    ).toEqual(
      new Map([
        ["2026-08-31", "2026-10-31"],
        ["2026-09-30", "2026-09-30"],
        ["2026-10-31", "2026-10-31"]
      ])
    );
  });
});

// Months counted inclusively: a partial month at the start counts once the
// end day reaches the start day.
it.each([
  ["2025-01-15", "2025-01-20", 1],
  ["2025-01-20", "2025-01-15", 0],
  ["2024-11-01", "2025-02-01", 4],
  ["2025-06-01", "2025-01-01", 0]
])("getMonthsBetween(%s, %s) is %d", (start, end, months) => {
  expect(getMonthsBetween(parseDate(start), parseDate(end))).toBe(months);
});

// A 31st must land on the 1st of the next month: overflowing "Sep 31" into
// Oct 1 left September with no depreciation after an August run.
describe("getNextPeriodEnd", () => {
  it("returns the month end after the previous period, across a year", () => {
    expect(getNextPeriodEnd("2025-01-31")).toBe("2025-02-28");
    expect(getNextPeriodEnd("2025-12-31")).toBe("2026-01-31");
  });

  it("defaults to the end of the current month of the given business date", () => {
    expect(getNextPeriodEnd(null, "2026-02-10")).toBe("2026-02-28");
    expect(getNextPeriodEnd(null, "2024-02-01")).toBe("2024-02-29");
  });
});

describe("getNextRevenueRecognitionPeriodEnd", () => {
  it("returns the month end after the last run", () => {
    expect(getNextRevenueRecognitionPeriodEnd("2026-09-30", "2026-11-03")).toBe(
      "2026-10-31"
    );
    expect(getNextRevenueRecognitionPeriodEnd("2025-12-31", "2026-03-01")).toBe(
      "2026-01-31"
    );
  });

  it("defaults to the month just closed, not the month in progress", () => {
    expect(getNextRevenueRecognitionPeriodEnd(null, "2026-11-01")).toBe(
      "2026-10-31"
    );
    expect(getNextRevenueRecognitionPeriodEnd(null, "2026-01-15")).toBe(
      "2025-12-31"
    );
    expect(getNextRevenueRecognitionPeriodEnd(null, "2026-03-31")).toBe(
      "2026-02-28"
    );
  });

  // A month that has not started cannot run, so after a run for the current
  // month the default stays on it — a second run picks up rows that fell due
  // after the first posted.
  it("never proposes a month that has not started", () => {
    expect(getNextRevenueRecognitionPeriodEnd("2026-10-31", "2026-10-04")).toBe(
      "2026-10-31"
    );
    expect(getNextRevenueRecognitionPeriodEnd("2026-09-30", "2026-10-04")).toBe(
      "2026-10-31"
    );
  });
});

describe("getMacrsPercentage", () => {
  it.each([
    ["27.5", 1, "Half-Year", undefined, null],
    ["39", 1, "Half-Year", undefined, null],
    ["5", 1, "Half-Year", undefined, 20],
    ["7", 1, "Half-Year", undefined, 14.29],
    ["3", 10, "Half-Year", undefined, 0],
    ["5", 1, "Mid-Quarter", 1, 35],
    ["7", 1, "Mid-Quarter", 4, 3.57]
  ] as const)(
    "%s-year property, year %d, %s (quarter %s) is %s%%",
    (propertyClass, year, convention, quarter, expected) => {
      expect(getMacrsPercentage(propertyClass, year, convention, quarter)).toBe(
        expected
      );
    }
  );
});

describe("calculateMacrsDepreciation", () => {
  const macrs = (
    overrides: Partial<Parameters<typeof calculateMacrsDepreciation>[0]>
  ) =>
    calculateMacrsDepreciation({
      adjustedBasis: 100000,
      propertyClass: "5",
      convention: "Half-Year",
      depreciationStartDate: "2025-01-15",
      periodEnd: "2025-12-31",
      lastPostedPeriodEnd: null,
      accumulatedTaxDepreciation: 0,
      bonusAmount: 0,
      decimalPlaces: 2,
      ...overrides
    });

  it("depreciates 39-year property straight line from mid-month", () => {
    // 468,000 / (39 × 12) = 1,000 a month; Jan 15 to Dec 31 is 11.5 months.
    expect(macrs({ adjustedBasis: 468000, propertyClass: "39" })).toBe(11500);
  });

  it("caps 39-year property at what is left of the basis", () => {
    expect(
      macrs({
        adjustedBasis: 468000,
        propertyClass: "39",
        accumulatedTaxDepreciation: 467000
      })
    ).toBe(1000);
  });
});

describe("calculateDepreciation", () => {
  const baseAsset = {
    acquisitionCost: 120000,
    accumulatedDepreciation: 0,
    residualValuePercent: 10,
    depreciationMethod: "Straight Line",
    usefulLifeMonths: 60,
    depreciationStartDate: "2025-01-01",
    acquisitionDate: "2025-01-01",
    assetLifetimeUsage: null
  };

  it("does not depreciate an asset that is not in service", () => {
    const notInService = { ...baseAsset, depreciationStartDate: null };
    expect(calculateDepreciation(notInService, "2025-06-30", null, 2)).toBe(0);
  });

  describe("Straight Line", () => {
    it("returns 0 when start date is after period end", () => {
      const futureStart = { ...baseAsset, depreciationStartDate: "2026-01-01" };
      expect(calculateDepreciation(futureStart, "2025-06-30", null, 2)).toBe(0);
    });

    it("uses lastPostedPeriodEnd to narrow the window", () => {
      // After a Jan 31 run, a Mar 31 run covers February and March. The
      // Jan 31 run posted 1800, as a real run would have.
      const result = calculateDepreciation(
        { ...baseAsset, accumulatedDepreciation: 1800 },
        "2025-03-31",
        "2025-01-31",
        2
      );
      expect(result).toBe(3600);
    });
  });

  describe("Units of Production", () => {
    const uopAsset = {
      ...baseAsset,
      depreciationMethod: "Units of Production",
      assetLifetimeUsage: 10000
    };

    it("returns 0 without usage log", () => {
      expect(calculateDepreciation(uopAsset, "2025-06-30", null, 2)).toBe(0);
    });
  });

  it("returns 0 for unknown method", () => {
    const unknown = { ...baseAsset, depreciationMethod: "SomethingElse" };
    expect(calculateDepreciation(unknown, "2025-06-30", null, 2)).toBe(0);
  });
});

describe("calculateTaxDepreciation", () => {
  it("returns null when no tax method configured", () => {
    const result = calculateTaxDepreciation(
      {
        acquisitionCost: 100000,
        accumulatedTaxDepreciation: 0,
        depreciationStartDate: "2025-01-01",
        acquisitionDate: "2025-01-01",
        taxDepreciationMethod: null,
        taxUsefulLifeMonths: null,
        taxResidualValuePercent: null,
        macrsPropertyClass: null,
        macrsConvention: null,
        bonusDepreciationPercent: null
      },
      "2025-12-31",
      null,
      2
    );
    expect(result).toBeNull();
  });

  describe("MACRS", () => {
    const macrsAsset = {
      acquisitionCost: 100000,
      accumulatedTaxDepreciation: 0,
      depreciationStartDate: "2025-01-15",
      acquisitionDate: "2025-01-15",
      taxDepreciationMethod: "MACRS",
      taxUsefulLifeMonths: null,
      taxResidualValuePercent: null,
      macrsPropertyClass: "5",
      macrsConvention: "Half-Year",
      bonusDepreciationPercent: 0
    };

    it("handles null bonusDepreciationPercent (DB default)", () => {
      const nullBonus = {
        ...macrsAsset,
        bonusDepreciationPercent: null
      };
      const result = calculateTaxDepreciation(nullBonus, "2025-12-31", null, 2);
      expect(result).toBe(20000);
    });

    it("does not re-apply bonus after first period", () => {
      const withBonus = {
        ...macrsAsset,
        accumulatedTaxDepreciation: 68000,
        bonusDepreciationPercent: 60
      };
      const result = calculateTaxDepreciation(
        withBonus,
        "2026-12-31",
        "2025-12-31",
        2
      );
      // Year 2 MACRS only: 32% of the 40,000 basis left after the bonus.
      expect(result).toBe(12800);
    });

    it("handles 100% bonus depreciation", () => {
      const fullBonus = {
        ...macrsAsset,
        bonusDepreciationPercent: 100
      };
      const result = calculateTaxDepreciation(fullBonus, "2025-12-31", null, 2);
      // Bonus = 100k, adjusted basis = 0, MACRS on 0 = 0
      // Total = 100k
      expect(result).toBe(100000);
    });
  });

  describe("Straight Line (tax)", () => {
    const slTaxAsset = {
      acquisitionCost: 120000,
      accumulatedTaxDepreciation: 0,
      depreciationStartDate: "2025-01-01",
      acquisitionDate: "2025-01-01",
      taxDepreciationMethod: "Straight Line",
      taxUsefulLifeMonths: 120,
      taxResidualValuePercent: 0,
      macrsPropertyClass: null,
      macrsConvention: null,
      bonusDepreciationPercent: null
    };

    it("calculates tax straight-line depreciation", () => {
      // $120k / 120 months = $1k/month; Jan to Dec = 12 months = $12k
      const result = calculateTaxDepreciation(
        slTaxAsset,
        "2025-12-31",
        null,
        2
      );
      expect(result).toBe(12000);
    });
  });

  describe("Declining Balance (tax)", () => {
    const dbTaxAsset = {
      acquisitionCost: 100000,
      accumulatedTaxDepreciation: 0,
      depreciationStartDate: "2025-01-01",
      acquisitionDate: "2025-01-01",
      taxDepreciationMethod: "Declining Balance",
      taxUsefulLifeMonths: 60,
      taxResidualValuePercent: 10,
      macrsPropertyClass: null,
      macrsConvention: null,
      bonusDepreciationPercent: null
    };

    it("compounds the doubled rate month by month", () => {
      // 40%/yr monthly is 1/30: 100,000 × (1 − (29/30)^12).
      expect(calculateTaxDepreciation(dbTaxAsset, "2025-12-31", null, 2)).toBe(
        33423.51
      );
    });

    it("returns 0 when fully depreciated", () => {
      const fullyDepr = { ...dbTaxAsset, accumulatedTaxDepreciation: 90000 };
      const result = calculateTaxDepreciation(fullyDepr, "2025-12-31", null, 2);
      expect(result).toBe(0);
    });
  });
});

describe("buildDepreciationLines", () => {
  const baseAsset = {
    id: "asset-1",
    acquisitionCost: 120000,
    accumulatedDepreciation: 0,
    residualValuePercent: 10,
    depreciationMethod: "Straight Line",
    usefulLifeMonths: 60,
    depreciationStartDate: "2025-01-01",
    acquisitionDate: "2025-01-01",
    assetLifetimeUsage: null,
    accumulatedTaxDepreciation: 0,
    taxDepreciationMethod: "MACRS",
    taxUsefulLifeMonths: null,
    taxResidualValuePercent: null,
    macrsPropertyClass: "5",
    macrsConvention: "Half-Year",
    bonusDepreciationPercent: 0
  };

  it("returns one line per month with book and tax amounts when tax is enabled", () => {
    const lines = buildDepreciationLines(
      [baseAsset],
      "2025-12-31",
      null,
      true,
      new Map(),
      2
    );
    expect(lines).toHaveLength(12);
    expect(lines.map((line) => line.periodEnd)).toEqual([
      "2025-01-31",
      "2025-02-28",
      "2025-03-31",
      "2025-04-30",
      "2025-05-31",
      "2025-06-30",
      "2025-07-31",
      "2025-08-31",
      "2025-09-30",
      "2025-10-31",
      "2025-11-30",
      "2025-12-31"
    ]);
    // Book 108,000 / 60 = 1,800 a month; tax MACRS 20% of 120,000 over 12.
    expect(
      lines.every((line) => line.amount === 1800 && line.taxAmount === 2000)
    ).toBe(true);
  });

  it("gives no line to an asset that is not in service, though it was acquired", () => {
    const lines = buildDepreciationLines(
      [{ ...baseAsset, depreciationStartDate: null }],
      "2025-12-31",
      null,
      true,
      new Map(),
      2
    );
    expect(lines).toEqual([]);
  });

  it("starts an asset in the month it was placed in service, not the month it was acquired", () => {
    const lines = buildDepreciationLines(
      [{ ...baseAsset, depreciationStartDate: "2025-10-15" }],
      "2025-12-31",
      null,
      false,
      new Map(),
      2
    );
    expect(lines.map((line) => line.periodEnd)).toEqual([
      "2025-10-31",
      "2025-11-30",
      "2025-12-31"
    ]);
  });

  it("skips assets with zero depreciation", () => {
    const fullyDepr = {
      ...baseAsset,
      accumulatedDepreciation: 108000,
      accumulatedTaxDepreciation: 120000
    };
    const lines = buildDepreciationLines(
      [fullyDepr],
      "2025-12-31",
      null,
      true,
      new Map(),
      2
    );
    expect(lines).toHaveLength(0);
  });

  it("includes line when only tax amount is positive", () => {
    const bookDone = {
      ...baseAsset,
      accumulatedDepreciation: 108000,
      accumulatedTaxDepreciation: 0
    };
    const lines = buildDepreciationLines(
      [bookDone],
      "2025-12-31",
      null,
      true,
      new Map(),
      2
    );
    expect(lines).toHaveLength(12);
    expect(
      lines.every((line) => line.amount === 0 && line.taxAmount === 2000)
    ).toBe(true);
  });

  it("splits a 3-month straight-line catch-up into 3 equal months", () => {
    const lines = buildDepreciationLines(
      [baseAsset],
      "2025-12-31",
      "2025-09-30",
      false,
      new Map(),
      2
    );
    expect(
      lines.map(({ periodEnd, amount }) => ({ periodEnd, amount }))
    ).toEqual([
      { periodEnd: "2025-10-31", amount: 1800 },
      { periodEnd: "2025-11-30", amount: 1800 },
      { periodEnd: "2025-12-31", amount: 1800 }
    ]);
  });

  it("declines month by month on declining balance", () => {
    const lines = buildDepreciationLines(
      [{ ...baseAsset, depreciationMethod: "Declining Balance" }],
      "2025-03-31",
      null,
      false,
      new Map(),
      2
    );
    // 1/30 of the opening value each month: 120,000, 116,000, 112,133.33.
    expect(lines.map((line) => line.amount)).toEqual([4000, 3866.67, 3737.78]);
  });

  it("charges units of production only in the months with logged usage", () => {
    const lines = buildDepreciationLines(
      [
        {
          ...baseAsset,
          depreciationMethod: "Units of Production",
          assetLifetimeUsage: 10000
        }
      ],
      "2025-03-31",
      null,
      false,
      new Map([
        [usageKey("asset-1", "2025-01-31"), 100],
        [usageKey("asset-1", "2025-03-31"), 50]
      ]),
      2
    );
    // 108,000 / 10,000 units = 10.80 a unit.
    expect(
      lines.map(({ periodEnd, amount }) => ({ periodEnd, amount }))
    ).toEqual([
      { periodEnd: "2025-01-31", amount: 1080 },
      { periodEnd: "2025-03-31", amount: 540 }
    ]);
  });

  it("never depreciates before an asset placed in service after the last posted run", () => {
    const lines = buildDepreciationLines(
      [
        {
          ...baseAsset,
          depreciationStartDate: "2025-04-15",
          acquisitionDate: "2025-04-15",
          bonusDepreciationPercent: 50
        }
      ],
      "2025-06-30",
      "2025-01-31",
      true,
      new Map(),
      2
    );
    // Nothing for February or March: the bonus lands in April, the month the
    // asset went into service, not in the month after the last posted run.
    expect(lines.map((line) => line.periodEnd)).toEqual([
      "2025-04-30",
      "2025-05-31",
      "2025-06-30"
    ]);
    // 20% of the 60,000 basis spread over April–December, 1,333.33 a month;
    // each month takes cumulative-to-date less what is taken, so the cent
    // lands in May.
    expect(lines.map((line) => line.taxAmount)).toEqual([
      61333.33, 1333.34, 1333.33
    ]);
  });
});

describe("diffJournalLines", () => {
  const stored = [
    {
      id: "jl_a",
      accountId: "acct_cash",
      description: "Rent",
      amount: 1000,
      dimensions: [{ dimensionId: "dim_loc", valueId: "loc_hq" }]
    },
    {
      id: "jl_b",
      accountId: "acct_rent",
      description: null,
      amount: -1000,
      dimensions: []
    }
  ];

  it("updates a line in place when its account, description or amount changes", () => {
    const { changes } = diffJournalLines(stored, [
      {
        id: "jl_a",
        accountId: "acct_cash",
        description: "Office rent",
        amount: 1000,
        dimensions: stored[0].dimensions
      },
      {
        id: "jl_b",
        accountId: "acct_other",
        description: null as unknown as string,
        amount: -1000,
        dimensions: []
      }
    ]);
    expect(changes.map((c) => [c.op, c.id])).toEqual([
      ["update", "jl_a"],
      ["update", "jl_b"]
    ]);
  });

  it("inserts a line with no id or an unknown id, and deletes stored lines not submitted", () => {
    const { changes, deleteIds } = diffJournalLines(stored, [
      {
        id: "jl_a",
        accountId: "acct_cash",
        description: "Rent",
        amount: 1000,
        dimensions: stored[0].dimensions
      },
      { accountId: "acct_fee", amount: 5, dimensions: [] },
      {
        id: "client-xyz",
        accountId: "acct_fee",
        amount: -5,
        dimensions: [{ dimensionId: "d", valueId: "v" }]
      }
    ]);
    expect(changes.map((c) => c.op)).toEqual(["keep", "insert", "insert"]);
    expect(changes[1].dimensionsChanged).toBe(false);
    expect(changes[2].dimensionsChanged).toBe(true);
    expect(deleteIds).toEqual(["jl_b"]);
  });

  it("matches a stored id once — a repeat is inserted, never a second update of the same row", () => {
    const { changes, deleteIds } = diffJournalLines(stored, [
      {
        id: "jl_a",
        accountId: "acct_cash",
        description: "Rent",
        amount: 1000,
        dimensions: stored[0].dimensions
      },
      {
        id: "jl_a",
        accountId: "acct_cash",
        description: "Rent",
        amount: 1000,
        dimensions: stored[0].dimensions
      }
    ]);
    expect(changes.map((c) => [c.op, c.id])).toEqual([
      ["keep", "jl_a"],
      ["insert", undefined]
    ]);
    expect(deleteIds).toEqual(["jl_b"]);
  });

  it("flags a dimension change regardless of order, and only a real change", () => {
    const twoDims = [
      { dimensionId: "d1", valueId: "v1" },
      { dimensionId: "d2", valueId: "v2" }
    ];
    const withDims = [{ ...stored[1], dimensions: twoDims }];
    const reordered = diffJournalLines(withDims, [
      {
        id: "jl_b",
        accountId: "acct_rent",
        amount: -1000,
        dimensions: [...twoDims].reverse()
      }
    ]);
    expect(reordered.changes[0].dimensionsChanged).toBe(false);

    const changed = diffJournalLines(withDims, [
      {
        id: "jl_b",
        accountId: "acct_rent",
        amount: -1000,
        dimensions: [twoDims[0]]
      }
    ]);
    expect(changed.changes[0]).toMatchObject({
      op: "keep",
      dimensionsChanged: true
    });
  });
});

// ---------------------------------------------------------------------------
// Straight Line on a remaining-life basis (a capital project's late cost)
// ---------------------------------------------------------------------------

describe("Straight Line on a remaining-life basis", () => {
  const asset = {
    id: "asset-rl",
    acquisitionCost: 120000,
    accumulatedDepreciation: 0,
    residualValuePercent: 0,
    depreciationMethod: "Straight Line",
    usefulLifeMonths: 60,
    depreciationStartDate: "2024-01-01",
    acquisitionDate: "2024-01-01",
    assetLifetimeUsage: null,
    accumulatedTaxDepreciation: 0,
    taxDepreciationMethod: null,
    taxUsefulLifeMonths: null,
    taxResidualValuePercent: null,
    macrsPropertyClass: null,
    macrsConvention: null,
    bonusDepreciationPercent: null
  };

  const lifeEnd = (start: string, months: number) =>
    endOfMonth(parseDate(start).add({ months: months - 1 })).toString();

  const months = (count: number, amount: number) =>
    Array.from({ length: count }, () => amount);

  it("gives the same amounts on the remaining-life basis when nothing was added", () => {
    const lines = buildDepreciationLines(
      [{ ...asset, remainingLifeBasis: true }],
      lifeEnd("2024-01-01", 60),
      null,
      false,
      new Map(),
      2
    );
    expect(lines.map((line) => line.amount)).toEqual(months(60, 2000));
  });

  it("spreads a book addition over the remaining life", () => {
    // 120,000 over 60 months: 48,000 after 24 months. A 6,000 addition then
    // leaves 78,000 over the 36 months left.
    const addition = {
      ...asset,
      acquisitionCost: 126000,
      accumulatedDepreciation: 48000,
      remainingLifeBasis: true
    };
    const lines = buildDepreciationLines(
      [addition],
      "2026-01-31",
      "2025-12-31",
      false,
      new Map(),
      2
    );
    expect(lines.map((line) => [line.periodEnd, line.amount])).toEqual([
      ["2026-01-31", 2166.67]
    ]);
  });

  it("spreads a tax addition over the remaining tax life", () => {
    const addition = {
      ...asset,
      acquisitionCost: 126000,
      accumulatedDepreciation: 48000,
      accumulatedTaxDepreciation: 48000,
      taxDepreciationMethod: "Straight Line",
      taxUsefulLifeMonths: 60,
      taxResidualValuePercent: 0,
      remainingLifeBasis: true
    };
    const lines = buildDepreciationLines(
      [addition],
      "2026-01-31",
      "2025-12-31",
      true,
      new Map(),
      2
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.taxAmount).toBe(2166.67);
  });
});

describe("cost adjustment catch-up", () => {
  // Capitalized at zero on Jan 1, depreciated (at nothing) through March,
  // then raised to 6,000: 100 a month over 60 months.
  const adjusted = {
    id: "asset-adjusted",
    acquisitionCost: 6000,
    accumulatedDepreciation: 0,
    residualValuePercent: 0,
    depreciationMethod: "Straight Line",
    usefulLifeMonths: 60,
    depreciationStartDate: "2025-01-01",
    acquisitionDate: "2025-01-01",
    assetLifetimeUsage: null,
    accumulatedTaxDepreciation: 0,
    taxDepreciationMethod: "Straight Line",
    taxUsefulLifeMonths: 36,
    taxResidualValuePercent: 0,
    macrsPropertyClass: null,
    macrsConvention: null,
    bonusDepreciationPercent: null,
    costAdjusted: true
  };

  it("adds the months taken at the old cost to the run's first month", () => {
    const lines = buildDepreciationLines(
      [adjusted],
      "2025-05-31",
      "2025-03-31",
      true,
      new Map(),
      2
    );
    expect(lines).toEqual([
      // 100 for April + 300 for Jan–Mar; tax 6,000 / 36 = 166.67 a month.
      {
        fixedAssetId: "asset-adjusted",
        periodEnd: "2025-04-30",
        amount: 400,
        taxAmount: 666.67
      },
      {
        fixedAssetId: "asset-adjusted",
        periodEnd: "2025-05-31",
        amount: 100,
        taxAmount: 166.67
      }
    ]);
  });

  it("never takes back depreciation from an asset ahead of schedule", () => {
    expect(
      straightLineShortfall({
        acquisitionCost: 6000,
        residualValuePercent: 0,
        usefulLifeMonths: 60,
        startDate: "2025-01-01",
        through: "2025-03-31",
        accumulated: 1000,
        decimalPlaces: 2
      })
    ).toEqual(0);
  });

  it("is nothing before the asset's first month has been depreciated", () => {
    expect(
      straightLineShortfall({
        acquisitionCost: 6000,
        residualValuePercent: 0,
        usefulLifeMonths: 60,
        startDate: "2025-04-01",
        through: "2025-03-31",
        accumulated: 0,
        decimalPlaces: 2
      })
    ).toEqual(0);
  });

  it("never catches up past the depreciable base", () => {
    const lines = buildDepreciationLines(
      [
        {
          ...adjusted,
          residualValuePercent: 20,
          usefulLifeMonths: 12,
          depreciationStartDate: "2024-01-01",
          acquisitionDate: "2024-01-01",
          taxDepreciationMethod: null
        }
      ],
      "2025-04-30",
      "2025-03-31",
      false,
      new Map(),
      2
    );
    // 6,000 less a 20 % residual is 4,800 — all of it, in one line.
    expect(lines.map((line) => line.amount)).toEqual([4800]);
  });
});

describe("depreciationFloor", () => {
  it("starts a company with no posted run at its accounting cutover", () => {
    expect(depreciationFloor(null, "2026-10-01")).toBe("2026-09-30");
  });

  it("keeps a run posted after the cutover", () => {
    expect(depreciationFloor("2026-11-30", "2026-10-01")).toBe("2026-11-30");
  });

  it("changes nothing for a company with no cutover", () => {
    expect(depreciationFloor("2026-03-31", null)).toBe("2026-03-31");
    expect(depreciationFloor(null, null)).toBeNull();
  });
});

describe("activationCutoverDates", () => {
  const today = parseDate("2026-10-09");

  it("takes a calendar date from the search param", () => {
    expect(activationCutoverDates("2026-08-01", today, 3).cutoverDate).toBe(
      "2026-08-01"
    );
  });

  it("ignores a param that is not a calendar date", () => {
    for (const param of ["", "2026-8-1", "2026-02-30", "tomorrow", "2026-08"]) {
      expect(activationCutoverDates(param, today, 3).cutoverDate).toBe(
        "2026-10-01"
      );
    }
  });
});

describe("hasAccountingCutover", () => {
  it("is true only with a cutover date", () => {
    expect(hasAccountingCutover({ accountingCutoverDate: "2026-10-01" })).toBe(
      true
    );
    expect(hasAccountingCutover({ accountingCutoverDate: null })).toBe(false);
    expect(hasAccountingCutover(null)).toBe(false);
  });
});

describe("generalLedgerCounterparty", () => {
  const document = {
    invoiceNumber: null,
    supplierInvoiceNumber: null,
    customerId: null,
    supplierId: null,
    merchantName: null,
    purchaseOrderNumber: null
  };
  const documents = new Map([
    ["si1", { ...document, invoiceNumber: "INV000012", customerId: "cust1" }],
    [
      "pi1",
      {
        ...document,
        invoiceNumber: "PI000007",
        supplierInvoiceNumber: "ACME-4471",
        supplierId: "sup1"
      }
    ],
    ["pi2", { ...document, invoiceNumber: "PI000008", supplierId: "sup2" }],
    ["pay1", { ...document, customerId: "cust1" }],
    ["ch1", { ...document, merchantName: "Hardware Store" }],
    [
      "pol1",
      { ...document, purchaseOrderNumber: "PO000031", supplierId: "sup1" }
    ]
  ]);
  const partyNames = new Map([
    ["cust1", "Orbital Corp"],
    ["sup1", "Acme Metals"],
    ["sup2", "Other Metals"]
  ]);
  const line = (
    documentType: string | null,
    documentId: string | null,
    documentLineReference: string | null = null
  ) => ({ documentType, documentId, documentLineReference });

  it("names a purchase invoice's supplier and both numbers", () => {
    expect(
      generalLedgerCounterparty(line("Invoice", "pi1"), documents, partyNames)
    ).toEqual({
      party: "Acme Metals",
      invoiceNumber: "PI000007",
      supplierInvoiceNumber: "ACME-4471",
      purchaseOrderNumber: null
    });
  });

  it("reads a payment line's invoice from its line reference", () => {
    expect(
      generalLedgerCounterparty(
        line("Payment", "pay1", "si1"),
        documents,
        partyNames
      )
    ).toEqual({
      party: "Orbital Corp",
      invoiceNumber: "INV000012",
      supplierInvoiceNumber: null,
      purchaseOrderNumber: null
    });
  });

  it("keeps a line's own document ahead of its purchase order line", () => {
    expect(
      generalLedgerCounterparty(
        line("Invoice", "pi2", "purchase-invoice:pol1"),
        documents,
        partyNames
      )
    ).toEqual({
      party: "Other Metals",
      invoiceNumber: "PI000008",
      supplierInvoiceNumber: null,
      purchaseOrderNumber: "PO000031"
    });
  });
});

describe("accountClassMatchesIncomeBalance", () => {
  it.each([
    ["Asset", "Balance Sheet", true],
    ["Liability", "Balance Sheet", true],
    ["Equity", "Balance Sheet", true],
    ["Revenue", "Income Statement", true],
    ["Expense", "Income Statement", true],
    ["Asset", "Income Statement", false],
    ["Equity", "Income Statement", false],
    ["Revenue", "Balance Sheet", false],
    ["Expense", "Balance Sheet", false]
  ] as const)("%s on the %s is %s", (accountClass, incomeBalance, expected) => {
    expect(
      accountClassMatchesIncomeBalance({ class: accountClass, incomeBalance })
    ).toBe(expected);
  });
});

describe("posting account type", () => {
  it("only permits cash flow overrides on balance sheet posting accounts", () => {
    const account = {
      name: "Restricted cash",
      class: "Asset",
      incomeBalance: "Balance Sheet",
      consolidatedRate: "Current",
      accountType: "Bank"
    };
    expect(accountValidator.parse(account).cashFlowCategory).toBeUndefined();
    expect(
      accountValidator.parse({ ...account, cashFlowCategory: "" })
        .cashFlowCategory
    ).toBeNull();
    const override = { ...account, cashFlowCategory: "Investing" };
    expect(accountValidator.parse(override).cashFlowCategory).toBe("Investing");
    expect(
      accountValidator.safeParse({ ...override, isGroup: "on" }).success
    ).toBe(false);
  });

  // Switching parents can leave the previous group's type in a form submission.
  it.each([
    ["Accounts Payable", false],
    ["Accumulated Depreciation", true]
  ] as const)("%s is a valid Asset type: %s", (accountType, expected) => {
    const result = accountValidator.safeParse({
      name: "Equipment reserve",
      number: "0010-RES",
      class: "Asset",
      incomeBalance: "Balance Sheet",
      consolidatedRate: "Current",
      accountType
    });
    expect(result.success).toBe(expected);
  });
});

describe("reversalDateRefusal", () => {
  const dates = { originalDate: "2026-11-19", today: "2026-12-01" };

  it.each(["2026-11-19", "2026-12-01", "2026-12-31"])("allows %s", (date) =>
    expect(reversalDateRefusal(date, dates)).toBeNull()
  );

  it.each([
    [
      "2026-11-18",
      "The reversal date cannot be before the entry's posting date (2026-11-19)."
    ],
    ["2027-01-01", "The reversal date cannot be after 2026-12-31."]
  ])("refuses %s: %s", (date, refusal) =>
    expect(reversalDateRefusal(date, dates)).toEqual(refusal)
  );

  it("allows the end of the entry's own month when the entry is dated after today", () => {
    const future = { originalDate: "2027-01-10", today: "2026-12-01" };
    expect(reversalDateRefusal("2027-01-31", future)).toBeNull();
    expect(reversalDateRefusal("2027-02-01", future)).toEqual(
      "The reversal date cannot be after 2027-01-31."
    );
  });
});

describe("priorFiscalYearEndDate", () => {
  it.each([
    ["2026-03-31", 1, "2025-12-31"],
    ["2025-12-31", 1, "2024-12-31"],
    ["2026-03-31", 4, "2025-03-31"],
    ["2026-04-01", 4, "2026-03-31"],
    ["2024-03-01", 3, "2024-02-29"]
  ])(
    "resolves %s with fiscal start month %d to %s",
    (date, fiscalStartMonth, expected) => {
      expect(priorFiscalYearEndDate(date, fiscalStartMonth)).toBe(expected);
    }
  );
});

describe("closeBalanceSheetPriorFiscalYears", () => {
  // Multi-year chart with an intermediate Equity subgroup (`reserves`) and IS
  // groups (`revenue-group`, `expense-group`). FY2025 earned 1000 sales - 600
  // rent = 400 profit; FY2026 YTD earned 300 sales - 200 rent = 100 profit.
  // Capital is 1000, Cash is 1500.
  const makeChart = (): BalanceSheetCloseAccount[] => [
    {
      id: "bs-root",
      parentId: null,
      class: "Asset",
      incomeBalance: "Balance Sheet",
      isGroup: true,
      isSystem: true,
      balanceAtDate: 0,
      netChange: 0
    },
    {
      id: "assets",
      parentId: "bs-root",
      class: "Asset",
      incomeBalance: "Balance Sheet",
      isGroup: true,
      balanceAtDate: 1500,
      netChange: 100
    },
    {
      id: "cash",
      parentId: "assets",
      class: "Asset",
      incomeBalance: "Balance Sheet",
      isGroup: false,
      balanceAtDate: 1500,
      netChange: 100
    },
    {
      id: "equity",
      parentId: "bs-root",
      class: "Equity",
      incomeBalance: "Balance Sheet",
      isGroup: true,
      balanceAtDate: 1000,
      netChange: 0
    },
    {
      id: "capital",
      parentId: "equity",
      class: "Equity",
      incomeBalance: "Balance Sheet",
      isGroup: false,
      balanceAtDate: 1000,
      netChange: 0
    },
    {
      id: "reserves",
      parentId: "equity",
      class: "Equity",
      incomeBalance: "Balance Sheet",
      isGroup: true,
      balanceAtDate: 0,
      netChange: 0
    },
    {
      id: "retained-earnings",
      parentId: "reserves",
      class: "Equity",
      incomeBalance: "Balance Sheet",
      isGroup: false,
      balanceAtDate: 0,
      netChange: 0
    },
    {
      id: "is-root",
      parentId: null,
      class: "Revenue",
      incomeBalance: "Income Statement",
      isGroup: true,
      isSystem: true,
      balanceAtDate: 500,
      netChange: 100
    },
    {
      id: "revenue-group",
      parentId: "is-root",
      class: "Revenue",
      incomeBalance: "Income Statement",
      isGroup: true,
      balanceAtDate: 1300,
      netChange: 300
    },
    {
      id: "sales",
      parentId: "revenue-group",
      class: "Revenue",
      incomeBalance: "Income Statement",
      isGroup: false,
      balanceAtDate: 1300,
      netChange: 300
    },
    {
      id: "expense-group",
      parentId: "is-root",
      class: "Expense",
      incomeBalance: "Income Statement",
      isGroup: true,
      balanceAtDate: 800,
      netChange: 200
    },
    {
      id: "rent",
      parentId: "expense-group",
      class: "Expense",
      incomeBalance: "Income Statement",
      isGroup: false,
      balanceAtDate: 800,
      netChange: 200
    }
  ];

  it("rolls prior-FY net income into Retained Earnings and its Equity ancestors while preserving netChange", () => {
    const input = makeChart();
    const snapshot = structuredClone(input);
    const closed = closeBalanceSheetPriorFiscalYears(input, {
      retainedEarningsAccountId: "retained-earnings",
      closedAtEnd: { sales: 1000, rent: 600, cash: 1400 }
    });
    const byId = Object.fromEntries(closed!.map((row) => [row.id, row]));

    expect(input).toEqual(snapshot);
    expect(byId["retained-earnings"]?.balanceAtDate).toBe(400);
    expect(byId["reserves"]?.balanceAtDate).toBe(400);
    expect(byId["equity"]?.balanceAtDate).toBe(1400);
    expect(byId["sales"]).toMatchObject({ balanceAtDate: 300, netChange: 300 });
    expect(byId["revenue-group"]).toMatchObject({
      balanceAtDate: 300,
      netChange: 300
    });
    expect(byId["rent"]).toMatchObject({ balanceAtDate: 200, netChange: 200 });
    expect(byId["expense-group"]).toMatchObject({
      balanceAtDate: 200,
      netChange: 200
    });

    // Current-FYTD Net Income (300 - 200 = 100) + closed Equity (1400) === Assets (1500)
    const currentFyNetIncome =
      (byId["sales"]?.balanceAtDate ?? 0) - (byId["rent"]?.balanceAtDate ?? 0);
    expect(currentFyNetIncome).toBe(100);
    expect((byId["equity"]?.balanceAtDate ?? 0) + currentFyNetIncome).toBe(
      byId["assets"]?.balanceAtDate
    );
  });

  it("handles a prior-FY net loss by decreasing Retained Earnings and Equity", () => {
    const closed = closeBalanceSheetPriorFiscalYears(makeChart(), {
      retainedEarningsAccountId: "retained-earnings",
      closedAtEnd: { sales: 200, rent: 550 }
    });
    const byId = Object.fromEntries(closed!.map((row) => [row.id, row]));
    expect(byId["retained-earnings"]?.balanceAtDate).toBe(-350);
    expect(byId["reserves"]?.balanceAtDate).toBe(-350);
    expect(byId["equity"]?.balanceAtDate).toBe(650);
  });

  it.each([
    ["missing target", undefined, {}],
    ["inactive target", "retained-earnings", { active: false }],
    ["group target", "reserves", {}],
    [
      "non-equity target",
      "retained-earnings",
      { class: "Liability", incomeBalance: "Balance Sheet" }
    ],
    [
      "income-statement target",
      "retained-earnings",
      { class: "Equity", incomeBalance: "Income Statement" }
    ]
  ])(
    "refuses to classify prior profit as current earnings for %s",
    (_label, targetId, patch) => {
      const input = makeChart().map((row) =>
        row.id === "retained-earnings" ? { ...row, ...patch } : row
      );
      expect(
        closeBalanceSheetPriorFiscalYears(input, {
          retainedEarningsAccountId: targetId,
          closedAtEnd: { sales: 1000, rent: 600 }
        })
      ).toBeNull();
    }
  );

  it("needs no equity default before any income has accrued", () => {
    const accounts = makeChart();
    expect(
      closeBalanceSheetPriorFiscalYears(accounts, {
        retainedEarningsAccountId: null,
        closedAtEnd: { cash: 125 }
      })
    ).toBe(accounts);
  });
});

describe("closeBalanceSheetSeriesPriorFiscalYears", () => {
  it("closes each period column against its own prior fiscal year end across multi-year and April fiscal boundaries", () => {
    // April fiscal start:
    // - 2025-03 (end of FY2024): prior FY ended 2024-03-31 (sales 500, rent 300 => +200)
    // - 2026-03 (end of FY2025): prior FY ended 2025-03-31 (sales 1500, rent 900 => +600)
    // - 2026-04 (month 1 of FY2026): prior FY ended 2026-03-31 (sales 2700, rent 1700 => +1000)
    const keys = ["2025-03", "2026-03", "2026-04"];
    const series: BalanceSheetSeriesCloseAccount[] = [
      {
        id: "bs-root",
        parentId: null,
        class: "Asset",
        incomeBalance: "Balance Sheet",
        isGroup: true,
        isSystem: true,
        periods: {
          "2025-03": { balanceAtDate: 0, netChange: 0 },
          "2026-03": { balanceAtDate: 0, netChange: 0 },
          "2026-04": { balanceAtDate: 0, netChange: 0 }
        }
      },
      {
        id: "assets",
        parentId: "bs-root",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        isGroup: true,
        periods: {
          "2025-03": { balanceAtDate: 1600, netChange: 400 },
          "2026-03": { balanceAtDate: 2000, netChange: 400 },
          "2026-04": { balanceAtDate: 2150, netChange: 150 }
        }
      },
      {
        id: "equity",
        parentId: "bs-root",
        class: "Equity",
        incomeBalance: "Balance Sheet",
        isGroup: true,
        periods: {
          "2025-03": { balanceAtDate: 1000, netChange: 0 },
          "2026-03": { balanceAtDate: 1000, netChange: 0 },
          "2026-04": { balanceAtDate: 1000, netChange: 0 }
        }
      },
      {
        id: "retained-earnings",
        parentId: "equity",
        class: "Equity",
        incomeBalance: "Balance Sheet",
        isGroup: false,
        periods: {
          "2025-03": { balanceAtDate: 0, netChange: 0 },
          "2026-03": { balanceAtDate: 0, netChange: 0 },
          "2026-04": { balanceAtDate: 0, netChange: 0 }
        }
      },
      {
        id: "is-root",
        parentId: null,
        class: "Revenue",
        incomeBalance: "Income Statement",
        isGroup: true,
        isSystem: true,
        periods: {
          "2025-03": { balanceAtDate: 600, netChange: 400 },
          "2026-03": { balanceAtDate: 1000, netChange: 400 },
          "2026-04": { balanceAtDate: 1150, netChange: 150 }
        }
      },
      {
        id: "sales",
        parentId: "is-root",
        class: "Revenue",
        incomeBalance: "Income Statement",
        isGroup: false,
        periods: {
          "2025-03": { balanceAtDate: 1500, netChange: 1000 },
          "2026-03": { balanceAtDate: 2700, netChange: 1200 },
          "2026-04": { balanceAtDate: 2950, netChange: 250 }
        }
      },
      {
        id: "rent",
        parentId: "is-root",
        class: "Expense",
        incomeBalance: "Income Statement",
        isGroup: false,
        periods: {
          "2025-03": { balanceAtDate: 900, netChange: 600 },
          "2026-03": { balanceAtDate: 1700, netChange: 800 },
          "2026-04": { balanceAtDate: 1800, netChange: 100 }
        }
      }
    ];

    const closed = closeBalanceSheetSeriesPriorFiscalYears(series, {
      includeLedgerClose: true,
      bucketKeys: keys,
      retainedEarningsAccountId: "retained-earnings",
      closedByBucketKey: {
        "2025-03": { sales: 500, rent: 300 },
        "2026-03": { sales: 1500, rent: 900 },
        "2026-04": { sales: 2700, rent: 1700 }
      }
    });
    const byId = Object.fromEntries(closed!.map((row) => [row.id, row]));

    // Retained Earnings absorbs strictly prior fiscal years per column
    expect(byId["retained-earnings"]?.periods).toEqual({
      "2025-03": { balanceAtDate: 200, netChange: 0, yearEndClose: 200 },
      "2026-03": { balanceAtDate: 600, netChange: 0, yearEndClose: 600 },
      "2026-04": { balanceAtDate: 1000, netChange: 0, yearEndClose: 1000 }
    });

    // Income statement accounts hold strictly current-FYTD balanceAtDate,
    // while netChange stays untouched for Income Statement reports.
    expect(byId["sales"]?.periods).toEqual({
      "2025-03": { balanceAtDate: 1000, netChange: 1000 },
      "2026-03": { balanceAtDate: 1200, netChange: 1200 },
      "2026-04": { balanceAtDate: 250, netChange: 250 }
    });
    expect(byId["rent"]?.periods).toEqual({
      "2025-03": { balanceAtDate: 600, netChange: 600 },
      "2026-03": { balanceAtDate: 800, netChange: 800 },
      "2026-04": { balanceAtDate: 100, netChange: 100 }
    });

    // Every column balances: Assets === Equity + Current-FYTD Net Income
    for (const key of keys) {
      const currentFyNetIncome =
        (byId["sales"]?.periods[key]?.balanceAtDate ?? 0) -
        (byId["rent"]?.periods[key]?.balanceAtDate ?? 0);
      expect(
        (byId["equity"]?.periods[key]?.balanceAtDate ?? 0) + currentFyNetIncome
      ).toBe(byId["assets"]?.periods[key]?.balanceAtDate);
    }
  });
});
