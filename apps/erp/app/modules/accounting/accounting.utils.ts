// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { journalReference, type Database } from "@carbon/database";
import type { PageGate } from "@carbon/database/access";
import { Permissions } from "@carbon/database/access";
import {
  ACCOUNT_DEFAULT_COLUMNS,
  ACCOUNT_TYPES,
  type AccountImportContext,
  type AccountType,
  accountNumberKey,
  assetClassKey,
  assetClassLabel,
  type ChartImportRow,
  classOfAccountType,
  type DefaultImportRow,
  FIXED_ASSET_CLASS_COLUMNS,
  ROLE_NAMES,
  requiredRoles
} from "@carbon/database/account-import";
import { toBaseAmount } from "@carbon/database/accounting-currency";
import { dayBeforeCutover } from "@carbon/database/accounting-cutover";
import { CASH_FLOW_CATEGORIES } from "@carbon/database/cash-flow";
import {
  debitSigned,
  isAccountClass,
  type AccountClass
} from "@carbon/database/ledger";
import {
  applyRate,
  equals,
  round,
  sumDecimals
} from "@carbon/database/precision";
import {
  allocateSalesHeaderShipping,
  roundSalesPostingAmounts,
  type SalesPostingAmountsInput
} from "@carbon/database/sales-posting-amounts";
import {
  chargedTaxPercent,
  effectiveComponents,
  effectiveTaxPercent,
  type TaxCodeInput,
  type TaxComponentInput
} from "@carbon/database/tax-components";
import { parseCsvLines, type CsvLine } from "@carbon/files/csv";
import {
  defaultReportRange,
  fiscalYearAndPeriodFor,
  fiscalYearStartFor,
  type PeriodPostingSource,
  toStoredAmount
} from "@carbon/utils/accounting";
import { indexBy } from "@carbon/utils/arrays";
import {
  CalendarDate,
  endOfMonth,
  parseDate,
  startOfMonth,
  today
} from "@internationalized/date";
import { z } from "zod";
import {
  journalLinesReadGate,
  type macrsConventions,
  type macrsPropertyClasses
} from "~/modules/accounting/accounting.models";
import type { PeriodCell } from "./types";

/**
 * Display figures for one depreciation-run line: the accumulated depreciation
 * *before* this line's month and the net book value *after* it.
 *
 * `accumulatedDepreciation` is the asset's live value. On a Draft run that is
 * the pre-run balance; once the run is Posted, `postDepreciationRun` has already
 * folded every line of the asset in this run (`runAmount`) into it. A run holds
 * one line per asset per month, so a later month starts from the earlier
 * months' amounts (`earlierAmount`). Either way the row arithmetic holds:
 * `cost − accumulatedBefore − amount = nbvAfter`.
 */
export function depreciationRunLineDisplay(args: {
  acquisitionCost: number;
  accumulatedDepreciation: number;
  amount: number;
  isPosted: boolean;
  /** This asset's amounts in this run for months before this line's. */
  earlierAmount?: number;
  /** This asset's amounts in this run across all its months. */
  runAmount?: number;
}): { accumulatedDepreciationBefore: number; netBookValueAfter: number } {
  const {
    acquisitionCost,
    accumulatedDepreciation,
    amount,
    isPosted,
    earlierAmount = 0,
    runAmount = amount
  } = args;
  const accumulatedDepreciationBefore =
    accumulatedDepreciation - (isPosted ? runAmount : 0) + earlierAmount;
  const netBookValueAfter =
    acquisitionCost - accumulatedDepreciationBefore - amount;
  return { accumulatedDepreciationBefore, netBookValueAfter };
}

export type AcquisitionLineRole =
  | "asset"
  | "accumulatedDepreciation"
  | "offset";

export type AcquisitionLine = {
  role: AcquisitionLineRole;
  description: string;
  /** Signed stored amount (debit > 0, credit < 0), ready for `journalLine.amount`. */
  amount: number;
};

/**
 * GL lines for bringing a fixed asset onto the books at registration.
 *
 * Normal case (no prior depreciation) — two lines:
 *   Dr  assetAccountId    acquisitionCost   (capitalize at gross cost)
 *       Cr  offsetAccountId   acquisitionCost   (owner equity)
 *
 * Mid-life capitalization (`accumulatedDepreciation > 0`) — three lines, so the
 * GL asset/contra balances match the subledger's net book value instead of
 * overstating the asset at gross with the subledger starting at NBV:
 *   Dr  assetAccountId                     acquisitionCost           (gross cost)
 *       Cr  accumulatedDepreciationAccountId   accumulatedDepreciation   (opening contra)
 *       Cr  offsetAccountId                    nbv (= cost − accum dep)  (owner equity)
 *
 * Debits (cost) always equal credits (accum dep + nbv), so the entry balances.
 */
export function acquisitionLines(
  acquisitionCost: number,
  accumulatedDepreciation = 0
): AcquisitionLine[] {
  // Accumulated depreciation can never exceed gross cost — that would imply a
  // negative net book value and produce an unbalanced/absurd entry. Reject it
  // before building any lines.
  if (accumulatedDepreciation > acquisitionCost) {
    throw new Error(
      "Accumulated depreciation cannot exceed the acquisition cost"
    );
  }

  const nbv = acquisitionCost - accumulatedDepreciation;
  const lines: AcquisitionLine[] = [
    {
      role: "asset",
      description: "Capitalize fixed asset at cost",
      amount: toStoredAmount(acquisitionCost, 0, "Asset")
    }
  ];
  if (accumulatedDepreciation > 0) {
    lines.push({
      role: "accumulatedDepreciation",
      description: "Opening accumulated depreciation",
      amount: toStoredAmount(0, accumulatedDepreciation, "Asset")
    });
  }
  lines.push({
    role: "offset",
    description: "Direct asset registration (owner equity)",
    amount: toStoredAmount(0, nbv, "Equity")
  });
  return lines;
}

export type MacrsPropertyClass = (typeof macrsPropertyClasses)[number];
export type MacrsConvention = (typeof macrsConventions)[number];

// IRS Revenue Procedure 87-57, Table 1 (GDS, Half-Year Convention)
const MACRS_HALF_YEAR: Record<string, number[]> = {
  "3": [33.33, 44.45, 14.81, 7.41],
  "5": [20.0, 32.0, 19.2, 11.52, 11.52, 5.76],
  "7": [14.29, 24.49, 17.49, 12.49, 8.93, 8.92, 8.93, 4.46],
  "10": [10.0, 18.0, 14.4, 11.52, 9.22, 7.37, 6.55, 6.55, 6.56, 6.55, 3.28],
  "15": [
    5.0, 9.5, 8.55, 7.7, 6.93, 6.23, 5.9, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91, 5.9,
    5.91, 2.95
  ],
  "20": [
    3.75, 7.219, 6.677, 6.177, 5.713, 5.285, 4.888, 4.522, 4.462, 4.461, 4.462,
    4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 2.231
  ]
};

// IRS Tables 2-5 (GDS, Mid-Quarter Convention)
const MACRS_MID_QUARTER: Record<string, Record<number, number[]>> = {
  "3": {
    1: [58.33, 27.78, 12.35, 1.54],
    2: [41.67, 38.89, 14.14, 5.3],
    3: [25.0, 50.0, 16.67, 8.33],
    4: [8.33, 61.11, 20.37, 10.19]
  },
  "5": {
    1: [35.0, 26.0, 15.6, 11.01, 11.01, 1.38],
    2: [25.0, 30.0, 18.0, 11.37, 11.37, 4.26],
    3: [15.0, 34.0, 20.4, 12.24, 11.3, 7.06],
    4: [5.0, 38.0, 22.8, 13.68, 10.94, 9.58]
  },
  "7": {
    1: [25.0, 21.43, 15.31, 10.93, 8.75, 8.74, 8.75, 1.09],
    2: [17.85, 23.47, 16.76, 11.97, 8.87, 8.87, 8.87, 3.34],
    3: [10.71, 25.51, 18.22, 13.02, 9.3, 8.85, 8.86, 5.53],
    4: [3.57, 27.55, 19.68, 14.06, 10.04, 8.73, 8.73, 7.64]
  },
  "10": {
    1: [17.5, 16.5, 13.2, 10.56, 8.45, 6.76, 6.55, 6.55, 6.56, 6.55, 0.82],
    2: [12.5, 17.5, 14.0, 11.2, 8.96, 7.17, 6.55, 6.55, 6.56, 6.55, 2.46],
    3: [7.5, 18.5, 14.8, 11.84, 9.47, 7.58, 6.55, 6.55, 6.56, 6.55, 4.1],
    4: [2.5, 19.5, 15.6, 12.48, 9.98, 7.99, 6.55, 6.55, 6.56, 6.55, 5.74]
  },
  "15": {
    1: [
      8.75, 9.13, 8.21, 7.39, 6.65, 5.99, 5.9, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91,
      5.9, 5.91, 0.74
    ],
    2: [
      6.25, 9.38, 8.44, 7.59, 6.83, 6.15, 5.9, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91,
      5.9, 5.91, 2.21
    ],
    3: [
      3.75, 9.63, 8.66, 7.8, 7.02, 6.31, 5.9, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91,
      5.9, 5.91, 3.69
    ],
    4: [
      1.25, 9.88, 8.89, 8.0, 7.2, 6.48, 5.9, 5.9, 5.91, 5.9, 5.91, 5.9, 5.91,
      5.9, 5.91, 5.17
    ]
  },
  "20": {
    1: [
      6.563, 7.0, 6.482, 5.996, 5.546, 5.13, 4.746, 4.459, 4.459, 4.459, 4.459,
      4.46, 4.459, 4.46, 4.459, 4.46, 4.459, 4.46, 4.459, 4.46, 0.557
    ],
    2: [
      4.688, 7.148, 6.612, 6.116, 5.658, 5.233, 4.841, 4.478, 4.463, 4.463,
      4.463, 4.463, 4.463, 4.463, 4.463, 4.462, 4.463, 4.462, 4.463, 4.462,
      1.673
    ],
    3: [
      2.813, 7.289, 6.742, 6.237, 5.769, 5.336, 4.936, 4.566, 4.46, 4.46, 4.46,
      4.461, 4.46, 4.461, 4.46, 4.461, 4.46, 4.461, 4.46, 4.461, 2.788
    ],
    4: [
      0.938, 7.43, 6.872, 6.357, 5.88, 5.439, 5.031, 4.654, 4.458, 4.458, 4.458,
      4.458, 4.458, 4.458, 4.458, 4.458, 4.458, 4.458, 4.459, 4.458, 3.901
    ]
  }
};

export function getMacrsPercentage(
  propertyClass: MacrsPropertyClass,
  yearInService: number,
  convention: MacrsConvention,
  quarterPlacedInService?: number
): number | null {
  if (propertyClass === "27.5" || propertyClass === "39") {
    return null;
  }

  const yearIndex = yearInService - 1;

  if (convention === "Half-Year") {
    const table = MACRS_HALF_YEAR[propertyClass];
    if (!table || yearIndex >= table.length) return 0;
    return table[yearIndex];
  }

  const quarter = quarterPlacedInService ?? 1;
  const classTable = MACRS_MID_QUARTER[propertyClass];
  if (!classTable) return 0;
  const table = classTable[quarter];
  if (!table || yearIndex >= table.length) return 0;
  return table[yearIndex];
}

const QUARTER_OF_MONTH = [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4];

export function calculateMacrsDepreciation(args: {
  adjustedBasis: number;
  propertyClass: MacrsPropertyClass;
  convention: MacrsConvention;
  depreciationStartDate: string;
  periodEnd: string;
  lastPostedPeriodEnd: string | null;
  accumulatedTaxDepreciation: number;
  bonusAmount: number;
  /** Settlement decimals from currency.decimalPlaces — data, never a literal. */
  decimalPlaces: number;
}): number {
  const {
    adjustedBasis,
    propertyClass,
    convention,
    depreciationStartDate,
    periodEnd,
    lastPostedPeriodEnd,
    decimalPlaces,
    accumulatedTaxDepreciation,
    bonusAmount
  } = args;

  if (adjustedBasis <= 0) return 0;

  const startDate = toCalendarDate(depreciationStartDate);
  const periodEndDate = toCalendarDate(periodEnd);
  const fromDate = lastPostedPeriodEnd
    ? toCalendarDate(lastPostedPeriodEnd)
    : startDate;

  // 27.5 and 39-year property: straight-line with mid-month convention
  if (propertyClass === "27.5" || propertyClass === "39") {
    const lifeMonths = propertyClass === "27.5" ? 27.5 * 12 : 39 * 12;
    const monthlyAmount = adjustedBasis / lifeMonths;
    const monthsElapsed =
      (periodEndDate.year - fromDate.year) * 12 +
      (periodEndDate.month - fromDate.month);
    const months = lastPostedPeriodEnd ? monthsElapsed : monthsElapsed + 0.5;
    const amount = monthlyAmount * Math.max(0, months);
    const remaining =
      adjustedBasis - (accumulatedTaxDepreciation - bonusAmount);
    return Math.min(round(amount, decimalPlaces), Math.max(0, remaining));
  }

  // Table-based MACRS: compute cumulative depreciation through periodEnd,
  // then subtract what has already been taken (accumulatedTaxDepreciation - bonusAmount).
  // MACRS years are calendar years. The IRS percentages already incorporate the
  // convention (half-year or mid-quarter), so year 1 = the full first calendar year amount.
  // Year 1 is spread across months from placed-in-service through Dec 31.
  // Subsequent years are spread evenly across 12 calendar months.
  // Calendar quarter of the month placed in service (1–4).
  const quarterPlaced = QUARTER_OF_MONTH[startDate.month - 1];
  const startYear = startDate.year;
  const periodEndYear = periodEndDate.year;
  const lastYearToCalc = periodEndYear - startYear + 1;
  const startMonth = startDate.month - 1; // 0-based

  let cumulativeThrough = 0;

  for (let year = 1; year <= lastYearToCalc; year++) {
    const pct = getMacrsPercentage(
      propertyClass,
      year,
      convention,
      quarterPlaced
    );
    if (pct === null || pct === 0) continue;

    const annualAmount = adjustedBasis * (pct / 100);
    const totalMonthsInYear = year === 1 ? 12 - startMonth : 12;
    const monthlyAmount = annualAmount / totalMonthsInYear;

    if (year < lastYearToCalc) {
      cumulativeThrough += annualAmount;
    } else {
      // Count months from the start of this MACRS year through periodEnd
      const yearStartMonth = year === 1 ? startMonth : 0;
      const calendarYear = startYear + year - 1;
      const periodEndMonth =
        periodEndDate.year === calendarYear ? periodEndDate.month - 1 : 11;

      const monthsElapsed = periodEndMonth - yearStartMonth + 1;
      cumulativeThrough +=
        monthlyAmount * Math.min(monthsElapsed, totalMonthsInYear);
    }
  }

  const alreadyTaken = accumulatedTaxDepreciation - bonusAmount;
  const periodAmount = cumulativeThrough - Math.max(0, alreadyTaken);
  const remaining = adjustedBasis - Math.max(0, alreadyTaken);
  return Math.min(
    round(Math.max(0, periodAmount), decimalPlaces),
    Math.max(0, remaining)
  );
}

export type DepreciationLine = {
  fixedAssetId: string;
  /** The month end this line depreciates; it posts in that month's period. */
  periodEnd: string;
  amount: number;
  taxAmount: number | null;
};

/** The usage map key for one asset in one month. */
export function usageKey(fixedAssetId: string, monthEnd: string): string {
  return `${fixedAssetId}|${monthEnd}`;
}

/**
 * Whether a Draft depreciation run's stored lines are exactly what the period
 * should post now — same assets, same book and tax amounts. A Draft is
 * computed once; an asset disposed, added or re-valued since makes it stale.
 */
export function depreciationRunLinesMatch(
  stored: Array<{
    fixedAssetId: string;
    periodEnd: string;
    amount: number | string;
    taxAmount: number | string | null;
  }>,
  computed: DepreciationLine[]
): boolean {
  if (stored.length !== computed.length) return false;
  const byMonth = new Map(
    stored.map((line) => [usageKey(line.fixedAssetId, line.periodEnd), line])
  );
  if (byMonth.size !== stored.length) return false;
  return computed.every((line) => {
    const match = byMonth.get(usageKey(line.fixedAssetId, line.periodEnd));
    if (!match || !equals(Number(match.amount), line.amount)) return false;
    if (match.taxAmount === null || line.taxAmount === null) {
      return match.taxAmount === null && line.taxAmount === null;
    }
    return equals(Number(match.taxAmount), line.taxAmount);
  });
}

/** A `YYYY-MM-DD` (or ISO timestamp) as a calendar day — no timezone, so
 *  Jan 1 is Jan 1 on every server. */
function toCalendarDate(date: string): CalendarDate {
  return parseDate(date.slice(0, 10));
}

export function getMonthsBetween(
  start: CalendarDate,
  end: CalendarDate
): number {
  const years = end.year - start.year;
  const months = end.month - start.month;
  let total = years * 12 + months;
  if (end.day >= start.day) total += 1;
  return Math.max(0, total);
}

export function getMonthsElapsed(
  start: CalendarDate,
  end: CalendarDate
): number {
  const years = end.year - start.year;
  const months = end.month - start.month;
  return Math.max(0, years * 12 + months);
}

/** The first day of the month after `dateStr`. Taking the month start first
 *  keeps Aug 31 from overflowing a 30-day September into October. */
export function addOneMonth(dateStr: string): CalendarDate {
  return startOfMonth(toCalendarDate(dateStr)).add({ months: 1 });
}

/**
 * The month end after `lastPeriodEnd`; with no prior run, the end of the
 * current month of `todayIso` (a `YYYY-MM-DD` business date, default UTC
 * today). Depreciation runs for the month in progress, so its first run is
 * this month.
 */
export function getNextPeriodEnd(
  lastPeriodEnd: string | null,
  todayIso?: string
): string {
  const base = lastPeriodEnd
    ? parseDate(lastPeriodEnd).add({ months: 1 })
    : todayIso
      ? parseDate(todayIso)
      : today("UTC");
  return endOfMonth(base).toString();
}

/**
 * The month end after `lastPeriodEnd`; with no prior run, the end of the
 * month BEFORE `todayIso`. Revenue is recognized for a month once it has
 * closed (the monthly proposal job runs on the 1st for the prior month), so a
 * first run proposed in November is for October. Defaulting to the current
 * month would sweep the current month's rows into the same run a month early.
 */
export function getNextRevenueRecognitionPeriodEnd(
  lastPeriodEnd: string | null,
  todayIso: string
): string {
  const base = lastPeriodEnd
    ? parseDate(lastPeriodEnd).add({ months: 1 })
    : parseDate(todayIso).subtract({ months: 1 });
  const next = endOfMonth(base).toString();
  // A month that has not started cannot run (isFutureRunPeriod). After a run
  // for the current month, stay on it: a period can take more than one run.
  const currentMonthEnd = endOfMonth(parseDate(todayIso)).toString();
  return next > currentMonthEnd ? currentMonthEnd : next;
}

/**
 * Whether a period run ends after the company's current month. A run may
 * cover the current month (a close can start before the month ends) or an
 * earlier one, never a month that has not started — that recognizes revenue
 * or depreciation early.
 */
export function isFutureRunPeriod(
  periodEnd: string,
  companyToday: string
): boolean {
  return periodEnd > endOfMonth(parseDate(companyToday)).toString();
}

/** Why `accountId` cannot move under `parentId` in this chart, or null. */
export function accountMoveRefusal(
  accounts: { id: string; parentId: string | null; isGroup: boolean }[],
  accountId: string,
  parentId: string
): string | null {
  const parent = accounts.find((account) => account.id === parentId);
  if (!parent?.isGroup) return "Choose a group account to move it under";
  const parentOf = new Map(accounts.map((a) => [a.id, a.parentId]));
  // Walk up from the new parent: meeting the account means a cycle.
  for (let id: string | null = parentId; id; id = parentOf.get(id) ?? null) {
    if (id === accountId) {
      return "An account cannot move under itself or one of its own accounts";
    }
  }
  return null;
}

/** The last day of the month a `YYYY-MM-DD` (or ISO timestamp) falls in. */
export function monthEndOf(date: string): string {
  return endOfMonth(parseDate(date.slice(0, 10))).toString();
}

/**
 * The posting date for each month a run covers: the month's own end, so a
 * catch-up run puts each month in its own period — or the run's `periodEnd`
 * when the month's period is Closed and can no longer take a posting.
 */
export function runPostingTargets(args: {
  months: string[];
  runPeriodEnd: string;
  closedMonths: Set<string>;
}): Map<string, string> {
  return new Map(
    args.months.map((month) => [
      month,
      args.closedMonths.has(month) ? args.runPeriodEnd : month
    ])
  );
}

/**
 * Straight Line on a remaining-life basis: each month takes the remaining
 * depreciable amount over the months left in the useful life, so a cost
 * added after the asset went into service (a capital project's late cost)
 * spreads over the rest of its life. With no addition it gives the same
 * monthly amount as `depreciableBase / life`. `monthsElapsed` counts the
 * months from the start month to the period's last month.
 */
function remainingLifeStraightLine(args: {
  remainingDepreciable: number;
  usefulLifeMonths: number;
  monthsElapsed: number;
  monthsToDepreciate: number;
}): number {
  let total = 0;
  let remaining = args.remainingDepreciable;
  for (let i = 0; i < args.monthsToDepreciate; i++) {
    // The window's months run up to the period's month; month i of it has
    // this many months of life left, itself included.
    const remainingMonths = Math.max(
      1,
      args.usefulLifeMonths -
        args.monthsElapsed +
        args.monthsToDepreciate -
        1 -
        i
    );
    const monthly = remaining / remainingMonths;
    total += monthly;
    remaining -= monthly;
  }
  return total;
}

/**
 * The day an asset went into service, from which it depreciates, or null
 * while it is not in service: bought or under construction, on the books at
 * cost, and not yet depreciating.
 */
export function fixedAssetInServiceDate(asset: {
  depreciationStartDate: string | null;
}): string | null {
  return asset.depreciationStartDate;
}

export function calculateDepreciation(
  asset: {
    acquisitionCost: number;
    accumulatedDepreciation: number;
    residualValuePercent: number;
    depreciationMethod: string;
    usefulLifeMonths: number;
    depreciationStartDate: string | null;
    acquisitionDate: string | null;
    assetLifetimeUsage: number | null;
    /**
     * Straight Line on the remaining life: set for an asset with a cost added
     * after it went into service. Every other asset keeps the plain
     * `depreciableBase / life` schedule, unchanged.
     */
    remainingLifeBasis?: boolean;
  },
  periodEnd: string,
  lastPostedPeriodEnd: string | null,
  /** Settlement decimals from currency.decimalPlaces — data, never a literal. */
  decimalPlaces: number,
  usageLog?: { unitsProduced: number }
): number {
  const cost = Number(asset.acquisitionCost);
  const residualValue = cost * (Number(asset.residualValuePercent) / 100);
  const depreciableBase = cost - residualValue;
  const accumulated = Number(asset.accumulatedDepreciation);
  const remainingDepreciable = depreciableBase - accumulated;

  if (remainingDepreciable <= 0) return 0;

  const inService = fixedAssetInServiceDate(asset);
  if (!inService) return 0;
  const periodEndDate = toCalendarDate(periodEnd);
  const startDate = toCalendarDate(inService);

  if (startDate.compare(periodEndDate) > 0) return 0;

  switch (asset.depreciationMethod) {
    case "Straight Line": {
      const from = lastPostedPeriodEnd
        ? addOneMonth(lastPostedPeriodEnd)
        : startDate;
      const monthsToDepreciate = getMonthsBetween(from, periodEndDate);
      if (asset.remainingLifeBasis) {
        const total = remainingLifeStraightLine({
          remainingDepreciable,
          usefulLifeMonths: asset.usefulLifeMonths,
          monthsElapsed: getMonthsElapsed(startDate, periodEndDate),
          monthsToDepreciate
        });
        return Math.min(round(total, decimalPlaces), remainingDepreciable);
      }
      const monthlyAmount = depreciableBase / asset.usefulLifeMonths;
      const amount = monthlyAmount * monthsToDepreciate;
      return Math.min(round(amount, decimalPlaces), remainingDepreciable);
    }
    case "Declining Balance": {
      const annualRate = (1 / (asset.usefulLifeMonths / 12)) * 2;
      const monthlyRate = annualRate / 12;
      const from = lastPostedPeriodEnd
        ? addOneMonth(lastPostedPeriodEnd)
        : startDate;
      const monthsToDepreciate = getMonthsBetween(from, periodEndDate);
      let totalDepr = 0;
      let nbv = cost - accumulated;
      for (let i = 0; i < monthsToDepreciate; i++) {
        const dbAmount = nbv * monthlyRate;
        const remainingMonths = Math.max(
          1,
          asset.usefulLifeMonths -
            getMonthsElapsed(startDate, periodEndDate) +
            monthsToDepreciate -
            i
        );
        const slAmount = (nbv - residualValue) / remainingMonths;
        const amount = Math.max(dbAmount, slAmount);
        const capped = Math.min(amount, nbv - residualValue);
        if (capped <= 0) break;
        totalDepr += capped;
        nbv -= capped;
      }
      return Math.min(round(totalDepr, decimalPlaces), remainingDepreciable);
    }
    case "Units of Production": {
      if (
        !usageLog ||
        !asset.assetLifetimeUsage ||
        Number(asset.assetLifetimeUsage) <= 0
      )
        return 0;
      const ratePerUnit = depreciableBase / Number(asset.assetLifetimeUsage);
      const amount = ratePerUnit * usageLog.unitsProduced;
      return Math.min(round(amount, decimalPlaces), remainingDepreciable);
    }
    default:
      return 0;
  }
}

export function calculateTaxDepreciation(
  asset: {
    acquisitionCost: number;
    accumulatedTaxDepreciation: number;
    depreciationStartDate: string | null;
    acquisitionDate: string | null;
    taxDepreciationMethod: string | null;
    taxUsefulLifeMonths: number | null;
    taxResidualValuePercent: number | null;
    macrsPropertyClass: string | null;
    macrsConvention: string | null;
    bonusDepreciationPercent: number | null;
    /** As for `calculateDepreciation`: Straight Line on the remaining life. */
    remainingLifeBasis?: boolean;
  },
  periodEnd: string,
  lastPostedPeriodEnd: string | null,
  /** Settlement decimals from currency.decimalPlaces — data, never a literal. */
  decimalPlaces: number
): number | null {
  const taxMethod = asset.taxDepreciationMethod;
  if (!taxMethod) return null;

  const cost = Number(asset.acquisitionCost);
  const accumulatedTax = Number(asset.accumulatedTaxDepreciation);
  const startDate = fixedAssetInServiceDate(asset);
  if (!startDate) return null;

  if (taxMethod === "MACRS") {
    const propertyClass = asset.macrsPropertyClass! as MacrsPropertyClass;
    const convention = (asset.macrsConvention ??
      "Half-Year") as MacrsConvention;
    const bonusPct = Number(asset.bonusDepreciationPercent ?? 0);
    const bonusAmount = cost * (bonusPct / 100);
    const adjustedBasis = cost - bonusAmount;

    let bonus = 0;
    if (accumulatedTax === 0 && bonusAmount > 0) {
      bonus = bonusAmount;
    }

    const macrsAmount = calculateMacrsDepreciation({
      adjustedBasis,
      propertyClass,
      convention,
      depreciationStartDate: startDate,
      periodEnd,
      lastPostedPeriodEnd,
      accumulatedTaxDepreciation: accumulatedTax,
      bonusAmount,
      decimalPlaces
    });

    return round(bonus + macrsAmount, decimalPlaces);
  }

  const taxLife = asset.taxUsefulLifeMonths!;
  const taxResidualPct = Number(asset.taxResidualValuePercent ?? 0);
  const residualValue = cost * (taxResidualPct / 100);
  const depreciableBase = cost - residualValue;
  const remainingDepreciable = depreciableBase - accumulatedTax;

  if (remainingDepreciable <= 0) return 0;

  const periodEndDate = toCalendarDate(periodEnd);
  const depStartDate = toCalendarDate(startDate);

  if (depStartDate.compare(periodEndDate) > 0) return 0;

  const from = lastPostedPeriodEnd
    ? addOneMonth(lastPostedPeriodEnd)
    : depStartDate;
  const monthsToDepreciate = getMonthsBetween(from, periodEndDate);

  if (taxMethod === "Straight Line") {
    if (asset.remainingLifeBasis) {
      const total = remainingLifeStraightLine({
        remainingDepreciable,
        usefulLifeMonths: taxLife,
        monthsElapsed: getMonthsElapsed(depStartDate, periodEndDate),
        monthsToDepreciate
      });
      return Math.min(round(total, decimalPlaces), remainingDepreciable);
    }
    const monthlyAmount = depreciableBase / taxLife;
    const amount = monthlyAmount * monthsToDepreciate;
    return Math.min(round(amount, decimalPlaces), remainingDepreciable);
  }

  if (taxMethod === "Declining Balance") {
    const annualRate = (1 / (taxLife / 12)) * 2;
    const monthlyRate = annualRate / 12;
    let totalDepr = 0;
    let nbv = cost - accumulatedTax;
    for (let i = 0; i < monthsToDepreciate; i++) {
      const dbAmount = nbv * monthlyRate;
      const remainingMonths = Math.max(
        1,
        taxLife -
          getMonthsElapsed(depStartDate, periodEndDate) +
          monthsToDepreciate -
          i
      );
      const slAmount = (nbv - residualValue) / remainingMonths;
      const amount = Math.max(dbAmount, slAmount);
      const capped = Math.min(amount, nbv - residualValue);
      if (capped <= 0) break;
      totalDepr += capped;
      nbv -= capped;
    }
    return Math.min(round(totalDepr, decimalPlaces), remainingDepreciable);
  }

  return null;
}

/** Cost less residual less what is already accumulated, never negative. */
function depreciableRemaining(
  asset: { acquisitionCost: number; residualValuePercent: number },
  accumulated: number,
  decimalPlaces: number
): number {
  const cost = Number(asset.acquisitionCost);
  const base = cost - cost * (Number(asset.residualValuePercent) / 100);
  return Math.max(0, round(base - accumulated, decimalPlaces));
}

/**
 * What a Straight Line asset is behind by after its cost was raised: the
 * depreciation its CURRENT cost would have accumulated from its start through
 * `through` (the last month already depreciated), less what it accumulated at
 * the old cost. Never negative — an asset ahead of schedule (an opening
 * balance at registration) is left alone.
 */
export function straightLineShortfall(args: {
  acquisitionCost: number;
  residualValuePercent: number;
  usefulLifeMonths: number;
  startDate: string;
  through: string | null;
  accumulated: number;
  /** Settlement decimals from currency.decimalPlaces — data, never a literal. */
  decimalPlaces: number;
}): number {
  if (!args.through || args.usefulLifeMonths <= 0) return 0;
  const start = toCalendarDate(args.startDate);
  const through = toCalendarDate(args.through);
  if (start.compare(through) > 0) return 0;
  const cost = Number(args.acquisitionCost);
  const depreciableBase =
    cost - cost * (Number(args.residualValuePercent) / 100);
  const expected = Math.min(
    round(
      (depreciableBase / args.usefulLifeMonths) *
        getMonthsBetween(start, through),
      args.decimalPlaces
    ),
    depreciableBase
  );
  return Math.max(0, round(expected - args.accumulated, args.decimalPlaces));
}

/**
 * One line per asset per month, from the month after `lastPostedPeriodEnd` (or
 * the asset's start month) through `periodEnd` — FAM's depreciation history
 * record. Each month is calculated on its own, with the accumulated book and
 * tax depreciation of the months before it, so a catch-up run posts each
 * month in its own period at the amount a monthly run would have posted.
 * `usageMap` holds Units of Production usage by `usageKey(asset, month)`.
 *
 * An asset whose cost was adjusted after capitalization (`costAdjusted`, a
 * posted Cost Adjustment transfer) took its earlier months at the old cost.
 * Straight Line — book, and tax when its method is Straight Line — adds that
 * shortfall to the run's first month, so the asset still ends on its original
 * schedule. Declining Balance and MACRS need nothing: both depreciate what is
 * left over the life that is left. Units of Production does not catch up.
 *
 * An asset with a capital project's late cost (`remainingLifeBasis`)
 * depreciates Straight Line on its remaining life instead, and takes no
 * catch-up.
 */
export function buildDepreciationLines(
  assets: Array<{
    id: string;
    acquisitionCost: number;
    accumulatedDepreciation: number;
    residualValuePercent: number;
    depreciationMethod: string;
    usefulLifeMonths: number;
    depreciationStartDate: string | null;
    acquisitionDate: string | null;
    assetLifetimeUsage: number | null;
    accumulatedTaxDepreciation?: number;
    taxDepreciationMethod: string | null;
    taxUsefulLifeMonths: number | null;
    taxResidualValuePercent: number | null;
    macrsPropertyClass: string | null;
    macrsConvention: string | null;
    bonusDepreciationPercent: number | null;
    /** A cost was added after the asset went into service. */
    remainingLifeBasis?: boolean;
    costAdjusted?: boolean;
  }>,
  periodEnd: string,
  lastPostedPeriodEnd: string | null,
  taxEnabled: boolean,
  usageMap: Map<string, number>,
  /** Settlement decimals from currency.decimalPlaces — data, never a literal. */
  decimalPlaces: number
): DepreciationLine[] {
  const lines: DepreciationLine[] = [];

  for (const asset of assets) {
    const start = fixedAssetInServiceDate(asset);
    if (!start) continue;
    const afterLastPosted = lastPostedPeriodEnd
      ? endOfMonth(parseDate(lastPostedPeriodEnd).add({ months: 1 }))
      : null;
    const startMonth = start ? endOfMonth(parseDate(start.slice(0, 10))) : null;
    // The later of the month after the last posted run and the asset's
    // in-service month: an asset placed in service after that run gets no
    // line (and no bonus depreciation) for the months before it.
    const firstMonth =
      afterLastPosted && startMonth
        ? afterLastPosted.compare(startMonth) >= 0
          ? afterLastPosted
          : startMonth
        : (afterLastPosted ?? startMonth ?? endOfMonth(parseDate(periodEnd)));

    let accumulated = Number(asset.accumulatedDepreciation);
    let accumulatedTax = Number(asset.accumulatedTaxDepreciation ?? 0);
    // The month before the first one, as the calculators expect it.
    let previous =
      afterLastPosted && firstMonth !== afterLastPosted
        ? endOfMonth(firstMonth.subtract({ months: 1 })).toString()
        : lastPostedPeriodEnd;

    let catchUp = 0;
    let taxCatchUp = 0;
    // A remaining-life asset already spreads all that is left over the life
    // that is left, so it takes no catch-up.
    if (asset.costAdjusted && !asset.remainingLifeBasis && start) {
      if (asset.depreciationMethod === "Straight Line") {
        catchUp = straightLineShortfall({
          acquisitionCost: Number(asset.acquisitionCost),
          residualValuePercent: Number(asset.residualValuePercent),
          usefulLifeMonths: asset.usefulLifeMonths,
          startDate: start,
          through: previous,
          accumulated,
          decimalPlaces
        });
      }
      if (
        taxEnabled &&
        asset.taxDepreciationMethod === "Straight Line" &&
        asset.taxUsefulLifeMonths
      ) {
        taxCatchUp = straightLineShortfall({
          acquisitionCost: Number(asset.acquisitionCost),
          residualValuePercent: Number(asset.taxResidualValuePercent ?? 0),
          usefulLifeMonths: asset.taxUsefulLifeMonths,
          startDate: start,
          through: previous,
          accumulated: accumulatedTax,
          decimalPlaces
        });
      }
    }

    for (
      let month = firstMonth;
      month.toString() <= periodEnd;
      month = endOfMonth(month.add({ months: 1 }))
    ) {
      const monthEnd = month.toString();
      const units = usageMap.get(usageKey(asset.id, monthEnd)) ?? 0;
      const scheduled = calculateDepreciation(
        {
          acquisitionCost: Number(asset.acquisitionCost),
          accumulatedDepreciation: accumulated,
          residualValuePercent: Number(asset.residualValuePercent),
          depreciationMethod: asset.depreciationMethod,
          usefulLifeMonths: asset.usefulLifeMonths,
          depreciationStartDate: asset.depreciationStartDate,
          acquisitionDate: asset.acquisitionDate,
          assetLifetimeUsage: asset.assetLifetimeUsage
            ? Number(asset.assetLifetimeUsage)
            : null,
          remainingLifeBasis: asset.remainingLifeBasis
        },
        monthEnd,
        previous,
        decimalPlaces,
        { unitsProduced: units }
      );
      // The catch-up lands on the first month only, within what is left.
      const amount =
        catchUp > 0
          ? Math.min(
              round(scheduled + catchUp, decimalPlaces),
              depreciableRemaining(asset, accumulated, decimalPlaces)
            )
          : scheduled;
      catchUp = 0;

      let taxAmount: number | null = null;
      if (taxEnabled) {
        taxAmount = calculateTaxDepreciation(
          {
            acquisitionCost: Number(asset.acquisitionCost),
            accumulatedTaxDepreciation: accumulatedTax,
            depreciationStartDate: asset.depreciationStartDate,
            acquisitionDate: asset.acquisitionDate,
            taxDepreciationMethod: asset.taxDepreciationMethod,
            taxUsefulLifeMonths: asset.taxUsefulLifeMonths,
            taxResidualValuePercent: asset.taxResidualValuePercent,
            macrsPropertyClass: asset.macrsPropertyClass,
            macrsConvention: asset.macrsConvention,
            bonusDepreciationPercent: asset.bonusDepreciationPercent,
            remainingLifeBasis: asset.remainingLifeBasis
          },
          monthEnd,
          previous,
          decimalPlaces
        );
        if (taxAmount === null) {
          taxAmount = amount;
        } else if (taxCatchUp > 0) {
          taxAmount = Math.min(
            round(taxAmount + taxCatchUp, decimalPlaces),
            depreciableRemaining(
              {
                acquisitionCost: asset.acquisitionCost,
                residualValuePercent: asset.taxResidualValuePercent ?? 0
              },
              accumulatedTax,
              decimalPlaces
            )
          );
        }
        taxCatchUp = 0;
      }

      if (amount > 0 || (taxAmount !== null && taxAmount > 0)) {
        lines.push({
          fixedAssetId: asset.id,
          periodEnd: monthEnd,
          amount,
          taxAmount
        });
      }
      accumulated += amount;
      accumulatedTax += taxAmount ?? 0;
      previous = monthEnd;
    }
  }

  return lines;
}

type JournalLineDimension = { dimensionId: string; valueId: string };

/** A journal line as stored. */
export type StoredJournalLine = {
  id: string;
  accountId: string | null;
  description: string | null;
  amount: number;
  dimensions: JournalLineDimension[];
};

/** A journal line as submitted, its amount already class-signed. */
export type SubmittedJournalLine = {
  /** The stored line it edits; absent (or unmatched) for a new line. */
  id?: string;
  accountId: string;
  description?: string;
  amount: number;
  dimensions: JournalLineDimension[];
};

export type JournalLineChange = {
  op: "keep" | "update" | "insert";
  /** Set for `keep` and `update`. */
  id?: string;
  accountId: string;
  description: string | null;
  amount: number;
  dimensions: JournalLineDimension[];
  /** Whether the line's dimension set must be rewritten. */
  dimensionsChanged: boolean;
};

const dimensionKey = (dimensions: JournalLineDimension[]) =>
  dimensions
    .map((d) => `${d.dimensionId}:${d.valueId}`)
    .sort()
    .join("|");

/**
 * Turns a submitted set of journal lines into the changes against the stored
 * ones, in submitted order: a line whose id matches a stored line is kept or
 * updated in place (updated only when its account, description or amount
 * changed), anything else is inserted, and stored lines no longer submitted
 * are deleted. A stored id is matched once — a repeat is inserted as a new
 * line rather than updating the same row twice — so the audit log records
 * what was actually edited instead of a delete and re-insert of every line.
 */
export function diffJournalLines(
  stored: StoredJournalLine[],
  submitted: SubmittedJournalLine[]
): { changes: JournalLineChange[]; deleteIds: string[] } {
  const storedById = new Map(stored.map((line) => [line.id, line]));
  const claimed = new Set<string>();

  const changes = submitted.map((line): JournalLineChange => {
    const description = line.description ?? null;
    const match =
      line.id && !claimed.has(line.id) ? storedById.get(line.id) : undefined;

    if (!match) {
      return {
        op: "insert",
        accountId: line.accountId,
        description,
        amount: line.amount,
        dimensions: line.dimensions,
        dimensionsChanged: line.dimensions.length > 0
      };
    }

    claimed.add(match.id);
    const changed =
      match.accountId !== line.accountId ||
      (match.description ?? "") !== (description ?? "") ||
      !equals(Number(match.amount), line.amount);

    return {
      op: changed ? "update" : "keep",
      id: match.id,
      accountId: line.accountId,
      description,
      amount: line.amount,
      dimensions: line.dimensions,
      dimensionsChanged:
        dimensionKey(match.dimensions) !== dimensionKey(line.dimensions)
    };
  });

  return {
    changes,
    deleteIds: stored.map((l) => l.id).filter((id) => !claimed.has(id))
  };
}

/**
 * The period end a depreciation run continues from: the last posted run's,
 * or the day before the accounting cutover when that is later. Depreciation
 * before the cutover lives in the prior system and in each asset's
 * accumulated depreciation at the cutover, never in a Carbon run, so a
 * company's first run after the cutover starts at the cutover month.
 * Dates are `YYYY-MM-DD`, so string order is chronological.
 */
export function depreciationFloor(
  postedPeriodEnd: string | null,
  cutoverDate: string | null
): string | null {
  if (!cutoverDate) return postedPeriodEnd;
  const beforeCutover = dayBeforeCutover(cutoverDate);
  return !postedPeriodEnd || postedPeriodEnd < beforeCutover
    ? beforeCutover
    : postedPeriodEnd;
}

/** A company has set up accounting once it has a cutover date. The wizard
 *  sets it, and nothing clears it. */
export function hasAccountingCutover(
  settings: { accountingCutoverDate?: string | null } | null | undefined
): boolean {
  return settings?.accountingCutoverDate != null;
}

/** The enable wizard's cutover date and the range its date picker allows. */
export type ActivationCutoverDates = {
  cutoverDate: string;
  earliestCutoverDate: string;
  latestCutoverDate: string;
};

/**
 * The cutover date the enable wizard works against: `param` (the wizard's
 * search param) when it is a `YYYY-MM-DD` calendar date, else the first day
 * of the current period. Periods are calendar months, as `cutoverDateError`
 * reads them. The date picker allows the first day of the current period and
 * of the `maxPeriodsBack` periods before it. A date outside that range still
 * comes back as the cutover date: the readiness check refuses it.
 */
export function activationCutoverDates(
  param: string | null,
  companyToday: CalendarDate,
  maxPeriodsBack: number
): ActivationCutoverDates {
  const currentPeriodStart = startOfMonth(companyToday);
  return {
    cutoverDate:
      param && z.iso.date().safeParse(param).success
        ? param
        : currentPeriodStart.toString(),
    earliestCutoverDate: currentPeriodStart
      .subtract({ months: maxPeriodsBack })
      .toString(),
    latestCutoverDate: currentPeriodStart.toString()
  };
}

// -- Tax determination --

export type LineTaxDecision = {
  taxCodeId: string | null;
  taxPercent: number;
  components: TaxComponentInput[];
  exempt: boolean;
  exemptionReason: string | null;
};

/**
 * The tax a document line takes, from facts the caller has already loaded.
 * The order is fixed: an exempt customer, a non-taxable item, the ship-to
 * location's code (sales only), the party's code, and last the party's bare
 * percent — the behavior from before tax codes existed.
 */
export function decideLineTax(facts: {
  source: "sales" | "purchase";
  taxExempt: boolean;
  taxExemptionReason: string | null;
  itemTaxable: boolean;
  locationTaxCode: TaxCodeInput | null;
  partyTaxCode: TaxCodeInput | null;
  fallbackTaxPercent: number;
  date: string;
}): LineTaxDecision {
  const none = { taxCodeId: null, taxPercent: 0, components: [] };
  if (facts.source === "sales" && facts.taxExempt) {
    return {
      ...none,
      exempt: true,
      exemptionReason: facts.taxExemptionReason
    };
  }
  if (!facts.itemTaxable) {
    return { ...none, exempt: true, exemptionReason: null };
  }
  const code =
    (facts.source === "sales" ? facts.locationTaxCode : null) ??
    facts.partyTaxCode;
  if (code) {
    const components = effectiveComponents(code, facts.date);
    return {
      taxCodeId: code.id,
      // The CHARGED rate: 0 for a Reverse Charge code, which the posting
      // self-assesses from the components instead.
      taxPercent: chargedTaxPercent(code, facts.date),
      components,
      exempt: false,
      exemptionReason: null
    };
  }
  return {
    taxCodeId: null,
    taxPercent: facts.fallbackTaxPercent,
    components: [],
    exempt: false,
    exemptionReason: null
  };
}

/**
 * A document decision (made with no item) for a line on an item: the same
 * decision, or none at all for a non-taxable item — `decideLineTax` order:
 * an exempt customer first, then the item.
 */
export function itemTaxDecision(
  decision: LineTaxDecision,
  itemTaxable: boolean
): LineTaxDecision {
  return decision.exempt || itemTaxable
    ? decision
    : {
        taxCodeId: null,
        taxPercent: 0,
        components: [],
        exempt: true,
        exemptionReason: null
      };
}

/**
 * A billed line's rate: its code's charged rate on `date` (the invoice's tax
 * point), else its stored percent — no code, or a code since deleted.
 */
export function chargedRateOr(
  code: TaxCodeInput | null | undefined,
  storedPercent: number | string | null,
  date: string
): number {
  return code ? chargedTaxPercent(code, date) : Number(storedPercent ?? 0);
}

export type LineTax = { taxCodeId: string | null; taxPercent: number };

/**
 * What a line keeps of a resolver decision. A decision that names a code or
 * zeroes the line (an exempt customer, a non-taxable item) is taken; one with
 * neither is only the party's bare percent, so the percent that was sent
 * stands — the behavior from before tax codes.
 */
export function applyLineTaxDecision(
  decision: LineTaxDecision,
  submitted: LineTax
): LineTax {
  return decision.taxCodeId || decision.exempt
    ? { taxCodeId: decision.taxCodeId, taxPercent: decision.taxPercent }
    : submitted;
}

/** A decision that names a code with no component in force on its date:
 *  taken as it is, it would charge 0% under a real code. */
export function hasNoRateInForce(decision: LineTaxDecision): boolean {
  return !!decision.taxCodeId && decision.components.length === 0;
}

export function noRateInForceMessage(date: string): string {
  return `The tax code has no rate in force on ${date}. Give it a component that covers this date, or choose another code.`;
}

/** The refusal of a supplier tax amount on a Reverse Charge line; posting
 *  (`withPurchaseTax`) refuses the same line with the same words. */
export function reverseChargeTaxAmountMessage(amount: number): string {
  return `This line has a Reverse Charge tax code and a tax amount of ${amount}. A supplier charges no tax on a reverse charge, and Carbon self-assesses it when it posts. Clear the line's tax amount.`;
}

/**
 * An update's `taxCodeId` as `decideWrittenLineTax` reads it. The line
 * updates write a key that is present but undefined as null, so such a key
 * is a cleared code (""); only an absent key is "not sent".
 */
export function updatedTaxCodeId(input: {
  taxCodeId?: string | null;
}): string | undefined {
  return "taxCodeId" in input ? (input.taxCodeId ?? "") : undefined;
}

/**
 * A decided tax for a line upsert typed by its form validator (no null
 * code): a cleared code becomes a present `undefined` key, which those
 * upserts store as null (`sanitize`). An absent key stays absent.
 */
export function lineTaxForUpsert(tax: Partial<LineTax>): {
  taxCodeId?: string;
  taxPercent?: number;
} {
  const { taxCodeId, ...rest } = tax;
  return "taxCodeId" in tax
    ? { ...rest, taxCodeId: taxCodeId ?? undefined }
    : rest;
}

type LineTaxWriteResult<T> =
  | { data: T; error: null }
  | { data: null; error: string };

/**
 * The tax a document line create or update stores. A key left out of the
 * result keeps the stored value.
 *
 * - A non-taxable item: no code and 0%, whatever was sent.
 * - A code that is sent decides, at its charged rate on `date`: the server
 *   never keeps a percent that disagrees with the code. A code of another
 *   company (`sentCode` null) or with no component in force is refused,
 *   unless the update re-sends the stored code and percent unchanged
 *   (`stored`): an edit that does not touch tax keeps the stored tax.
 * - An empty code is a cleared one: the sent percent stands with no code.
 * - No code sent: on a create, the party's decision (`applyLineTaxDecision`);
 *   on an update (`partyDecision` null), the stored code stays.
 * - A percent that was not sent is never in the result.
 */
export function decideWrittenLineTax(args: {
  source: "sales" | "purchase";
  itemTaxable: boolean;
  /** undefined: the field was not sent; "": the user cleared the code. */
  sentTaxCodeId: string | undefined;
  sentTaxPercent: number | undefined;
  sentCode: TaxCodeInput | null;
  partyDecision: LineTaxDecision | null;
  date: string;
  /** An update's stored tax; null for a create, or an update that changes
   *  other tax (a purchase line's supplier amount). */
  stored?: { taxCodeId: string | null; taxPercent: number | null } | null;
}): LineTaxWriteResult<Partial<LineTax>> {
  if (!args.itemTaxable) {
    return { data: { taxCodeId: null, taxPercent: 0 }, error: null };
  }
  if (args.sentTaxCodeId) {
    if (!args.sentCode) return { data: null, error: "Tax code not found" };
    const decision = decideLineTax({
      source: args.source,
      taxExempt: false,
      taxExemptionReason: null,
      itemTaxable: true,
      locationTaxCode: null,
      partyTaxCode: args.sentCode,
      fallbackTaxPercent: 0,
      date: args.date
    });
    if (hasNoRateInForce(decision)) {
      const untouched =
        !!args.stored &&
        args.stored.taxCodeId === args.sentTaxCodeId &&
        (args.sentTaxPercent === undefined ||
          equals(args.sentTaxPercent, Number(args.stored.taxPercent ?? 0)));
      return untouched
        ? { data: {}, error: null }
        : { data: null, error: noRateInForceMessage(args.date) };
    }
    return {
      data: { taxCodeId: decision.taxCodeId, taxPercent: decision.taxPercent },
      error: null
    };
  }
  if (args.sentTaxCodeId === "" || !args.partyDecision) {
    return {
      data: {
        ...(args.sentTaxCodeId === "" ? { taxCodeId: null } : {}),
        ...(args.sentTaxPercent !== undefined
          ? { taxPercent: args.sentTaxPercent }
          : {})
      },
      error: null
    };
  }
  return partyLineTax(args.partyDecision, args.date, args.sentTaxPercent);
}

/**
 * The tax a new line takes from a party decision when no code was sent
 * (`applyLineTaxDecision`, the sent percent standing for a bare-percent
 * decision). A code with no rate in force on `date` is refused.
 */
export function partyLineTax(
  decision: LineTaxDecision,
  date: string,
  sentTaxPercent?: number
): LineTaxWriteResult<LineTax> {
  if (hasNoRateInForce(decision)) {
    return { data: null, error: noRateInForceMessage(date) };
  }
  return {
    data: applyLineTaxDecision(decision, {
      taxCodeId: null,
      taxPercent: sentTaxPercent ?? 0
    }),
    error: null
  };
}

/**
 * The tax of a purchase order line a server path creates with no code sent,
 * from the supplier's decision: none for a non-taxable item, else
 * `partyLineTax`, with the supplier tax amount restated from the rate
 * (`decidePurchaseTaxAmount`, as a create of a line with no code does).
 */
export function newPurchaseLineTax(
  decision: LineTaxDecision,
  args: {
    itemTaxable: boolean;
    date: string;
    base: number;
    currencyDecimals: number | null;
  }
): LineTaxWriteResult<LineTax & { supplierTaxAmount?: number }> {
  const tax = partyLineTax(
    itemTaxDecision(decision, args.itemTaxable),
    args.date
  );
  if (tax.error !== null) return tax;
  const amount = decidePurchaseTaxAmount({
    itemTaxable: args.itemTaxable,
    tax: tax.data,
    code: null,
    codeWasSent: false,
    sentTaxAmount: undefined,
    base: args.base,
    currencyDecimals: args.currencyDecimals
  });
  if (amount.error !== null) return amount;
  return {
    data: {
      ...tax.data,
      ...(amount.data !== undefined ? { supplierTaxAmount: amount.data } : {})
    },
    error: null
  };
}

/** A document's resolved tax: its decision with no item, each item's, and
 *  the date the codes were read on. */
export type DocumentLineTaxes = {
  document: LineTaxDecision;
  byItem: Map<string, LineTaxDecision>;
  date: string;
};

/** The tax a new line on `itemId` takes from its document's decisions
 *  (`partyLineTax`); an item missing from `byItem` takes the document's. */
export function documentLineTax(
  taxes: DocumentLineTaxes,
  itemId: string | null | undefined,
  sentTaxPercent?: number
): LineTaxWriteResult<LineTax> {
  return partyLineTax(
    (itemId ? taxes.byItem.get(itemId) : undefined) ?? taxes.document,
    taxes.date,
    sentTaxPercent
  );
}

/**
 * The supplier tax amount a purchase line write stores, after
 * `decideWrittenLineTax` decided `tax`. `code` is the line's code after the
 * write (the stored one when the write leaves it alone).
 *
 * - A non-taxable item: 0.
 * - A Reverse Charge code takes no supplier tax: a sent non-zero amount is
 *   refused, and the amount is 0.
 * - A code decided by this write: the sent amount stands (the supplier's
 *   invoice is authoritative); with none sent, or for a code the party gave,
 *   it is restated from the rate on `base`.
 * - Otherwise the sent amount stands.
 */
export function decidePurchaseTaxAmount(args: {
  itemTaxable: boolean;
  tax: Partial<LineTax>;
  code: Pick<TaxCodeInput, "calculationType"> | null;
  /** The code was sent by the request, not given by the party. */
  codeWasSent: boolean;
  sentTaxAmount: number | undefined;
  base: number;
  currencyDecimals: number | null;
}): LineTaxWriteResult<number | undefined> {
  if (!args.itemTaxable) return { data: 0, error: null };
  if (args.code?.calculationType === "Reverse Charge") {
    if (!equals(args.sentTaxAmount ?? 0, 0)) {
      return {
        data: null,
        error: reverseChargeTaxAmountMessage(args.sentTaxAmount ?? 0)
      };
    }
    return { data: 0, error: null };
  }
  const decidedCode = !!args.tax.taxCodeId;
  const restate =
    decidedCode && (!args.codeWasSent || args.sentTaxAmount === undefined);
  if (
    restate &&
    args.tax.taxPercent !== undefined &&
    args.currencyDecimals !== null
  ) {
    return {
      data: applyRate(args.base, args.tax.taxPercent, args.currencyDecimals),
      error: null
    };
  }
  return { data: args.sentTaxAmount, error: null };
}

/**
 * Why a tax code cannot be retired yet, or null: a customer, a supplier or a
 * ship-to location still names it, and would keep giving it to new lines.
 */
export function taxCodeRetireRefusal(references: {
  customers: number;
  suppliers: number;
  locations: number;
}): string | null {
  const counted = (count: number, one: string, many: string) =>
    count === 0 ? null : `${count} ${count === 1 ? one : many}`;
  const parts = [
    counted(references.customers, "customer", "customers"),
    counted(references.suppliers, "supplier", "suppliers"),
    counted(references.locations, "ship-to location", "ship-to locations")
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return `This tax code is still assigned to ${list}. Give them another code first, then retire it.`;
}

type TaxCodeRow = {
  id: string;
  calculationType: TaxCodeInput["calculationType"];
  taxesShipping: boolean;
  taxCodeComponent?: Array<{
    id: string;
    name: string;
    taxAuthorityId: string | null;
    taxPercent: number;
    recoverablePercent: number;
    sequence: number;
    isCompound: boolean;
    taxReceivedAccountId: string | null;
    taxPaidAccountId: string | null;
    effectiveDate: string | null;
    expirationDate: string | null;
  }> | null;
};

/** A `taxCode` row with its embedded `taxCodeComponent` rows, as the pure helpers take it. */
export function toTaxCodeInput(row: TaxCodeRow): TaxCodeInput {
  return {
    id: row.id,
    calculationType: row.calculationType,
    taxesShipping: row.taxesShipping,
    components: (row.taxCodeComponent ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      taxAuthorityId: c.taxAuthorityId,
      taxPercent: Number(c.taxPercent),
      recoverablePercent: Number(c.recoverablePercent),
      sequence: c.sequence,
      isCompound: c.isCompound,
      taxReceivedAccountId: c.taxReceivedAccountId,
      taxPaidAccountId: c.taxPaidAccountId,
      effectiveDate: c.effectiveDate,
      expirationDate: c.expirationDate
    }))
  };
}

/**
 * A code's combined rate on `date` — for a Reverse Charge code, the rate the
 * company self-assesses. A display and provider-mapping value, never a line's
 * default `taxPercent`: that is `chargedTaxPercent` (`@carbon/utils`).
 */
export function taxCodeRate(code: TaxCodeInput, date: string): number {
  return round(effectiveTaxPercent(effectiveComponents(code, date)));
}

/**
 * The "Lock the period" checklist step is an Action task whose completion IS the
 * Open -> Locked transition. Its status is derived from the period's closeStatus
 * (Locked/Closed => Done) rather than a stored task status, and its button drives
 * lock/unlock instead of a generic "Mark Done". Identified by name (a stable,
 * non-deletable system definition).
 */
export const LOCK_PERIOD_TASK_NAME = "Lock the period";

/**
 * What the document behind a general ledger line says about who it was with.
 * Keyed by the document's id: every posting writes the record's `id`
 * (an `xid()`, unique across tables) into `journalLine.documentId`.
 */
export type GeneralLedgerDocument = {
  invoiceNumber: string | null;
  supplierInvoiceNumber: string | null;
  customerId: string | null;
  supplierId: string | null;
  // A card charge with no supplier still names who was paid
  merchantName: string | null;
  // A purchase order line's order number
  purchaseOrderNumber: string | null;
};

export type GeneralLedgerCounterparty = {
  party: string | null;
  invoiceNumber: string | null;
  supplierInvoiceNumber: string | null;
  purchaseOrderNumber: string | null;
};

const PURCHASE_ORDER_LINE_REFERENCE_PREFIXES = [
  journalReference.to.receipt(""),
  journalReference.to.purchaseInvoice("")
];

/**
 * The purchase order line a GR/IR line names in `documentLineReference`
 * (`receipt:<poLineId>`, `purchase-invoice:<poLineId>`). The opening
 * journal's GR/IR lines name nothing else: no document type, no document.
 * Some `receipt:` references name a return line instead, which no purchase
 * order line matches.
 */
export function purchaseOrderLineIdOf(
  documentLineReference: string | null
): string | null {
  if (!documentLineReference) return null;
  const prefix = PURCHASE_ORDER_LINE_REFERENCE_PREFIXES.find((p) =>
    documentLineReference.startsWith(p)
  );
  return prefix ? documentLineReference.slice(prefix.length) || null : null;
}

/**
 * The customer or supplier and the invoice of a general ledger line. An
 * invoice line names its invoice in `documentId`; a payment line names the
 * payment there and the invoice it settles in `documentLineReference`. A
 * GR/IR line names its purchase order line there, which gives the purchase
 * order and, when the line has no document, the supplier.
 */
export function generalLedgerCounterparty(
  line: {
    documentType: string | null;
    documentId: string | null;
    documentLineReference: string | null;
  },
  documents: ReadonlyMap<string, GeneralLedgerDocument>,
  partyNames: ReadonlyMap<string, string>
): GeneralLedgerCounterparty {
  const document = line.documentId ? documents.get(line.documentId) : undefined;
  const invoice =
    line.documentType === "Payment" && line.documentLineReference
      ? documents.get(line.documentLineReference)
      : document;
  const orderLineId = purchaseOrderLineIdOf(line.documentLineReference);
  const orderLine = orderLineId ? documents.get(orderLineId) : undefined;

  const partyId =
    document?.customerId ??
    document?.supplierId ??
    invoice?.customerId ??
    invoice?.supplierId ??
    orderLine?.supplierId;

  return {
    party:
      (partyId ? partyNames.get(partyId) : undefined) ??
      document?.merchantName ??
      null,
    invoiceNumber: invoice?.invoiceNumber ?? null,
    supplierInvoiceNumber: invoice?.supplierInvoiceNumber ?? null,
    purchaseOrderNumber: orderLine?.purchaseOrderNumber ?? null
  };
}

/** The native ledger never mixes the base amounts of different currencies. */
export function reportCurrencies(
  companies: readonly { id: string; baseCurrencyCode?: string | null }[],
  selectedCompanyIds: readonly string[]
) {
  const selected = new Set(selectedCompanyIds);
  const currencyByCompany = new Map(
    companies
      .filter((c) => selected.has(c.id))
      .map((c) => [c.id, c.baseCurrencyCode])
  );
  const currencies = new Set(currencyByCompany.values());
  return {
    currencyByCompany,
    nativeCurrency:
      currencies.size === 1
        ? (currencies.values().next().value ?? undefined)
        : null
  };
}

/** The companies a financial report covers: every company for "all", the one
 *  named, else the user's own. Null when the selection is empty or names a
 *  company outside the group, so a report never reads another group's ledger. */
export function selectReportCompanyIds(
  companiesParam: string | null,
  groupCompanyIds: string[],
  companyId: string
): string[] | null {
  const selected =
    companiesParam === "all"
      ? groupCompanyIds
      : companiesParam
        ? [companiesParam]
        : [companyId];
  if (
    selected.length === 0 ||
    selected.some((id) => !groupCompanyIds.includes(id))
  ) {
    return null;
  }
  return selected;
}

/** A Superseded journal is a Provisional one the opening journal replaced at
 *  the cutover. The journal list hides it unless a status filter asks for it. */
export function hidesSupersededJournals(args: {
  status?: string | null;
  filters?: { column: string; value?: unknown }[];
}): boolean {
  return !(
    Boolean(args.status) ||
    (args.filters ?? []).some(
      (filter) => filter.column === "status" && Boolean(filter.value)
    )
  );
}

/** Why a posting dated in a period is refused, or null when it may post. A
 *  Closed period takes nothing; a Locked one takes accounting adjustments but
 *  not operational postings. */
export function periodPostingRefusal(
  closeStatus: string,
  source: PeriodPostingSource
): string | null {
  if (closeStatus === "Closed") {
    return "Accounting period is closed. Reopen it before posting.";
  }
  if (closeStatus === "Locked" && source === "operational") {
    return "Accounting period is locked. Post as an accounting adjustment or unlock the period first.";
  }
  return null;
}

/** Why a close task cannot be marked done or skipped by hand, or null. */
export function closeTaskChangeRefusal(
  task: { taskType: string; severity: string | null },
  periodCloseStatus: string,
  change: "complete" | "skip"
): string | null {
  // A Closed period's checklist records how it closed.
  if (periodCloseStatus === "Closed") {
    return "The period is closed. Reopen it before you change its checklist.";
  }
  // Auto tasks reflect a live evaluator and are completed by the close.
  if (change === "complete" && task.taskType === "Auto") {
    return "Automated tasks are evaluated by the system and cannot be completed manually";
  }
  // Blocker tasks guard hard invariants: resolve them, never skip them.
  if (change === "skip" && task.severity === "Blocker") {
    return "Blocker tasks cannot be skipped; resolve the underlying issue first";
  }
  return null;
}

/** Why a period cannot be deleted, or null: only an Open period with no
 *  journals posted to it can go. */
export function periodDeletionRefusal(
  closeStatus: string,
  journalCount: number
): string | null {
  if (closeStatus !== "Open") {
    return `Only open periods can be deleted — this period is ${closeStatus}.`;
  }
  if (journalCount > 0) {
    return `This period has ${journalCount} journal ${
      journalCount === 1 ? "entry" : "entries"
    } posted to it and cannot be deleted.`;
  }
  return null;
}

/** The months of a fiscal year not yet created. A fiscal year is named by
 *  its ending calendar year, so a non-January start begins the year before. */
export function fiscalYearPeriodDates(
  fiscalYear: number,
  startMonth: number,
  existingPeriodNumbers: Set<number | null>
): { periodNumber: number; startDate: string; endDate: string }[] {
  const firstYear = startMonth === 1 ? fiscalYear : fiscalYear - 1;
  const rows = [];
  for (let p = 1; p <= 12; p++) {
    if (existingPeriodNumbers.has(p)) continue;
    const start = new CalendarDate(firstYear, startMonth, 1).add({
      months: p - 1
    });
    rows.push({
      periodNumber: p,
      startDate: start.toString(),
      endDate: endOfMonth(start).toString()
    });
  }
  return rows;
}

/** `accounting.importChartOfAccounts`: the import also re-points the default accounts and the asset classes. */
export const importChartOfAccountsPermission = Permissions.all(
  Permissions.Accounting.ChartOfAccounts.Edit,
  Permissions.Accounting.DefaultAccounts.Edit,
  Permissions.Accounting.AssetClasses.Edit
) satisfies PageGate;

/** A drill-down link to an account's ledger drawer, made only by `ledgerPathFor`. */
export type LedgerPath = ((accountId: string) => string) & {
  readonly ledgerChecked: true;
};

/** The drill-down link, only for a person the ledger drawer lets in; a refused drawer would replace the report. */
export function ledgerPathFor(
  has: (gate: PageGate) => boolean,
  to: (accountId: string) => string
): LedgerPath | undefined {
  return has(journalLinesReadGate) ? (to as LedgerPath) : undefined;
}

// Trial balance

/**
 * The account fields a trial balance row is built from. Balances arrive
 * natural-signed (positive = the account's normal side), as the balance RPC
 * returns them.
 */
export type TrialBalanceAccount = {
  id: string;
  number: string | null;
  name: string | null;
  class: string | null;
  incomeBalance?: string | null;
  isGroup: boolean | null;
  balanceAtDate?: number | null;
  netChange?: number | null;
  translatedBalance?: number | null;
  /** Gross debits in the range, a magnitude. Without them the net change is
   *  shown on its side. */
  debits?: number | null;
  /** Gross credits in the range, a magnitude. */
  credits?: number | null;
};

/**
 * One posting account of the trial balance. Balances are debit-signed — a
 * debit is positive and a credit negative, whatever the account's class — so
 * every column sums the way an accountant reads it: Beginning, Year-End Close
 * and Ending total zero, and Debits equal Credits. `debits` / `credits` are
 * magnitudes; `close` is what moved to Retained Earnings at a fiscal year end
 * inside the range, debit-signed. Each row holds
 * `beginning + debits − credits + close = ending`.
 */
export type TrialBalanceRow = {
  id: string;
  number: string | null;
  name: string | null;
  beginning: number;
  debits: number;
  credits: number;
  close: number;
  ending: number;
  translatedEnding: number | null;
};

export type TrialBalanceTotals = Omit<
  TrialBalanceRow,
  "id" | "number" | "name" | "translatedEnding"
> & { translatedEnding: number | null };

function toDebitSigned(accountClass: string | null, amount: number) {
  return isAccountClass(accountClass)
    ? debitSigned(accountClass, amount)
    : amount;
}

/**
 * Closes the income statement into Retained Earnings at each fiscal year end,
 * as a posted year-end close would, without posting one. Revenue and Expense
 * accounts keep only the activity of the fiscal year that holds the date
 * (Beginning: the year holding the range start; Ending: the year holding the
 * range end), and Retained Earnings takes everything earlier. Balances stay
 * natural-signed, and `netChange` becomes `ending − beginning`, so a range that
 * crosses a fiscal year end carries the close in it.
 *
 * `closedAtStart` / `closedAtEnd` are each account's cumulative natural-signed
 * balance on the day before the fiscal year holding the range start / end
 * begins. With no Retained Earnings account the balances are returned as they
 * are, because the profit would have nowhere to go.
 */
export function closeIncomeStatement<T extends TrialBalanceAccount>(
  accounts: T[],
  args: {
    retainedEarningsAccountId: string | null | undefined;
    closedAtStart: Record<string, number>;
    closedAtEnd: Record<string, number>;
  }
): T[] {
  // The defaults save does not check the class of the account it maps, and a
  // profit closed anywhere but a Balance Sheet equity account would not tie.
  const retainedEarnings = accounts.find(
    (a) =>
      a.id === args.retainedEarningsAccountId &&
      !a.isGroup &&
      a.class === "Equity" &&
      a.incomeBalance !== "Income Statement"
  );
  if (!retainedEarnings) return accounts;

  const isIncomeStatement = (a: T) =>
    !a.isGroup && a.incomeBalance === "Income Statement";

  // Debit-signed income statement total moved to Retained Earnings.
  const income = accounts.filter(isIncomeStatement);
  const closedTotal = (balances: Record<string, number>) =>
    sumDecimals(income.map((a) => toDebitSigned(a.class, balances[a.id] ?? 0)));
  const closedStart = closedTotal(args.closedAtStart);
  const closedEnd = closedTotal(args.closedAtEnd);

  return accounts.map((a) => {
    const ending = a.balanceAtDate ?? 0;
    const beginning = sumDecimals([ending, -(a.netChange ?? 0)]);
    let rolledEnding: number;
    let rolledBeginning: number;
    if (isIncomeStatement(a)) {
      rolledEnding = sumDecimals([ending, -(args.closedAtEnd[a.id] ?? 0)]);
      rolledBeginning = sumDecimals([
        beginning,
        -(args.closedAtStart[a.id] ?? 0)
      ]);
    } else if (a.id === retainedEarnings.id) {
      rolledEnding = sumDecimals([ending, toDebitSigned(a.class, closedEnd)]);
      rolledBeginning = sumDecimals([
        beginning,
        toDebitSigned(a.class, closedStart)
      ]);
    } else {
      return a;
    }
    return {
      ...a,
      balanceAtDate: rolledEnding,
      netChange: sumDecimals([rolledEnding, -rolledBeginning])
    };
  });
}

/**
 * The calendar date immediately before the fiscal year containing `date`.
 * Income-statement cumulative balances as of this date belong to prior fiscal
 * years and virtually close into Retained Earnings on Balance Sheets.
 */
export function priorFiscalYearEndDate(
  date: string,
  fiscalStartMonth: number
): string {
  return fiscalYearStartFor(parseDate(date), fiscalStartMonth)
    .subtract({ days: 1 })
    .toString();
}

type BalanceSheetAccount = {
  id: string;
  active?: boolean | null;
  parentId: string | null;
  class: string | null;
  incomeBalance: string | null;
  isGroup: boolean | null;
  isSystem?: boolean | null;
};

export type BalanceSheetCloseAccount = BalanceSheetAccount & {
  balanceAtDate: number;
  netChange: number;
};

export type BalanceSheetSeriesCloseAccount = BalanceSheetAccount & {
  periods: Record<string, PeriodCell>;
};

function isStatementRoot(account: BalanceSheetAccount): boolean {
  return Boolean(
    account.isGroup && (account.isSystem ?? account.parentId === null)
  );
}

function findValidRetainedEarnings(
  accounts: BalanceSheetAccount[],
  retainedEarningsAccountId: string | null | undefined
) {
  if (!retainedEarningsAccountId) return undefined;
  return accounts.find(
    (a) =>
      a.id === retainedEarningsAccountId &&
      a.active !== false &&
      !a.isGroup &&
      a.class === "Equity" &&
      a.incomeBalance === "Balance Sheet"
  );
}

// Before the first fiscal close an unconfigured chart can still be reported.
// Once it has prior income, leaving it in current earnings would misstate both years.
function hasPriorIncome(
  accounts: BalanceSheetAccount[],
  balances: Record<string, number>
) {
  return accounts.some(
    (a) =>
      !a.isGroup &&
      a.incomeBalance === "Income Statement" &&
      !equals(balances[a.id] ?? 0, 0)
  );
}

function addHierarchyDelta(
  deltas: Map<string, number[]>,
  byId: Map<string, BalanceSheetAccount>,
  accountId: string,
  delta: number
): void {
  if (delta === 0) return;
  const visited = new Set<string>();
  let cursor: string | null = accountId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node = byId.get(cursor);
    if (!node || isStatementRoot(node)) break;
    const amounts = deltas.get(node.id);
    if (amounts) amounts.push(delta);
    else deltas.set(node.id, [delta]);
    cursor = node.parentId;
  }
}

function computeVirtualCloseDeltas(
  accounts: BalanceSheetAccount[],
  byId: Map<string, BalanceSheetAccount>,
  retainedEarnings: BalanceSheetAccount,
  closedAtEnd: Record<string, number>
): Map<string, number> {
  // A virtual close moves the original amounts, including imported fractions
  // smaller than the posting scale. Rounding here would change total equity.
  const deltas = new Map<string, number[]>();
  const closedDebitSigned: number[] = [];

  for (const account of accounts) {
    if (account.isGroup || account.incomeBalance !== "Income Statement") {
      continue;
    }
    const closed = closedAtEnd[account.id] ?? 0;
    if (closed === 0) continue;
    closedDebitSigned.push(toDebitSigned(account.class, closed));
    addHierarchyDelta(deltas, byId, account.id, -closed);
  }

  const priorFyNetIncome = toDebitSigned(
    retainedEarnings.class,
    sumDecimals(closedDebitSigned)
  );
  if (priorFyNetIncome !== 0) {
    addHierarchyDelta(deltas, byId, retainedEarnings.id, priorFyNetIncome);
  }

  return new Map(
    Array.from(deltas, ([id, amounts]) => [id, sumDecimals(amounts)])
  );
}

/**
 * Virtually closes prior fiscal years' cumulative Income Statement balances
 * into Retained Earnings on a single-date financial statement without posting
 * a year-end closing journal.
 *
 * Only `balanceAtDate` moves: prior-FY cumulative Revenue and Expense balances
 * roll into Retained Earnings (and its non-root Equity ancestor groups), so the
 * synthetic `Net Income` line carries strictly current-FYTD earnings while
 * period `netChange` stays intact.
 */
export function closeBalanceSheetPriorFiscalYears<
  T extends BalanceSheetCloseAccount
>(
  accounts: T[],
  args: {
    retainedEarningsAccountId: string | null | undefined;
    closedAtEnd: Record<string, number>;
  }
): T[] | null {
  const retainedEarnings = findValidRetainedEarnings(
    accounts,
    args.retainedEarningsAccountId
  );
  if (!retainedEarnings)
    return hasPriorIncome(accounts, args.closedAtEnd) ? null : accounts;

  const byId = indexBy(accounts, (account) => account.id);
  const deltas = computeVirtualCloseDeltas(
    accounts,
    byId,
    retainedEarnings,
    args.closedAtEnd
  );
  if (deltas.size === 0) return accounts;

  return accounts.map((account) => {
    const delta = deltas.get(account.id);
    if (!delta) return account;
    return {
      ...account,
      balanceAtDate: sumDecimals([account.balanceAtDate, delta])
    };
  });
}

/**
 * Multi-period sibling of `closeBalanceSheetPriorFiscalYears`: closes each
 * bucket column's prior fiscal years into Retained Earnings (and its non-root
 * Equity ancestor groups) on `balanceAtDate` while leaving every bucket's
 * `netChange` untouched. Never mutates the input chart.
 */
export function closeBalanceSheetSeriesPriorFiscalYears<
  T extends BalanceSheetSeriesCloseAccount
>(
  accounts: T[],
  args: {
    bucketKeys: string[];
    retainedEarningsAccountId: string | null | undefined;
    closedByBucketKey: Record<string, Record<string, number>>;
    includeLedgerClose?: boolean;
  }
): T[] | null {
  const retainedEarnings = findValidRetainedEarnings(
    accounts,
    args.retainedEarningsAccountId
  );
  if (!retainedEarnings) {
    return args.bucketKeys.some((key) =>
      hasPriorIncome(accounts, args.closedByBucketKey[key] ?? {})
    )
      ? null
      : accounts;
  }

  const byId = indexBy(accounts, (account) => account.id);
  const deltasByAccount = new Map<string, Map<string, number>>();

  for (const key of args.bucketKeys) {
    const closedAtEnd = args.closedByBucketKey[key];
    if (!closedAtEnd) continue;
    const bucketDeltas = computeVirtualCloseDeltas(
      accounts,
      byId,
      retainedEarnings,
      closedAtEnd
    );
    for (const [accountId, delta] of bucketDeltas) {
      let byBucket = deltasByAccount.get(accountId);
      if (!byBucket) {
        byBucket = new Map();
        deltasByAccount.set(accountId, byBucket);
      }
      byBucket.set(key, delta);
    }
  }

  if (deltasByAccount.size === 0) return accounts;

  return accounts.map((account) => {
    const byBucket = deltasByAccount.get(account.id);
    if (!byBucket) return account;
    const periods = { ...account.periods };
    for (const [key, delta] of byBucket) {
      const existing = periods[key] ?? { netChange: 0, balanceAtDate: 0 };
      periods[key] = {
        ...existing,
        ...(args.includeLedgerClose && account.id === retainedEarnings.id
          ? { yearEndClose: delta }
          : {}),
        balanceAtDate: sumDecimals([existing.balanceAtDate, delta])
      };
    }
    return { ...account, periods };
  });
}

/**
 * The trial balance: every posting account (never a group — a group's balance
 * is its accounts' balances counted again) in account-number order, filtered
 * by number or name.
 */
export function getTrialBalanceRows(
  accounts: TrialBalanceAccount[],
  search: string
): TrialBalanceRow[] {
  const query = search.trim().toLowerCase();

  return accounts
    .filter((account) => !account.isGroup)
    .filter(
      (account) =>
        !query ||
        account.name?.toLowerCase().includes(query) ||
        account.number?.toLowerCase().includes(query)
    )
    .sort(
      (a, b) =>
        (a.number ?? "").localeCompare(b.number ?? "", undefined, {
          numeric: true
        }) || (a.name ?? "").localeCompare(b.name ?? "")
    )
    .map((account) => {
      const ending = toDebitSigned(account.class, account.balanceAtDate ?? 0);
      const netChange = toDebitSigned(account.class, account.netChange ?? 0);
      const beginning = sumDecimals([ending, -netChange]);
      const hasGross = account.debits != null && account.credits != null;
      const debits = hasGross
        ? (account.debits ?? 0)
        : netChange > 0
          ? netChange
          : 0;
      const credits = hasGross
        ? (account.credits ?? 0)
        : netChange < 0
          ? -netChange
          : 0;
      return {
        id: account.id,
        number: account.number,
        name: account.name,
        beginning,
        debits,
        credits,
        close: sumDecimals([netChange, -debits, credits]),
        ending,
        translatedEnding:
          account.translatedBalance == null
            ? null
            : toDebitSigned(account.class, account.translatedBalance)
      };
    });
}

/**
 * A row as the account ledger drawer's summary: `netChange` is the movement
 * its lines add up to, and `close` the unposted part no line shows, so
 * `opening + netChange + close = closing`.
 */
export function trialBalanceLedgerSummary(row: TrialBalanceRow) {
  return {
    opening: row.beginning,
    netChange: sumDecimals([row.debits, -row.credits]),
    close: row.close,
    closing: row.ending
  };
}

export function getTrialBalanceTotals(
  rows: TrialBalanceRow[]
): TrialBalanceTotals {
  const translated = rows.flatMap((row) => row.translatedEnding ?? []);
  return {
    beginning: sumDecimals(rows.map((row) => row.beginning)),
    debits: sumDecimals(rows.map((row) => row.debits)),
    credits: sumDecimals(rows.map((row) => row.credits)),
    close: sumDecimals(rows.map((row) => row.close)),
    ending: sumDecimals(rows.map((row) => row.ending)),
    translatedEnding: translated.length ? sumDecimals(translated) : null
  };
}

/** The Year-End Close column shows only when the range crosses a fiscal year
 *  end, i.e. some row moved a balance to Retained Earnings. */
export function hasYearEndClose(rows: TrialBalanceRow[]) {
  return rows.some((row) => row.close !== 0);
}

// Trial balance CSV import

// The prior system's trial balance as a CSV, imported in the accounting enable
// wizard. Pure: the route reads the chart of accounts and saves the lines.

/** The columns the CSV must have, by header name. */
export const TRIAL_BALANCE_CSV_COLUMNS = [
  "accountNumber",
  "debit",
  "credit"
] as const;

type AmountColumn = "debit" | "credit";

type CsvFileError =
  | { code: "empty-file" }
  | { code: "unreadable-file" }
  | { code: "duplicate-column" }
  | { code: "wrong-column-count"; line: number };

/**
 * Why a CSV was not imported. Each error carries what the editor needs to say
 * it in the user's language. `line` is the line in the file; the header is
 * line 1.
 */
export type TrialBalanceCsvError =
  | CsvFileError
  | { code: "missing-columns"; columns: string[] }
  | { code: "missing-account-number"; line: number }
  | {
      code: "invalid-amount";
      line: number;
      accountNumber: string;
      column: AmountColumn;
      value: string;
    }
  | {
      // A comma in an amount: a decimal comma (1234,56), both separators
      // (1.234,56 or 1,234.56) or a thousands separator (1,234). The import
      // cannot tell them apart, so it refuses them all.
      code: "ambiguous-amount";
      line: number;
      accountNumber: string;
      column: AmountColumn;
      value: string;
    }
  | {
      code: "duplicate-account";
      line: number;
      firstLine: number;
      accountNumber: string;
    }
  | { code: "ambiguous-account"; accountNumber: string }
  | { code: "unknown-account"; accountNumber: string };

/** A row of the CSV, with its amounts. */
export type TrialBalanceCsvRow = {
  line: number;
  accountNumber: string;
  debit: number;
  credit: number;
};

/** A row mapped to its account. */
export type TrialBalanceCsvLine = {
  accountId: string;
  debit: number;
  credit: number;
};

type AmountResult =
  | { amount: number }
  | { error: "invalid-amount" | "ambiguous-amount" };

/**
 * A CSV amount: empty is zero; otherwise digits with an optional point and
 * decimals, zero or more. A comma is refused rather than guessed: `1,234` is
 * a thousand in one convention and one and a fraction in another.
 */
export function parseTrialBalanceAmount(value: unknown): AmountResult {
  const text = String(value ?? "").trim();
  if (text === "") return { amount: 0 };
  if (text.includes(",")) return { error: "ambiguous-amount" };
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(text)) return { error: "invalid-amount" };
  const amount = Number(text);
  return Number.isFinite(amount) ? { amount } : { error: "invalid-amount" };
}

/**
 * The rows of a trial balance CSV with the columns `accountNumber`, `debit`
 * and `credit`, or every reason it cannot be imported. A row may carry both a
 * debit and a credit: the saved journal nets them. An account number on two
 * rows is refused rather than summed.
 */
export function parseTrialBalanceCsv(
  csv: string
):
  | { rows: TrialBalanceCsvRow[]; errors: null }
  | { rows: null; errors: TrialBalanceCsvError[] } {
  const file = readCsv(csv);
  if (file.error) return { rows: null, errors: [file.error] };
  const columns = {
    accountNumber: file.header.indexOf("accountNumber"),
    debit: file.header.indexOf("debit"),
    credit: file.header.indexOf("credit")
  };
  const missing = TRIAL_BALANCE_CSV_COLUMNS.filter(
    (column) => columns[column] === -1
  );
  if (missing.length > 0) {
    return {
      rows: null,
      errors: [{ code: "missing-columns", columns: missing }]
    };
  }

  const errors: TrialBalanceCsvError[] = [];
  const rows: TrialBalanceCsvRow[] = [];
  const firstLineByAccount = new Map<string, number>();
  file.records.forEach(({ line, cells }) => {
    const accountNumber = cells[columns.accountNumber];
    if (!accountNumber) {
      errors.push({ code: "missing-account-number", line });
      return;
    }

    const numberKey = accountNumberKey(accountNumber);
    const firstLine = firstLineByAccount.get(numberKey);
    if (firstLine !== undefined) {
      errors.push({
        code: "duplicate-account",
        line,
        firstLine,
        accountNumber
      });
      return;
    }
    firstLineByAccount.set(numberKey, line);

    const amounts: Partial<Record<AmountColumn, number>> = {};
    for (const column of ["debit", "credit"] as const) {
      const value = cells[columns[column]] ?? "";
      const result = parseTrialBalanceAmount(value);
      if ("error" in result) {
        errors.push({
          code: result.error,
          line,
          accountNumber,
          column,
          value
        });
      } else {
        amounts[column] = result.amount;
      }
    }
    if (amounts.debit !== undefined && amounts.credit !== undefined) {
      rows.push({
        line,
        accountNumber,
        debit: amounts.debit,
        credit: amounts.credit
      });
    }
  });

  return errors.length > 0 ? { rows: null, errors } : { rows, errors: null };
}

/**
 * The CSV's rows on their accounts, by account number. A row with neither a
 * debit nor a credit is dropped. Every number with no account is an error.
 */
export function mapTrialBalanceAccounts(
  rows: TrialBalanceCsvRow[],
  accountIdByNumber: ReadonlyMap<string, string>
):
  | { lines: TrialBalanceCsvLine[]; errors: null }
  | { lines: null; errors: TrialBalanceCsvError[] } {
  const errors: TrialBalanceCsvError[] = [];
  const lines: TrialBalanceCsvLine[] = [];
  const accounts = new Map<string, string | null>();
  for (const [number, id] of accountIdByNumber) {
    const key = accountNumberKey(number);
    accounts.set(key, accounts.has(key) ? null : id);
  }
  for (const row of rows) {
    const accountId = accounts.get(accountNumberKey(row.accountNumber));
    if (accountId === null) {
      errors.push({
        code: "ambiguous-account",
        accountNumber: row.accountNumber
      });
    } else if (!accountId) {
      errors.push({
        code: "unknown-account",
        accountNumber: row.accountNumber
      });
    } else if (row.debit !== 0 || row.credit !== 0) {
      lines.push({ accountId, debit: row.debit, credit: row.credit });
    }
  }
  return errors.length > 0 ? { lines: null, errors } : { lines, errors: null };
}

// Chart of accounts CSV import

// The two files of a chart of accounts import. The chart says which accounts
// exist; the default accounts file says which of them each default role uses.
// Pure: the route plans and applies the rows.

/** Maximum characters in each chart or default accounts CSV. */
export const MAX_CHART_CSV_LENGTH = 2_000_000;

/** The columns of the chart template, in order. */
export const CHART_CSV_COLUMNS = [
  "Account Number",
  "Account Name",
  "Class",
  "Type",
  "Group",
  "Cash Flow Category"
] as const;

type ChartTemplateRow = Record<(typeof CHART_CSV_COLUMNS)[number], string>;

/** The chart template: the group's active accounts, by number, under their
 *  group. Uploaded unchanged, it keeps every account as it is. */
export function chartTemplate(ctx: AccountImportContext): ChartTemplateRow[] {
  const groupName = new Map(
    ctx.chart.filter((a) => a.isGroup).map((a) => [a.id, a.name])
  );
  return ctx.chart
    .filter((a) => !a.isGroup && a.active)
    .sort((a, b) =>
      (a.number ?? "").localeCompare(b.number ?? "", undefined, {
        numeric: true
      })
    )
    .map((a) => ({
      "Account Number": a.number ?? "",
      "Account Name": a.name,
      Class: a.class ?? "",
      Type: a.accountType ?? "",
      Group: a.parentId ? (groupName.get(a.parentId) ?? "") : "",
      "Cash Flow Category": a.cashFlowCategory ?? ""
    }));
}

/** The columns of the default accounts template, in order. */
export const DEFAULT_ACCOUNTS_CSV_COLUMNS = [
  "Key",
  "Default",
  "Required",
  "Current Account",
  "Account Number"
] as const;

type DefaultAccountsTemplateRow = Record<
  (typeof DEFAULT_ACCOUNTS_CSV_COLUMNS)[number],
  string
>;

/** The default accounts template: one row per default role of the importing
 *  company, then one per account of each fixed asset class in the group. The
 *  Account Number column is left blank for the customer's numbers. */
export function defaultAccountsTemplate(
  ctx: AccountImportContext
): DefaultAccountsTemplateRow[] {
  const accountById = new Map(ctx.chart.map((a) => [a.id, a]));
  const label = (accountId: string | null | undefined) => {
    const account = accountId ? accountById.get(accountId) : undefined;
    if (!account) return "";
    return account.number ? `${account.number} ${account.name}` : account.name;
  };
  const required = new Set<string>(requiredRoles());
  const defaults = ctx.defaultsByCompany[ctx.importingCompanyId];

  const roles = ACCOUNT_DEFAULT_COLUMNS.map((column) => ({
    Key: column,
    Default: ROLE_NAMES[column],
    Required: required.has(column) ? "Yes" : "No",
    "Current Account": label(defaults?.[column]),
    "Account Number": ""
  }));

  // Every class name of the group: the planner needs each one's accounts.
  // The importing company's class shows its current accounts.
  const classByName = new Map<string, (typeof ctx.fixedAssetClasses)[number]>();
  for (const fac of ctx.fixedAssetClasses) {
    const seen = classByName.get(fac.name);
    if (!seen || fac.companyId === ctx.importingCompanyId) {
      classByName.set(fac.name, fac);
    }
  }
  const assetClasses = [...classByName.values()].flatMap((fac) =>
    FIXED_ASSET_CLASS_COLUMNS.map((column) => ({
      Key: assetClassKey(fac.name, column),
      Default: assetClassLabel(fac.name, column),
      Required: "Yes",
      "Current Account": label(fac.accounts[column]),
      "Account Number": ""
    }))
  );

  return [...roles, ...assetClasses];
}

/** Why a file was not read. `line` is the line in the file; the header is 1. */
export type AccountImportCsvError =
  | CsvFileError
  | { code: "too-large" }
  | { code: "missing-columns"; columns: string[] }
  | { code: "missing-number"; line: number }
  | { code: "missing-name"; line: number }
  | { code: "missing-group"; line: number }
  | { code: "missing-key"; line: number }
  | { code: "invalid-inactive"; line: number }
  | { code: "invalid-cash-flow-category"; line: number; value: string }
  | { code: "invalid-class"; line: number; value: string };

type CsvResult<Row> =
  | { rows: Row[]; errors: null }
  | { rows: null; errors: AccountImportCsvError[] };

const normalize = (value: string) =>
  value.trim().toLowerCase().replace(/\s+/g, " ");

const CLASS_SYNONYMS: Record<string, AccountClass> = {
  asset: "Asset",
  assets: "Asset",
  liability: "Liability",
  liabilities: "Liability",
  equity: "Equity",
  revenue: "Revenue",
  revenues: "Revenue",
  income: "Revenue",
  "other income": "Revenue",
  expense: "Expense",
  expenses: "Expense",
  "other expense": "Expense",
  "cost of goods sold": "Expense",
  "cost of sales": "Expense"
};

/** An account class from the words a chart export uses, or null. */
export function normalizeAccountClass(value: string): AccountClass | null {
  return CLASS_SYNONYMS[normalize(value)] ?? null;
}

const TYPE_SYNONYMS: Record<string, AccountType> = {
  checking: "Bank",
  "checking account": "Bank",
  savings: "Bank",
  "savings account": "Bank",
  "accounts receivable (a/r)": "Accounts Receivable",
  "accounts payable (a/p)": "Accounts Payable",
  "current asset": "Other Current Asset",
  "current assets": "Other Current Asset",
  "other current assets": "Other Current Asset",
  "fixed assets": "Fixed Asset",
  "other assets": "Other Asset",
  "current liability": "Other Current Liability",
  "current liabilities": "Other Current Liability",
  "other current liabilities": "Other Current Liability",
  "credit card": "Credit Card",
  "credit cards": "Credit Card",
  "long term liabilities": "Long Term Liability",
  "long-term liability": "Long Term Liability",
  equity: "Equity - No Close",
  "cost of sales": "Cost of Goods Sold",
  cogs: "Cost of Goods Sold",
  expenses: "Expense",
  "other expenses": "Other Expense",
  revenue: "Income"
};

/** A Carbon account type from the words a chart export uses, or null. */
export function normalizeAccountType(value: string): AccountType | null {
  const wanted = normalize(value);
  const exact = ACCOUNT_TYPES.find((t) => normalize(t) === wanted);
  return exact ?? TYPE_SYNONYMS[wanted] ?? null;
}

/** The header and the records after it, or why the file cannot be read. */
function readCsv(
  csv: string
):
  | { header: string[]; records: CsvLine[]; error: null }
  | { error: CsvFileError } {
  const { lines, errors } = parseCsvLines(csv);
  if (errors.some((e) => e.type === "Quotes")) {
    return { error: { code: "unreadable-file" } };
  }
  const [header, ...records] = lines;
  if (!header || !records.length) return { error: { code: "empty-file" } };
  const names = header.cells.map(normalize).filter(Boolean);
  if (new Set(names).size !== names.length) {
    return { error: { code: "duplicate-column" } };
  }
  // A missing cell must never become a blank that clears a mapping or a balance.
  const invalid = records.find(
    ({ cells }) => cells.length !== header.cells.length
  );
  if (invalid) {
    return { error: { code: "wrong-column-count", line: invalid.line } };
  }
  return { header: header.cells, records, error: null };
}

// Header names other systems export, in the order they are tried. A column
// is used once, so "Account" names the number when both could match.
const CHART_COLUMN_ALIASES = {
  number: [
    "account number",
    "account code",
    "account no",
    "account num",
    "acct number",
    "acct code",
    "acct no",
    "gl account",
    "gl account number",
    "gl code",
    "code",
    "number",
    "no",
    "account",
    // Some exports include an internal record ID alongside the GL code.
    "account id"
  ],
  name: [
    "account name",
    "name",
    "account description",
    "account title",
    "description",
    "title",
    "full name"
  ],
  class: [
    "class",
    "account class",
    "account type",
    "category",
    "account category",
    "classification",
    "type"
  ],
  type: [
    "account subtype",
    "subtype",
    "sub type",
    "detail type",
    "account detail type",
    "type"
  ],
  group: [
    "group",
    "group name",
    "account group",
    "parent grouping",
    "parent group",
    "grouping",
    "parent account",
    "parent",
    "report group"
  ],
  cashFlowCategory: ["cash flow category", "cashflowcategory"],
  status: ["status", "active", "is active", "account status"]
} as const;

type ChartField = keyof typeof CHART_COLUMN_ALIASES;

const CHART_FIELD_LABELS: Record<"number" | "name" | "group", string> = {
  number: "Account Number",
  name: "Account Name",
  group: "Group"
};

/** The column index of each field: the first unused header that matches. */
function matchColumns(header: string[]) {
  const columns: Partial<Record<ChartField, number>> = {};
  const used = new Set<number>();
  for (const field of Object.keys(CHART_COLUMN_ALIASES) as ChartField[]) {
    for (const alias of CHART_COLUMN_ALIASES[field]) {
      const index = header.findIndex((h, i) => !used.has(i) && h === alias);
      if (index !== -1) {
        columns[field] = index;
        used.add(index);
        break;
      }
    }
  }
  return columns;
}

const INACTIVE = new Set(["inactive", "archived", "false", "no", "0"]);

// Sage 50 US CHART.CSV exports a numeric type and no parent group.
// Keep these numbers scoped to its headers. Other exports use different codes.
const SAGE_CHART_TYPES = new Map<string, [AccountType, string]>([
  ["0", ["Cash", "Cash & Bank"]],
  ["1", ["Accounts Receivable", "Receivables"]],
  ["2", ["Inventory", "Inventory & Stock"]],
  ["3", ["Accounts Receivable", "Receivable Retainage"]],
  ["4", ["Other Current Asset", "Current Assets"]],
  ["5", ["Fixed Asset", "Property, Plant & Equipment"]],
  ["6", ["Accumulated Depreciation", "Property, Plant & Equipment"]],
  ["8", ["Other Asset", "Other Assets"]],
  ["10", ["Accounts Payable", "Payables"]],
  ["11", ["Accounts Payable", "Payable Retainage"]],
  ["12", ["Other Current Liability", "Current Liabilities"]],
  ["14", ["Long Term Liability", "Long-Term Liabilities"]],
  ["16", ["Equity - No Close", "Equity"]],
  ["18", ["Retained Earnings", "Equity"]],
  ["19", ["Equity - Close", "Equity"]],
  ["21", ["Income", "Revenue"]],
  ["23", ["Cost of Goods Sold", "Cost of Goods Sold"]],
  ["24", ["Expense", "Operating Expenses"]]
]);

/** The customer's chart of accounts: one row per account. */
export function parseChartCsv(csv: string): CsvResult<ChartImportRow> {
  const file = readCsv(csv);
  if (file.error) return { rows: null, errors: [file.error] };
  const header = file.header.map(normalize);
  const columns = matchColumns(header);
  const sage =
    columns.number !== undefined &&
    header[columns.number] === "account id" &&
    columns.name !== undefined &&
    header[columns.name] === "account description" &&
    columns.class !== undefined &&
    header[columns.class] === "account type";
  const inactive = sage ? header.indexOf("inactive") : -1;
  const missing = (["number", "name", "group"] as const)
    .filter(
      (field) => columns[field] === undefined && !(sage && field === "group")
    )
    .map((field) => CHART_FIELD_LABELS[field]);
  if (missing.length > 0) {
    return {
      rows: null,
      errors: [{ code: "missing-columns", columns: missing }]
    };
  }
  const errors: AccountImportCsvError[] = [];
  const rows: ChartImportRow[] = [];
  for (const { line, cells } of file.records) {
    const read = (field: ChartField) => {
      const index = columns[field];
      return index === undefined ? "" : (cells[index] ?? "");
    };
    // An inactive account in the export is not part of the new chart.
    if (INACTIVE.has(normalize(read("status")))) continue;
    if (inactive !== -1) {
      const flag = normalize(cells[inactive] ?? "");
      if (flag === "true") continue;
      if (flag !== "false") {
        errors.push({ code: "invalid-inactive", line });
        continue;
      }
    }
    const number = read("number");
    const name = read("name");
    const classValue = read("class");
    const sageType = sage ? SAGE_CHART_TYPES.get(classValue) : undefined;
    if (sage && !sageType && /^\d+$/.test(classValue)) {
      errors.push({ code: "invalid-class", line, value: classValue });
      continue;
    }
    const group = read("group") || sageType?.[1] || "";
    if (!number) errors.push({ code: "missing-number", line });
    if (!name) errors.push({ code: "missing-name", line });
    if (!group) errors.push({ code: "missing-group", line });

    // Exports often put a type ("Bank") in the class column.
    const namedClass = classValue ? normalizeAccountClass(classValue) : null;
    const typeInClass =
      sageType?.[0] ??
      (classValue && !namedClass ? normalizeAccountType(classValue) : null);
    const accountClass =
      namedClass ?? (typeInClass ? classOfAccountType(typeInClass) : null);
    if (classValue && !accountClass) {
      errors.push({ code: "invalid-class", line, value: classValue });
    }
    // A detail type Carbon has no type for falls back to the class's default.
    const typeValue = read("type");
    const accountType: AccountType | null =
      (typeValue ? normalizeAccountType(typeValue) : null) ?? typeInClass;

    if (!number || !name || !group) continue;
    const row: ChartImportRow = {
      line,
      number,
      name,
      class: accountClass,
      accountType,
      group
    };
    if (columns.cashFlowCategory !== undefined) {
      const value = read("cashFlowCategory");
      row.cashFlowCategory =
        CASH_FLOW_CATEGORIES.find(
          (category) => normalize(category) === normalize(value)
        ) ?? null;
      if (value && !row.cashFlowCategory) {
        errors.push({ code: "invalid-cash-flow-category", line, value });
      }
    }
    rows.push(row);
  }

  if (!rows.length && !errors.length) errors.push({ code: "empty-file" });
  return errors.length > 0 ? { rows: null, errors } : { rows, errors: null };
}

/** The default accounts file: one row per default role, with the number of
 *  the customer's account that takes it. */
export function parseDefaultsCsv(csv: string): CsvResult<DefaultImportRow> {
  const file = readCsv(csv);
  if (file.error) return { rows: null, errors: [file.error] };
  // The key is what the template writes; a hand-made file may name the
  // default by its label instead.
  const header = file.header.map(normalize);
  const keyIndex = [header.indexOf("key"), header.indexOf("default")].find(
    (i) => i !== -1
  );
  const numberIndex = header.indexOf("account number");
  if (keyIndex === undefined || numberIndex === -1) {
    return {
      rows: null,
      errors: [
        {
          code: "missing-columns",
          columns: [
            ...(keyIndex === undefined ? ["Key"] : []),
            ...(numberIndex === -1 ? ["Account Number"] : [])
          ]
        }
      ]
    };
  }
  const errors: AccountImportCsvError[] = [];
  const rows: DefaultImportRow[] = [];
  for (const { line, cells } of file.records) {
    const key = cells[keyIndex] ?? "";
    if (!key) {
      errors.push({ code: "missing-key", line });
      continue;
    }
    rows.push({ line, key, number: cells[numberIndex] || null });
  }

  return errors.length > 0 ? { rows: null, errors } : { rows, errors: null };
}

// Lease liabilities

// The lessee's Lease Liabilities report (ASC 842-20-50), pure: the balances
// and maturity analysis per leased asset, and the lease cost for a period.
// `getLeaseLiabilities` (accounting.service.ts) reads the rows and calls these.

type LesseeClassification = Database["public"]["Enums"]["lesseeClassification"];
type CapitalizedClassification = Exclude<LesseeClassification, "Short-Term">;

/** How many fiscal years the maturity analysis lists before "Thereafter". */
export const LEASE_MATURITY_YEARS = 5;

/** The current portion is the principal of this many schedule lines (one
 *  year of monthly lines) after `asOf`. */
const CURRENT_PORTION_LINES = 12;

/** One leased asset (a lease component), with its lease's terms. */
export type LeaseLiabilityLease = {
  /** `lease.id`. */
  id: string;
  /** `leaseLine.id`: the schedule lines and payments are the asset's. */
  leaseLineId: string;
  /** The readable lease number. */
  leaseId: string;
  name: string;
  /** The leased asset's description. */
  asset: string;
  supplierName: string | null;
  /** The lease's status. */
  status: Database["public"]["Enums"]["leaseStatus"];
  classification: LesseeClassification | null;
  commencementDate: string;
  /** The day the asset left the books — its Termination or Purchase event —
   *  or null while it has not. An asset of an Active lease can end on its
   *  own, so this is never the lease's end date. */
  endedOn: string | null;
  /** Annual percentage points (6 = 6 %). */
  discountRate: number;
  initialLiability: number | null;
  initialRouAsset: number | null;
};

/** The lease columns `leaseLiabilityAssets` reads. */
export type LeaseLiabilityLeaseRow = {
  id: string;
  leaseId: string;
  name: string;
  supplierName: string | null;
  status: Database["public"]["Enums"]["leaseStatus"];
  commencementDate: string;
  discountRate: number;
};

/** The leased-asset (`leaseLine`) columns `leaseLiabilityAssets` reads. */
export type LeaseLiabilityAssetRow = {
  id: string;
  leaseId: string;
  description: string;
  status: Database["public"]["Enums"]["leaseLineStatus"];
  lesseeClassification: LesseeClassification | null;
  initialLiability: number | null;
  initialRouAsset: number | null;
};

/** A `leaseEvent` row; only Termination and Purchase end an asset. */
export type LeaseLiabilityEvent = {
  leaseLineId: string;
  eventType: Database["public"]["Enums"]["leaseEventType"];
  effectiveDate: string;
};

/**
 * One entry per leased asset whose lease was read, with its lease's terms and
 * its own end: the date of its Termination or Purchase event when the asset
 * is Terminated or Purchased. An asset whose lease is not in `leases` (the
 * caller reads only leases past Draft and not Cancelled) is left out: those
 * assets never were on the books.
 */
export function leaseLiabilityAssets(
  leases: LeaseLiabilityLeaseRow[],
  assets: LeaseLiabilityAssetRow[],
  events: LeaseLiabilityEvent[]
): LeaseLiabilityLease[] {
  const leaseById = new Map(leases.map((lease) => [lease.id, lease]));
  const endedOn = new Map<string, string>();
  for (const event of events) {
    if (event.eventType !== "Termination" && event.eventType !== "Purchase") {
      continue;
    }
    const known = endedOn.get(event.leaseLineId);
    if (!known || event.effectiveDate > known) {
      endedOn.set(event.leaseLineId, event.effectiveDate);
    }
  }
  return assets.flatMap((asset) => {
    const lease = leaseById.get(asset.leaseId);
    if (!lease) return [];
    const ended = asset.status === "Terminated" || asset.status === "Purchased";
    return [
      {
        id: lease.id,
        leaseLineId: asset.id,
        leaseId: lease.leaseId,
        name: lease.name,
        asset: asset.description,
        supplierName: lease.supplierName,
        status: lease.status,
        classification: asset.lesseeClassification,
        commencementDate: lease.commencementDate,
        endedOn: ended ? (endedOn.get(asset.id) ?? null) : null,
        discountRate: lease.discountRate,
        initialLiability: asset.initialLiability,
        initialRouAsset: asset.initialRouAsset
      }
    ];
  });
}

export type LeaseLiabilityScheduleLine = {
  leaseLineId: string;
  periodDate: string;
  principalAmount: number;
  closingLiability: number;
  closingRouAsset: number;
};

export type LeaseLiabilityPayment = {
  leaseLineId: string;
  dueDate: string;
  amount: number;
};

export type LeaseLiabilityRow = {
  id: string;
  leaseLineId: string;
  leaseId: string;
  name: string;
  asset: string;
  supplierName: string | null;
  classification: CapitalizedClassification;
  /** Schedule months after `asOf`. */
  remainingMonths: number;
  discountRate: number;
  liability: number;
  /** Principal the next 12 schedule lines after `asOf` pay down; all of it
   *  when the asset ends within them. */
  currentPortion: number;
  nonCurrentPortion: number;
  netRou: number;
  /** Undiscounted payments still to come, by fiscal year. */
  maturityByFiscalYear: Record<number, number>;
  maturityThereafter: number;
  undiscountedPayments: number;
};

export type LeaseLiabilityTotals = {
  classification: CapitalizedClassification;
  liability: number;
  currentPortion: number;
  nonCurrentPortion: number;
  netRou: number;
  maturityByFiscalYear: Record<number, number>;
  maturityThereafter: number;
  undiscountedPayments: number;
  /** Undiscounted payments − liability. */
  imputedInterest: number;
  /** Years, weighted by liability. Null with no liability. */
  weightedAverageRemainingTermYears: number | null;
  /** Percentage points, weighted by the remaining undiscounted payments. */
  weightedAverageDiscountRate: number | null;
};

export type LeaseLiabilitySummary = {
  asOf: string;
  /** The fiscal years the maturity analysis lists, ascending. */
  fiscalYears: number[];
  rows: LeaseLiabilityRow[];
  totals: LeaseLiabilityTotals[];
};

const CAPITALIZED: CapitalizedClassification[] = ["Operating", "Finance"];

function groupByAsset<T extends { leaseLineId: string }>(rows: T[]) {
  const byAsset = new Map<string, T[]>();
  for (const row of rows) {
    const list = byAsset.get(row.leaseLineId) ?? [];
    list.push(row);
    byAsset.set(row.leaseLineId, list);
  }
  return byAsset;
}

/**
 * The lessee's lease balances as of `asOf`. One row per leased
 * asset classified Operating or Finance whose lease has commenced by `asOf`
 * and that is still on the books: it has schedule months after `asOf`, or it
 * ends after `asOf` (`endedOn`). A Terminated or Purchased asset drops out on
 * its own end date. Its schedule stops at that date, so before it the asset
 * can have no month left and still carry a liability.
 *
 * The balance is the schedule's: the liability and the net ROU are the
 * closing figures of the last month dated on or before `asOf` (before the
 * first month, the amounts at commencement). The current portion is the
 * principal of the next 12 schedule lines — lines, not a 12-month date
 * window, which loses a line whenever the window ends a day short of a month
 * end (as of 28 February in the year before a leap year). An asset that
 * ends within those lines takes its whole liability as current: the end
 * settles what the lines do not pay down. The maturity analysis takes the
 * payment rows that month's closing liability still discounts — those due
 * after it — so the undiscounted total less the liability is the interest the
 * remaining months will charge. It reads due dates, not the rows' status,
 * which is today's and not the status on `asOf`.
 *
 * Years in the maturity analysis are fiscal years (`startMonth`, 1–12): the
 * one the day after `asOf` falls in and the four after it, then
 * "Thereafter".
 */
export function summarizeLeaseLiabilities(
  leases: LeaseLiabilityLease[],
  lines: LeaseLiabilityScheduleLine[],
  payments: LeaseLiabilityPayment[],
  { asOf, startMonth }: { asOf: string; startMonth: number }
): LeaseLiabilitySummary {
  const asOfDate = parseDate(asOf);
  const dayAfter = asOfDate.add({ days: 1 });
  const firstYear = fiscalYearAndPeriodFor(
    dayAfter.year,
    dayAfter.month,
    startMonth
  ).fiscalYear;
  const fiscalYears = Array.from(
    { length: LEASE_MATURITY_YEARS },
    (_, index) => firstYear + index
  );
  const lastYear = fiscalYears[fiscalYears.length - 1] ?? firstYear;

  const linesByAsset = groupByAsset(lines);
  const paymentsByAsset = groupByAsset(payments);

  const rows: LeaseLiabilityRow[] = [];
  for (const lease of leases) {
    const classification = lease.classification;
    if (classification !== "Operating" && classification !== "Finance") {
      continue;
    }
    if (lease.initialLiability === null) continue;
    if (lease.status === "Draft" || lease.status === "Cancelled") continue;
    if (lease.commencementDate > asOf) continue;
    if (lease.endedOn !== null && lease.endedOn <= asOf) continue;

    const schedule = [...(linesByAsset.get(lease.leaseLineId) ?? [])].sort(
      (a, b) =>
        a.periodDate < b.periodDate ? -1 : a.periodDate > b.periodDate ? 1 : 0
    );
    const remaining = schedule.filter((line) => line.periodDate > asOf);
    if (remaining.length === 0 && lease.endedOn === null) continue;
    const last = schedule.filter((line) => line.periodDate <= asOf).at(-1);

    const liability = last ? last.closingLiability : lease.initialLiability;
    const netRou = last
      ? last.closingRouAsset
      : (lease.initialRouAsset ?? lease.initialLiability);

    // Accumulate at full precision; round once per figure.
    const nextYear = remaining.slice(0, CURRENT_PORTION_LINES);
    const lastOfYear = nextYear.at(-1);
    const endsWithinYear =
      lease.endedOn !== null &&
      (nextYear.length < CURRENT_PORTION_LINES ||
        (lastOfYear !== undefined && lease.endedOn <= lastOfYear.periodDate));
    const principalNextYear = endsWithinYear
      ? liability
      : nextYear.reduce((sum, line) => sum + line.principalAmount, 0);
    const currentPortion = round(
      Math.min(Math.max(principalNextYear, 0), liability)
    );

    const maturity: Record<number, number> = {};
    let thereafter = 0;
    let undiscounted = 0;
    for (const payment of paymentsByAsset.get(lease.leaseLineId) ?? []) {
      if (last && payment.dueDate <= last.periodDate) continue;
      const { fiscalYear } = fiscalYearAndPeriodFor(
        Number(payment.dueDate.slice(0, 4)),
        Number(payment.dueDate.slice(5, 7)),
        startMonth
      );
      undiscounted += payment.amount;
      if (fiscalYear > lastYear) {
        thereafter += payment.amount;
        continue;
      }
      // A payment the closing liability still holds that fell due between
      // that month end and `asOf` belongs to the first year.
      const year = Math.max(fiscalYear, firstYear);
      maturity[year] = (maturity[year] ?? 0) + payment.amount;
    }
    for (const year of Object.keys(maturity)) {
      maturity[Number(year)] = round(maturity[Number(year)] ?? 0);
    }

    rows.push({
      id: lease.id,
      leaseLineId: lease.leaseLineId,
      leaseId: lease.leaseId,
      name: lease.name,
      asset: lease.asset,
      supplierName: lease.supplierName,
      classification,
      remainingMonths: remaining.length,
      discountRate: lease.discountRate,
      liability: round(liability),
      currentPortion,
      nonCurrentPortion: round(liability - currentPortion),
      netRou: round(netRou),
      maturityByFiscalYear: maturity,
      maturityThereafter: round(thereafter),
      undiscountedPayments: round(undiscounted)
    });
  }

  rows.sort((a, b) =>
    a.leaseId < b.leaseId
      ? -1
      : a.leaseId > b.leaseId
        ? 1
        : a.asset.localeCompare(b.asset)
  );

  const totals = CAPITALIZED.map((classification): LeaseLiabilityTotals => {
    const group = rows.filter((row) => row.classification === classification);
    const sum = (pick: (row: LeaseLiabilityRow) => number) =>
      group.reduce((total, row) => total + pick(row), 0);
    const liability = sum((row) => row.liability);
    const undiscounted = sum((row) => row.undiscountedPayments);
    const maturity: Record<number, number> = {};
    for (const year of fiscalYears) {
      maturity[year] = round(sum((row) => row.maturityByFiscalYear[year] ?? 0));
    }
    return {
      classification,
      liability: round(liability),
      currentPortion: round(sum((row) => row.currentPortion)),
      nonCurrentPortion: round(sum((row) => row.nonCurrentPortion)),
      netRou: round(sum((row) => row.netRou)),
      maturityByFiscalYear: maturity,
      maturityThereafter: round(sum((row) => row.maturityThereafter)),
      undiscountedPayments: round(undiscounted),
      imputedInterest: round(undiscounted - liability),
      weightedAverageRemainingTermYears:
        liability > 0
          ? round(
              sum((row) => row.liability * row.remainingMonths) / liability / 12
            )
          : null,
      weightedAverageDiscountRate:
        undiscounted > 0
          ? round(
              sum((row) => row.discountRate * row.undiscountedPayments) /
                undiscounted
            )
          : null
    };
  });

  return { asOf, fiscalYears, rows, totals };
}

export type LeaseCostScheduleRow = {
  /** The asset (`leaseLine.id`) the row's schedule line belongs to. */
  leaseLineId: string;
  type: Database["public"]["Enums"]["revenueScheduleType"];
  amount: number;
};

export type LeaseCostInvoiceLine = {
  /** The asset of the line's payment row; null for a variable charge. */
  leaseLineId: string | null;
  leasePaymentId: string | null;
  /** The line's amount in base currency, before tax. */
  amount: number;
};

export type LeaseCostSummary = {
  operatingLeaseCost: number;
  financeAmortization: number;
  financeInterest: number;
  shortTermLeaseCost: number;
  variableLeaseCost: number;
  /** Fixed payments of Operating leases: amounts in the liability. */
  cashPaidOperating: number;
  /** Fixed payments of Finance leases: amounts in the liability. */
  cashPaidFinance: number;
};

/**
 * Lease cost for a period (ASC 842-20-50-4), from the lease rows the lease
 * run posted (`scheduleRows`) and the posted purchase invoice Lease lines
 * (`invoiceLines`), both already limited to the period. An Operating lease's
 * Interest and Amortization rows are one straight-line cost; a Finance
 * lease's are its interest and its ROU amortization. A Lease line with no
 * payment row is a variable charge; one with a payment row is the cost of a
 * Short-Term lease, else cash paid for an amount in the liability.
 */
export function summarizeLeaseCosts(
  classificationByAsset: Map<string, LesseeClassification>,
  scheduleRows: LeaseCostScheduleRow[],
  invoiceLines: LeaseCostInvoiceLine[]
): LeaseCostSummary {
  const totals = {
    operatingLeaseCost: 0,
    financeAmortization: 0,
    financeInterest: 0,
    shortTermLeaseCost: 0,
    variableLeaseCost: 0,
    cashPaidOperating: 0,
    cashPaidFinance: 0
  };
  for (const row of scheduleRows) {
    const classification = classificationByAsset.get(row.leaseLineId);
    if (classification === "Operating") {
      totals.operatingLeaseCost += row.amount;
    } else if (classification === "Finance") {
      if (row.type === "Interest") totals.financeInterest += row.amount;
      if (row.type === "Amortization") totals.financeAmortization += row.amount;
    }
  }
  for (const line of invoiceLines) {
    if (!line.leasePaymentId || !line.leaseLineId) {
      totals.variableLeaseCost += line.amount;
      continue;
    }
    const classification = classificationByAsset.get(line.leaseLineId);
    if (classification === "Short-Term") {
      totals.shortTermLeaseCost += line.amount;
    } else if (classification === "Operating") {
      totals.cashPaidOperating += line.amount;
    } else if (classification === "Finance") {
      totals.cashPaidFinance += line.amount;
    }
  }
  return {
    operatingLeaseCost: round(totals.operatingLeaseCost),
    financeAmortization: round(totals.financeAmortization),
    financeInterest: round(totals.financeInterest),
    shortTermLeaseCost: round(totals.shortTermLeaseCost),
    variableLeaseCost: round(totals.variableLeaseCost),
    cashPaidOperating: round(totals.cashPaidOperating),
    cashPaidFinance: round(totals.cashPaidFinance)
  };
}

/**
 * The last date a manual reversal can take: the end of the current month, or
 * of the original's month when that is later. A run may not end after the
 * current month either (`futureRunPeriodError`).
 */
export function latestReversalDate(originalDate: string, today: string) {
  const later = originalDate > today ? originalDate : today;
  return endOfMonth(parseDate(later.slice(0, 10))).toString();
}

/**
 * Why a manual reversal cannot be dated `date` (YYYY-MM-DD, checked by the
 * operation's input), or null when it can: not before the original's posting date (that would undo the entry in a
 * period it never touched), and not after `latestReversalDate`.
 */
export function reversalDateRefusal(
  date: string,
  { originalDate, today }: { originalDate: string; today: string }
): string | null {
  if (date < originalDate) {
    return `The reversal date cannot be before the entry's posting date (${originalDate}).`;
  }
  const latest = latestReversalDate(originalDate, today);
  if (date > latest) {
    return `The reversal date cannot be after ${latest}.`;
  }
  return null;
}

/**
 * The dates an account's ledger drawer reads, from its statement's parsed URL
 * params, so it shows the window the statement does. The income statement's
 * is the report's default range ending on the end date; the balance sheet is
 * as of the end date, from inception. The end date defaults to the company's
 * today, read only then.
 */
export async function ledgerDrawerDates(
  statement: "incomeStatement" | "balanceSheet",
  report: { startDate?: string; endDate?: string } | null,
  companyToday: () => Promise<string>
): Promise<{ startDate: string | null; endDate: string }> {
  const endDate = report?.endDate ?? (await companyToday());
  if (statement === "balanceSheet") return { startDate: null, endDate };
  return {
    startDate: report?.startDate ?? defaultReportRange(endDate).startDate,
    endDate
  };
}

/** The most rows one download of a close report holds. */
export const REPORT_EXPORT_LIMIT = 100_000;

/** What a Sales Detail row is. A void is the reversal of any of the others. */
export const salesDetailTypes = [
  "Invoice",
  "Credit Memo",
  "Debit Memo",
  "Void"
] as const;
export type SalesDetailType = (typeof salesDetailTypes)[number];

/** The Sales Detail amounts that add up, in base currency. */
export const salesDetailAmounts = [
  "discountAmount",
  "netSales",
  "addOns",
  "freight",
  "tax",
  "total"
] as const;
export type SalesDetailAmount = (typeof salesDetailAmounts)[number];

/**
 * What moved work in progress, in the order the Production report shows it.
 * Every line of the WIP account has exactly one.
 */
export const wipMovements = [
  "Materials Issued",
  "Labor",
  "Machine",
  "Overhead",
  "Outside Processing",
  "Received to Stock",
  "Transferred to Asset",
  "Scrapped",
  "Variance at Close",
  "Opening at Cutover",
  "Other",
  "Not on a Job"
] as const;
export type WipMovement = (typeof wipMovements)[number];

/** Why a job, its movement or a time entry is on the Production exceptions
 *  list. */
export const productionExceptionTypes = [
  "Material Without Cost",
  "Receipt Without Cost",
  "Time Without Cost",
  "Time Not Posted",
  "Scrap Not Posted",
  "Closed Job With WIP"
] as const;
export type ProductionExceptionType = (typeof productionExceptionTypes)[number];

const reportCollator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base"
});

const isBlank = (value: unknown) =>
  value === null || value === undefined || value === "";

/** Orders a blank after every value. */
function compareReportValues(left: unknown, right: unknown): number {
  if (isBlank(left) || isBlank(right)) {
    return Number(isBlank(left)) - Number(isBlank(right));
  }
  return typeof left === "number" && typeof right === "number"
    ? left - right
    : reportCollator.compare(String(left), String(right));
}

function matchesReportFilter(
  value: unknown,
  { operator, value: wanted = "" }: ReportFilter
): boolean {
  if (operator === "neq") return String(value ?? "") !== wanted;
  if (value === null || value === undefined) return false;
  const compare = (bound: string) =>
    typeof value === "number"
      ? value - Number(bound)
      : // Dates are `YYYY-MM-DD`, so string order is chronological.
        Number(String(value) > bound) - Number(String(value) < bound);
  switch (operator) {
    case "eq":
      return String(value) === wanted;
    case "in":
      return wanted.split(",").includes(String(value));
    case "gt":
      return compare(wanted) > 0;
    case "gte":
      return compare(wanted) >= 0;
    case "lt":
      return compare(wanted) < 0;
    case "lte":
      return compare(wanted) <= 0;
    case "startsWith":
      return String(value).toLowerCase().startsWith(wanted.toLowerCase());
    case "between": {
      const [from, to] = wanted.split(",");
      return (!from || compare(from) >= 0) && (!to || compare(to) <= 0);
    }
    default:
      return false;
  }
}

const REPORT_FILTER_OPERATORS: ReadonlySet<string> = new Set([
  "eq",
  "neq",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "startsWith",
  "between"
]);

export type ReportFilter = {
  column: string;
  operator: string;
  value?: string;
};
export type ReportSort = { sortBy: string; sortAsc: boolean };

/**
 * The first filter or sort a close report cannot apply, as a message, or
 * null. A report refuses it: ignoring it would return an unfiltered total.
 */
export function reportQueryError(
  query: { filters?: ReportFilter[]; sorts?: ReportSort[] },
  columns: readonly string[]
): string | null {
  for (const { column, operator, value } of query.filters ?? []) {
    if (!columns.includes(column)) return `Cannot filter by ${column}`;
    if (!REPORT_FILTER_OPERATORS.has(operator)) {
      return `Invalid filter operator: ${operator}`;
    }
    if (!value) return `The filter on ${column} has no value`;
  }
  const sort = query.sorts?.find(({ sortBy }) => !columns.includes(sortBy));
  return sort ? `Cannot sort by ${sort.sortBy}` : null;
}

/**
 * The rows of a close report that match the search and the filters, in the
 * order of `sorts`, a row without the value last. Without sorts the rows keep
 * the order they came in.
 */
export function queryReportRows<T extends Record<string, unknown>>(
  rows: T[],
  query: {
    search?: string | null;
    filters?: ReportFilter[];
    sorts?: ReportSort[];
  },
  searchable: (row: T) => (string | null | undefined)[]
): T[] {
  const words = (query.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const filters = query.filters ?? [];
  const sorts = query.sorts ?? [];
  const matching =
    words.length === 0 && filters.length === 0
      ? rows
      : rows.filter((row) => {
          if (
            !filters.every((filter) =>
              matchesReportFilter(row[filter.column], filter)
            )
          ) {
            return false;
          }
          if (words.length === 0) return true;
          const text = searchable(row).join(" ").toLowerCase();
          return words.every((word) => text.includes(word));
        });
  if (sorts.length === 0) return matching;
  return matching.toSorted((a, b) => {
    for (const { sortBy, sortAsc } of sorts) {
      const order = compareReportValues(a[sortBy], b[sortBy]);
      if (order === 0) continue;
      const hasBlank = isBlank(a[sortBy]) || isBlank(b[sortBy]);
      return sortAsc || hasBlank ? order : -order;
    }
    return 0;
  });
}

/** One page of a close report's rows, with how many match in all. */
export function reportPage<T>(
  rows: T[],
  { limit, offset }: { limit?: number; offset: number }
): { rows: T[]; count: number } {
  return {
    rows: rows.slice(offset, limit === undefined ? undefined : offset + limit),
    count: rows.length
  };
}

export type ReportFilterOption = { value: string; label: string };

/** The distinct values of a column with their labels, for a filter's list. */
export function reportFilterOptions<T>(
  rows: T[],
  value: (row: T) => string | null,
  label: (row: T) => string | null
): ReportFilterOption[] {
  const options = new Map<string, string>();
  for (const row of rows) {
    const id = value(row);
    if (id && !options.has(id)) options.set(id, label(row) ?? id);
  }
  return [...options]
    .map(([id, name]) => ({ value: id, label: name }))
    .sort((a, b) => reportCollator.compare(a.label, b.label));
}

/** `-n`, without the negative zero a formatter shows as "-0". */
const negate = (amount: number) => (amount === 0 ? 0 : -amount);

const sumBy = <T>(rows: T[], amount: (row: T) => number) =>
  round(rows.reduce((sum, row) => sum + amount(row), 0));

export type SalesDetailShipment = {
  id: string;
  shipmentId: string;
  postingDate: string;
};

/** A posted sales invoice, as the Sales Detail report reads it. */
export type SalesDetailInvoice = {
  id: string;
  invoiceId: string;
  customerId: string;
  customerName: string | null;
  customerReference: string | null;
  dateIssued: string | null;
  postingDate: string;
  /** The day its void posted; null while the invoice stands. */
  voidDate: string | null;
  currencyCode: string;
  exchangeRate: number;
  headerShipping: number;
  lines: SalesDetailInvoiceLine[];
  /** The shipment it was made from, or that its posting made. */
  shipments: SalesDetailShipment[];
};

export type SalesDetailInvoiceLine = SalesPostingAmountsInput & {
  id: string;
  invoiceLineType: string;
  itemId: string | null;
  itemReadableId: string | null;
  itemName: string | null;
  description: string | null;
  unitOfMeasureCode: string | null;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  locationId: string | null;
  locationName: string | null;
  /** The posted shipments of its order line. */
  orderShipments: SalesDetailShipment[];
};

/** A posted customer memo, as the Sales Detail report reads it. */
export type SalesDetailMemo = {
  id: string;
  memoId: string;
  direction: "Credit" | "Debit";
  customerId: string;
  customerName: string | null;
  reference: string | null;
  memoDate: string | null;
  postingDate: string;
  voidDate: string | null;
  currencyCode: string;
  exchangeRate: number;
  /** In the memo's currency, tax included. */
  amount: number;
  taxAmount: number;
  salesReturnOrderId: string | null;
  salesReturnOrderNumber: string | null;
};

export type SalesDetailRow = {
  id: string;
  type: SalesDetailType;
  documentType: "Invoice" | "Memo";
  documentId: string;
  documentNumber: string;
  customerId: string;
  customerName: string | null;
  customerReference: string | null;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  salesReturnOrderId: string | null;
  salesReturnOrderNumber: string | null;
  invoiceDate: string | null;
  postingDate: string;
  shipDate: string | null;
  shipmentId: string | null;
  shipmentNumber: string | null;
  shipmentCount: number;
  /** Every shipment behind `shipDate`, as text for the download. */
  shipments: string | null;
  lineType: string | null;
  itemId: string | null;
  itemReadableId: string | null;
  itemName: string | null;
  description: string | null;
  locationId: string | null;
  locationName: string | null;
  quantity: number | null;
  unitOfMeasureCode: string | null;
  unitPrice: number | null;
  discountPercent: number | null;
  currencyCode: string;
  exchangeRate: number;
  /** The row's total in the document's own currency. */
  documentTotal: number;
} & Record<SalesDetailAmount, number>;

type ReportPeriod = { startDate: string; endDate: string };

const inPeriod = (date: string | null, period: ReportPeriod) =>
  date !== null && date >= period.startDate && date <= period.endDate;

/**
 * The shipments an invoice line bills: the invoice's own when it has one,
 * else its order line's posted shipments up to the invoice's posting date.
 * Newest first.
 */
export function salesDetailShipments(
  postingDate: string,
  invoiceShipments: SalesDetailShipment[],
  orderShipments: SalesDetailShipment[]
): SalesDetailShipment[] {
  const shipments = invoiceShipments.length
    ? invoiceShipments
    : orderShipments.filter((shipment) => shipment.postingDate <= postingDate);
  return shipments.toSorted(
    (a, b) =>
      b.postingDate.localeCompare(a.postingDate) ||
      reportCollator.compare(b.shipmentId, a.shipmentId)
  );
}

/** The row that takes `row` back, on the day its void posted. */
function voidedRow(row: SalesDetailRow, voidDate: string): SalesDetailRow {
  const reversed = {
    ...row,
    id: `void:${row.id}`,
    type: "Void" as const,
    postingDate: voidDate,
    quantity: row.quantity === null ? null : negate(row.quantity),
    documentTotal: negate(row.documentTotal)
  };
  for (const key of salesDetailAmounts) reversed[key] = negate(row[key]);
  return reversed;
}

/**
 * One invoice's rows in the period: a row per line on its posting date, and
 * the reversal of each on the day it was voided. Amounts are the ones its
 * posting booked (`roundSalesPostingAmounts`), so they agree to the cent.
 */
export function salesDetailInvoiceRows(
  invoice: SalesDetailInvoice,
  period: ReportPeriod
): SalesDetailRow[] {
  const headerShipping = allocateSalesHeaderShipping(
    invoice.lines,
    invoice.lines.some((line) => line.invoiceLineType !== "Comment")
      ? invoice.headerShipping
      : 0
  );
  return invoice.lines.flatMap((line) => {
    if (line.invoiceLineType === "Comment") return [];
    const allocatedHeaderShipping = headerShipping.get(line.id) ?? 0;
    const posted = roundSalesPostingAmounts({
      ...line,
      allocatedHeaderShipping
    });
    const merchandise = line.quantity * (line.unitPrice ?? 0);
    const netSales = round(merchandise * (1 - (line.discountPercent ?? 0)));
    const shipments = salesDetailShipments(
      invoice.postingDate,
      invoice.shipments,
      line.orderShipments
    );
    const row: SalesDetailRow = {
      id: line.id,
      type: "Invoice",
      documentType: "Invoice",
      documentId: invoice.id,
      documentNumber: invoice.invoiceId,
      customerId: invoice.customerId,
      customerName: invoice.customerName,
      customerReference: invoice.customerReference,
      salesOrderId: line.salesOrderId,
      salesOrderNumber: line.salesOrderNumber,
      salesReturnOrderId: null,
      salesReturnOrderNumber: null,
      invoiceDate: invoice.dateIssued,
      postingDate: invoice.postingDate,
      shipDate: shipments[0]?.postingDate ?? null,
      shipmentId: shipments[0]?.id ?? null,
      shipmentNumber: shipments[0]?.shipmentId ?? null,
      shipmentCount: shipments.length,
      shipments:
        shipments
          .map((shipment) => `${shipment.shipmentId} ${shipment.postingDate}`)
          .join("; ") || null,
      lineType: line.invoiceLineType,
      itemId: line.itemId,
      itemReadableId: line.itemReadableId,
      itemName: line.itemName,
      description: line.description,
      locationId: line.locationId,
      locationName: line.locationName,
      quantity: line.quantity,
      unitOfMeasureCode: line.unitOfMeasureCode,
      unitPrice: line.unitPrice ?? 0,
      discountPercent: line.discountPercent ?? 0,
      discountAmount: round(round(merchandise) - netSales),
      netSales,
      // What is left of the posted sales amount, so the two add up to it.
      addOns: round(posted.salesRevenueBase - netSales),
      freight: posted.shippingRevenueBase,
      tax: posted.salesTaxBase,
      total: posted.grossReceivableBase,
      currencyCode: invoice.currencyCode,
      exchangeRate: invoice.exchangeRate,
      documentTotal: round(posted.grossReceivableBase * invoice.exchangeRate)
    };
    return [
      ...(inPeriod(invoice.postingDate, period) ? [row] : []),
      ...(invoice.voidDate && inPeriod(invoice.voidDate, period)
        ? [voidedRow(row, invoice.voidDate)]
        : [])
    ];
  });
}

/** One memo's rows in the period. A credit memo takes sales back. */
export function salesDetailMemoRows(
  memo: SalesDetailMemo,
  period: ReportPeriod
): SalesDetailRow[] {
  const sign = memo.direction === "Credit" ? -1 : 1;
  const total = toBaseAmount(memo.amount, memo.exchangeRate);
  const tax = toBaseAmount(memo.taxAmount, memo.exchangeRate);
  const signed = (amount: number) => (amount === 0 ? 0 : sign * amount);
  const row: SalesDetailRow = {
    id: memo.id,
    type: memo.direction === "Credit" ? "Credit Memo" : "Debit Memo",
    documentType: "Memo",
    documentId: memo.id,
    documentNumber: memo.memoId,
    customerId: memo.customerId,
    customerName: memo.customerName,
    customerReference: memo.reference,
    salesOrderId: null,
    salesOrderNumber: null,
    salesReturnOrderId: memo.salesReturnOrderId,
    salesReturnOrderNumber: memo.salesReturnOrderNumber,
    invoiceDate: memo.memoDate,
    postingDate: memo.postingDate,
    shipDate: null,
    shipmentId: null,
    shipmentNumber: null,
    shipmentCount: 0,
    shipments: null,
    lineType: null,
    itemId: null,
    itemReadableId: null,
    itemName: null,
    description: null,
    locationId: null,
    locationName: null,
    quantity: null,
    unitOfMeasureCode: null,
    unitPrice: null,
    discountPercent: null,
    discountAmount: 0,
    netSales: signed(round(total - tax)),
    addOns: 0,
    freight: 0,
    tax: signed(tax),
    total: signed(total),
    currencyCode: memo.currencyCode,
    exchangeRate: memo.exchangeRate,
    documentTotal: signed(memo.amount)
  };
  return [
    ...(inPeriod(memo.postingDate, period) ? [row] : []),
    ...(memo.voidDate && inPeriod(memo.voidDate, period)
      ? [voidedRow(row, memo.voidDate)]
      : [])
  ];
}

export type SalesDetailTotals = Record<SalesDetailAmount, number>;

/** The rows' amounts, added up in base currency. */
export function salesDetailTotals(
  rows: SalesDetailTotals[]
): SalesDetailTotals {
  const totals = Object.fromEntries(
    salesDetailAmounts.map((key) => [key, sumBy(rows, (row) => row[key])])
  );
  return totals as SalesDetailTotals;
}

/** What the Sales Detail filters offer: the values of the whole period. */
export const salesDetailOptions = (rows: SalesDetailRow[]) => ({
  customers: reportFilterOptions(
    rows,
    (row) => row.customerId,
    (row) => row.customerName
  ),
  items: reportFilterOptions(
    rows,
    (row) => row.itemId,
    (row) => row.itemReadableId
  ),
  salesOrders: reportFilterOptions(
    rows,
    (row) => row.salesOrderId,
    (row) => row.salesOrderNumber
  ),
  locations: reportFilterOptions(
    rows,
    (row) => row.locationId,
    (row) => row.locationName
  ),
  currencies: reportFilterOptions(
    rows,
    (row) => row.currencyCode,
    (row) => row.currencyCode
  )
});

export type SalesDetailCustomer = SalesDetailTotals & {
  customerId: string;
  customerName: string | null;
  /** Documents, not rows: an invoice and its void are one. */
  documents: number;
};

/** The totals of each customer, by name. */
export function salesDetailByCustomer(
  rows: SalesDetailRow[]
): SalesDetailCustomer[] {
  return [...Map.groupBy(rows, (row) => row.customerId)]
    .map(([customerId, customerRows]) => ({
      customerId,
      customerName: customerRows[0]!.customerName,
      documents: new Set(customerRows.map((row) => row.documentId)).size,
      ...salesDetailTotals(customerRows)
    }))
    .sort((a, b) => compareReportValues(a.customerName, b.customerName));
}

/** A figure of a report against the same figure in the ledger. */
export type TieOutLine = { report: number; ledger: number; difference: number };

export function tieOutLine(report: number, ledger: number): TieOutLine {
  return {
    report: round(report),
    ledger: round(ledger),
    difference: round(report - ledger)
  };
}

/** Ledger movement on one account from one journal source. */
export type TieOutSource = { sourceType: string; amount: number };

/** One ledger account: what the report explains of its movement, what other
 *  journal sources posted to it, and the Trial Balance's own figure. */
export type TieOutAccount = {
  accountId: string;
  number: string | null;
  name: string;
  report: number;
  other: TieOutSource[];
  trialBalance: number;
  difference: number;
};

export function tieOutAccount(
  account: { accountId: string; number: string | null; name: string },
  report: number,
  other: TieOutSource[],
  trialBalance: number
): TieOutAccount {
  return {
    ...account,
    report: round(report),
    other,
    trialBalance: round(trialBalance),
    difference: round(
      trialBalance - report - other.reduce((sum, row) => sum + row.amount, 0)
    )
  };
}

export type SalesDetailDocumentDifference = TieOutLine & {
  documentType: "Invoice" | "Memo";
  documentId: string;
  documentNumber: string;
};

/**
 * Each document's total in the report against the receivable its journals
 * posted in the period: the documents that differ, largest difference first.
 * A document on one side only differs by its whole amount.
 */
export function salesDetailDocumentDifferences(
  rows: SalesDetailRow[],
  receivables: {
    documentType: "Invoice" | "Memo";
    documentId: string;
    /** Names a document that is not in the report. */
    description: string | null;
    amount: number;
  }[]
): SalesDetailDocumentDifference[] {
  const posted = new Map(receivables.map((row) => [row.documentId, row]));
  const reported = Map.groupBy(rows, (row) => row.documentId);
  const differences: SalesDetailDocumentDifference[] = [];
  for (const [documentId, documentRows] of reported) {
    const line = tieOutLine(
      documentRows.reduce((sum, row) => sum + row.total, 0),
      posted.get(documentId)?.amount ?? 0
    );
    if (line.difference === 0) continue;
    const { documentType, documentNumber } = documentRows[0]!;
    differences.push({ documentType, documentId, documentNumber, ...line });
  }
  for (const [documentId, receivable] of posted) {
    if (reported.has(documentId)) continue;
    const line = tieOutLine(0, receivable.amount);
    if (line.difference === 0) continue;
    differences.push({
      documentType: receivable.documentType,
      documentId,
      documentNumber: receivable.description ?? documentId,
      ...line
    });
  }
  return differences.sort(
    (a, b) => Math.abs(b.difference) - Math.abs(a.difference)
  );
}

/** Sales Detail against the ledger, from `startDate` on: the period's first
 *  day, or the accounting cutover when that is later. */
export type SalesDetailTieOut = {
  startDate: string;
  endDate: string;
  /** Net sales, add-ons and freight; tax; and the receivable. */
  sales: TieOutLine;
  tax: TieOutLine;
  receivable: TieOutLine;
  /** The documents that differ, up to a limit, and how many there are. */
  documents: SalesDetailDocumentDifference[];
  documentCount: number;
  accounts: TieOutAccount[];
};

/** Whether every figure of a tie-out agrees with the ledger. */
export function salesDetailTies(tieOut: SalesDetailTieOut): boolean {
  return (
    tieOut.documentCount === 0 &&
    [tieOut.sales, tieOut.tax, tieOut.receivable, ...tieOut.accounts].every(
      (line) => line.difference === 0
    )
  );
}

type JournalDocumentType =
  Database["public"]["Enums"]["journalLineDocumentType"];

/** Where a job's line on the WIP account belongs, by what posted it.
 *  "Time" is split by the kind of time. A document type with no entry here
 *  does not compile, so a new one is placed before it can post. */
const WIP_MOVEMENT_BY_DOCUMENT: Record<
  JournalDocumentType,
  WipMovement | "Time"
> = {
  "Job Consumption": "Materials Issued",
  "Production Event": "Time",
  Receipt: "Outside Processing",
  "Purchase Receipt": "Outside Processing",
  Invoice: "Outside Processing",
  "Purchase Invoice": "Outside Processing",
  "Job Receipt": "Received to Stock",
  "Asset Transfer": "Transferred to Asset",
  Scrap: "Scrapped",
  "Job Close": "Variance at Close",
  "Credit Memo": "Other",
  "Blanket Order": "Other",
  "Return Order": "Other",
  "Sales Shipment": "Other",
  "Transfer Shipment": "Other",
  "Batch Split": "Other",
  "Maintenance Consumption": "Other",
  Payment: "Other",
  Memo: "Other",
  "Inventory Adjustment": "Other",
  "Inventory Count": "Other",
  "Non-Conformance": "Other",
  "Inbound Inspection": "Other",
  "Batch Merge": "Other",
  Charge: "Other",
  Reimbursement: "Other",
  "Maintenance Event": "Other",
  "Rental Agreement": "Other",
  Contract: "Other",
  Lease: "Other",
  "Project Issue": "Other",
  Timesheet: "Other",
  "Project Expense": "Other",
  "Service Order": "Other",
  "Project Transfer": "Other",
  Burden: "Other",
  "Project Close": "Other",
  "Service Job Consumption": "Other",
  "Service Job": "Other"
};

/** What a line on the WIP account says about itself. */
export type WipLineKey = {
  /** Null when the line is no job's cost, or is a project's. */
  jobId: string | null;
  documentType: JournalDocumentType | null;
  sourceType: string | null;
  /** The time entry's type when it posted: Setup, Labor or Machine. */
  eventType: string | null;
  isOverhead: boolean;
};

/** The one movement a line on the WIP account belongs to. */
export function wipMovementOf(line: WipLineKey): WipMovement {
  if (line.jobId === null) return "Not on a Job";
  if (line.sourceType === "Opening Balance") return "Opening at Cutover";
  if (line.documentType === null) return "Other";
  const movement = WIP_MOVEMENT_BY_DOCUMENT[line.documentType];
  if (movement !== "Time") return movement;
  if (line.isOverhead) return "Overhead";
  return line.eventType === "Machine" ? "Machine" : "Labor";
}

const WIP_MOVEMENTS_OUT: ReadonlySet<WipMovement> = new Set([
  "Received to Stock",
  "Transferred to Asset",
  "Scrapped",
  "Variance at Close"
]);

/**
 * The units a line on the WIP account moved, from its quantity signed as its
 * amount: above zero the way its movement goes, below for one taken back. Null
 * when the line counts none, as a close does.
 */
export function wipLineUnits(
  movement: WipMovement,
  signedQuantity: number
): number | null {
  if (signedQuantity === 0) return null;
  return WIP_MOVEMENTS_OUT.has(movement) ? -signedQuantity : signedQuantity;
}

/** A line a time entry posted on the WIP account, oldest first. */
export type WipTimeLine = {
  id: string;
  journalId: string;
  reversalOfId: string | null;
  eventReference: string;
  eventType: string | null;
  /** Takes back everything the entry had posted, in one line. */
  isReversal: boolean;
  isOverhead: boolean;
  amount: number;
};

/** Part of a time entry's line: what it moved and how much. */
export type WipTimePart = {
  eventType: string | null;
  isOverhead: boolean;
  amount: number;
};

/**
 * What each reversal line of an edited or deleted time entry takes back. The
 * posting nets the entry's labor or machine time and its overhead into one
 * line, so the split comes from what the entry had posted until then. The
 * parts always add up to the line.
 */
export function splitWipTimeReversals(
  lines: WipTimeLine[]
): Map<string, WipTimePart[]> {
  const splits = new Map<string, WipTimePart[]>();
  for (const [, entryLines] of Map.groupBy(
    lines,
    (line) => line.eventReference
  )) {
    const posted = new Map<string, WipTimePart>();
    const splitOfJournal = new Map<string, WipTimePart[]>();
    const add = (part: WipTimePart) => {
      const key = `${part.isOverhead ? "Overhead" : (part.eventType ?? "")}`;
      const current = posted.get(key);
      posted.set(key, {
        ...part,
        amount: round((current?.amount ?? 0) + part.amount)
      });
    };
    for (const line of entryLines) {
      if (!line.isReversal) {
        add(line);
        continue;
      }
      // A manual reversal of the journal gives back what the line took.
      const undone = line.reversalOfId
        ? splitOfJournal.get(line.reversalOfId)
        : undefined;
      const parts = (undone ?? [...posted.values()])
        .filter((part) => part.amount !== 0)
        .map((part) => ({ ...part, amount: negate(part.amount) }));
      const rest = round(
        line.amount - parts.reduce((sum, part) => sum + part.amount, 0)
      );
      if (rest !== 0) {
        const largest = parts.toSorted(
          (a, b) => Math.abs(b.amount) - Math.abs(a.amount)
        )[0];
        if (largest) largest.amount = round(largest.amount + rest);
        else {
          parts.push({
            eventType: line.eventType,
            isOverhead: false,
            amount: rest
          });
        }
      }
      for (const part of parts) add(part);
      splitOfJournal.set(line.journalId, parts);
      splits.set(line.id, parts);
    }
  }
  return splits;
}

/** The WIP account's lines of one kind on one job, added up. */
export type WipActivity = WipLineKey & {
  /** Posted before the period. */
  opening: number;
  /** Posted in it. */
  amount: number;
  lastPostingDate: string | null;
};

export type WipMovementAmounts = Record<WipMovement, number>;

const noWipMovements = () =>
  Object.fromEntries(
    wipMovements.map((movement) => [movement, 0])
  ) as WipMovementAmounts;

export type WipRollForward = {
  opening: number;
  movements: WipMovementAmounts;
  closing: number;
};

/** Opening to closing WIP: every activity in one movement. */
export function wipRollForward(activities: WipActivity[]): WipRollForward {
  const movements = noWipMovements();
  for (const activity of activities) {
    movements[wipMovementOf(activity)] += activity.amount;
  }
  for (const movement of wipMovements) {
    movements[movement] = round(movements[movement]);
  }
  const opening = sumBy(activities, (activity) => activity.opening);
  return {
    opening,
    movements,
    closing: round(
      opening + wipMovements.reduce((sum, key) => sum + movements[key], 0)
    )
  };
}

/** The column names of the movements in a By Job row, and in its filters. */
export const wipMovementColumns = {
  "Materials Issued": "materialsIssued",
  Labor: "labor",
  Machine: "machine",
  Overhead: "overhead",
  "Outside Processing": "outsideProcessing",
  "Received to Stock": "receivedToStock",
  "Transferred to Asset": "transferredToAsset",
  Scrapped: "scrapped",
  "Variance at Close": "varianceAtClose",
  "Opening at Cutover": "openingAtCutover",
  Other: "otherMovements",
  "Not on a Job": "notOnAJob"
} as const satisfies Record<WipMovement, string>;

type WipMovementColumn = (typeof wipMovementColumns)[WipMovement];

/** What the report shows of a job besides its amounts. Blank on the row of the
 *  cost that is no job's. */
export type ProductionReportJobDetails = {
  id: string;
  jobId: string | null;
  jobNumber: string | null;
  status: Database["public"]["Enums"]["jobStatus"] | null;
  completedDate: string | null;
  itemId: string | null;
  itemReadableId: string | null;
  itemName: string | null;
  itemPostingGroupId: string | null;
  itemPostingGroupName: string | null;
  unitOfMeasureCode: string | null;
  customerId: string | null;
  customerName: string | null;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  locationId: string | null;
  locationName: string | null;
  quantityReceived: number;
  quantityScrapped: number;
};

export type ProductionReportJob = ProductionReportJobDetails &
  Record<WipMovementColumn, number> & {
    openingWip: number;
    closingWip: number;
    lastActivityDate: string | null;
    daysSinceLastActivity: number | null;
  };

/** The row that keeps By Job equal to the WIP account: projects, service work
 *  and manual entries on it. */
const NOT_ON_A_JOB: ProductionReportJobDetails = {
  id: "not-on-a-job",
  jobId: null,
  jobNumber: null,
  status: null,
  completedDate: null,
  itemId: null,
  itemReadableId: null,
  itemName: null,
  itemPostingGroupId: null,
  itemPostingGroupName: null,
  unitOfMeasureCode: null,
  customerId: null,
  customerName: null,
  salesOrderId: null,
  salesOrderNumber: null,
  locationId: null,
  locationName: null,
  quantityReceived: 0,
  quantityScrapped: 0
};

/**
 * The By Job rows: each job with WIP at either end of the period or a line in
 * it, then one row for what is on no job. `daysSinceLastActivity` counts from
 * the last posting to `endDate`.
 */
export function productionReportJobs(
  activities: WipActivity[],
  jobs: ProductionReportJobDetails[],
  endDate: string
): ProductionReportJob[] {
  const activitiesOfJob = Map.groupBy(activities, (activity) => activity.jobId);
  const end = parseDate(endDate);
  return [...jobs, NOT_ON_A_JOB].flatMap((job) => {
    const own = activitiesOfJob.get(job.jobId) ?? [];
    const { opening, movements, closing } = wipRollForward(own);
    const lastActivityDate = own.reduce<string | null>(
      (latest, { lastPostingDate }) =>
        lastPostingDate && (!latest || lastPostingDate > latest)
          ? lastPostingDate
          : latest,
      null
    );
    if (
      opening === 0 &&
      closing === 0 &&
      wipMovements.every((movement) => movements[movement] === 0) &&
      job.quantityReceived === 0 &&
      job.quantityScrapped === 0
    ) {
      return [];
    }
    return [
      {
        ...job,
        openingWip: opening,
        ...(Object.fromEntries(
          wipMovements.map((movement) => [
            wipMovementColumns[movement],
            movements[movement]
          ])
        ) as Record<WipMovementColumn, number>),
        closingWip: closing,
        lastActivityDate,
        daysSinceLastActivity: lastActivityDate
          ? end.compare(parseDate(lastActivityDate))
          : null
      }
    ];
  });
}

/** What jobs consumed and produced of one item in the period. */
export type ProductionReportItem = {
  /** The item and the account, as one key. */
  id: string;
  itemId: string;
  itemReadableId: string | null;
  itemName: string | null;
  itemPostingGroupId: string | null;
  itemPostingGroupName: string | null;
  unitOfMeasureCode: string | null;
  accountId: string | null;
  accountNumber: string | null;
  accountName: string | null;
  quantityConsumed: number;
  costConsumed: number;
  quantityProduced: number;
  costProduced: number;
};

/** One movement of the WIP account: a ledger line, or a part of one when the
 *  line takes back labor and overhead together. */
export type ProductionReportLine = {
  id: string;
  journalId: string;
  journalNumber: string;
  movement: WipMovement;
  jobId: string | null;
  jobNumber: string | null;
  jobStatus: Database["public"]["Enums"]["jobStatus"] | null;
  operation: string | null;
  itemId: string | null;
  itemReadableId: string | null;
  itemName: string | null;
  jobItemId: string | null;
  jobItemReadableId: string | null;
  itemPostingGroupId: string | null;
  itemPostingGroupName: string | null;
  customerId: string | null;
  customerName: string | null;
  locationId: string | null;
  locationName: string | null;
  description: string | null;
  quantity: number | null;
  amount: number;
  workDate: string | null;
  postingDate: string;
  employeeId: string | null;
  employeeName: string | null;
};

/** A movement that left no cost, work that never reached the ledger, or a
 *  closed job that still holds WIP. */
export type ProductionReportException = {
  id: string;
  type: ProductionExceptionType;
  date: string;
  jobId: string;
  jobNumber: string;
  itemId: string | null;
  itemReadableId: string | null;
  itemName: string | null;
  operation: string | null;
  workCenter: string | null;
  /** Null for a closed job: it is listed for its cost. */
  quantity: number | null;
  unitOfMeasureCode: string | null;
  /** The WIP a closed job holds, in base currency. Null for the others. */
  amount: number | null;
  locationId: string | null;
  customerId: string | null;
};

/** What the By Job filters offer: the values of the whole period. */
export const productionJobOptions = (rows: ProductionReportJob[]) => ({
  jobs: reportFilterOptions(
    rows,
    (row) => row.jobId,
    (row) => row.jobNumber
  ),
  items: reportFilterOptions(
    rows,
    (row) => row.itemId,
    (row) => row.itemReadableId
  ),
  itemPostingGroups: reportFilterOptions(
    rows,
    (row) => row.itemPostingGroupId,
    (row) => row.itemPostingGroupName
  ),
  customers: reportFilterOptions(
    rows,
    (row) => row.customerId,
    (row) => row.customerName
  ),
  locations: reportFilterOptions(
    rows,
    (row) => row.locationId,
    (row) => row.locationName
  )
});

/** The rows' balances and movements, added up: the summary of a filtered list. */
export const productionJobTotals = (
  rows: ProductionReportJob[]
): WipRollForward => ({
  opening: sumBy(rows, (row) => row.openingWip),
  movements: Object.fromEntries(
    wipMovements.map((movement) => [
      movement,
      sumBy(rows, (row) => row[wipMovementColumns[movement]])
    ])
  ) as WipMovementAmounts,
  closing: sumBy(rows, (row) => row.closingWip)
});

/** What the By Item filters offer: the values of the whole period. */
export const productionItemOptions = (rows: ProductionReportItem[]) => ({
  items: reportFilterOptions(
    rows,
    (row) => row.itemId,
    (row) => row.itemReadableId
  ),
  itemPostingGroups: reportFilterOptions(
    rows,
    (row) => row.itemPostingGroupId,
    (row) => row.itemPostingGroupName
  ),
  accounts: reportFilterOptions(
    rows,
    (row) => row.accountId,
    (row) => [row.accountNumber, row.accountName].filter(Boolean).join(" ")
  )
});

export const productionItemTotals = (rows: ProductionReportItem[]) => ({
  costConsumed: sumBy(rows, (row) => row.costConsumed),
  costProduced: sumBy(rows, (row) => row.costProduced)
});

/** What the Lines filters offer: the values of the whole period. */
export const productionLineOptions = (rows: ProductionReportLine[]) => ({
  jobs: reportFilterOptions(
    rows,
    (row) => row.jobId,
    (row) => row.jobNumber
  ),
  items: reportFilterOptions(
    rows,
    (row) => row.itemId,
    (row) => row.itemReadableId
  ),
  jobItems: reportFilterOptions(
    rows,
    (row) => row.jobItemId,
    (row) => row.jobItemReadableId
  ),
  itemPostingGroups: reportFilterOptions(
    rows,
    (row) => row.itemPostingGroupId,
    (row) => row.itemPostingGroupName
  ),
  customers: reportFilterOptions(
    rows,
    (row) => row.customerId,
    (row) => row.customerName
  ),
  locations: reportFilterOptions(
    rows,
    (row) => row.locationId,
    (row) => row.locationName
  ),
  employees: reportFilterOptions(
    rows,
    (row) => row.employeeId,
    (row) => row.employeeName
  )
});

export const productionLineTotals = (rows: ProductionReportLine[]) => ({
  amount: sumBy(rows, (row) => row.amount)
});

/** What the Exceptions filters offer: the values of the whole period. */
export const productionExceptionOptions = (
  rows: ProductionReportException[]
) => ({
  jobs: reportFilterOptions(
    rows,
    (row) => row.jobId,
    (row) => row.jobNumber
  ),
  items: reportFilterOptions(
    rows,
    (row) => row.itemId,
    (row) => row.itemReadableId
  )
});

/** Production against the ledger. */
export type ProductionTieOut = {
  openingWip: TieOutLine;
  closingWip: TieOutLine;
  /** Labor and overhead absorption: time charged to WIP, and what else
   *  posted to the account. Absorbed cost is positive. */
  absorption: TieOutAccount[];
  /** The accounts across from WIP: the By Item costs and the job issue and
   *  receipt lines of each. */
  stock: (TieOutLine & {
    accountId: string;
    number: string | null;
    name: string;
    direction: "Consumed" | "Produced";
  })[];
};

/** Whether every figure of a tie-out agrees with the ledger. */
export function productionTies(tieOut: ProductionTieOut): boolean {
  return [
    tieOut.openingWip,
    tieOut.closingWip,
    ...tieOut.absorption,
    ...tieOut.stock
  ].every((line) => line.difference === 0);
}
