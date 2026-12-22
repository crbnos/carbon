// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure Indirect Method Statement of Cash Flows engine.
// Takes the multi-period account series already produced by the financial
// statement readers (with `includeCurrentYearEarnings: false`, so only real
// posted balances enter the calculation) and builds Operating, Investing,
// Financing, FX Effect on Cash, and Cash Summary sections.

import { type AccountClass, debitSigned, isAccountClass } from "./ledger";
import { EPSILON, round } from "./precision";

export const CASH_FLOW_CATEGORIES = [
  "Operating",
  "Investing",
  "Financing",
  "Cash"
] as const;

export type CashFlowCategory = (typeof CASH_FLOW_CATEGORIES)[number];

const CASH_FLOW_CATEGORY_SET: ReadonlySet<string> = new Set<CashFlowCategory>(
  CASH_FLOW_CATEGORIES
);

export function isCashFlowCategory(
  value: string | null | undefined
): value is CashFlowCategory {
  return typeof value === "string" && CASH_FLOW_CATEGORY_SET.has(value);
}

/**
 * Deterministic fallback mapping from `account.accountType` when
 * `account.cashFlowCategory` is `NULL`.
 *
 * Unknown or null Balance Sheet account types default to `"Operating"` so no
 * posted Balance Sheet leaf account can ever be dropped and break the
 * `Operating + Investing + Financing === Net Change in Cash` identity.
 */
export function defaultCashFlowCategory(
  accountType: string | null | undefined
): CashFlowCategory {
  switch (accountType) {
    case "Bank":
    case "Cash":
      return "Cash";
    case "Fixed Asset":
    case "Investments":
    case "Other Asset":
      return "Investing";
    case "Long Term Liability":
    case "Equity - No Close":
    case "Equity - Close":
    case "Retained Earnings":
      return "Financing";
    case "Accumulated Depreciation":
    case "Accounts Receivable":
    case "Accounts Payable":
    case "Inventory":
    case "Other Current Asset":
    case "Other Current Liability":
    case "Credit Card":
    case "Tax":
    default:
      return "Operating";
  }
}

/**
 * Resolves the effective cash-flow category for an account row.
 * Income Statement accounts return `null` because their period `netChange`
 * feeds the opening Net Income line of Operating Activities.
 */
export function resolveCashFlowCategory(account: {
  incomeBalance?: string | null;
  accountType?: string | null;
  cashFlowCategory?: string | null;
}): CashFlowCategory | null {
  if (account.incomeBalance === "Income Statement") {
    return null;
  }
  if (isCashFlowCategory(account.cashFlowCategory)) {
    return account.cashFlowCategory;
  }
  return defaultCashFlowCategory(account.accountType);
}

export type CashFlowPeriodCell = {
  netChange: number;
  balanceAtDate: number;
  translatedNetChange?: number;
  translatedBalance?: number;
};

export type CashFlowAccountInput = {
  id: string;
  number: string | null;
  name: string | null;
  class: string | null;
  incomeBalance: string | null;
  accountType: string | null;
  cashFlowCategory?: string | null;
  isGroup: boolean | null;
  isSystem?: boolean | null;
  periods: Record<string, CashFlowPeriodCell>;
};

export type CashFlowLineItem = {
  id: string;
  accountId: string | null;
  number: string | null;
  name: string;
  accountType: string | null;
  cashFlowCategory: CashFlowCategory;
  values: Record<string, number>;
};

export type CashFlowSubSectionKey =
  | "netIncome"
  | "nonCashAdjustments"
  | "workingCapital";

export type CashFlowSubSection = {
  key: CashFlowSubSectionKey;
  label: string;
  lines: CashFlowLineItem[];
  totals: Record<string, number>;
};

export type CashFlowSection = {
  key: "operating" | "investing" | "financing";
  label: string;
  subSections?: CashFlowSubSection[];
  lines: CashFlowLineItem[];
  totals: Record<string, number>;
};

export type CashFlowStatementResult = {
  bucketKeys: string[];
  sections: {
    operating: CashFlowSection;
    investing: CashFlowSection;
    financing: CashFlowSection;
  };
  netIncome: Record<string, number>;
  nonCashAdjustmentsTotal: Record<string, number>;
  workingCapitalTotal: Record<string, number>;
  operatingTotal: Record<string, number>;
  investingTotal: Record<string, number>;
  financingTotal: Record<string, number>;
  fxEffectOnCash: Record<string, number>;
  showFxEffect: boolean;
  netChangeInCash: Record<string, number>;
  beginningCash: Record<string, number>;
  endingCash: Record<string, number>;
  cashAccounts: CashFlowLineItem[];
};

const SYNTHETIC_NET_INCOME_ID = "__net_income__";

function toDebitSigned(accountClass: string | null, amount: number): number {
  return isAccountClass(accountClass)
    ? debitSigned(accountClass as AccountClass, amount)
    : amount;
}

function zeroByBucket(bucketKeys: readonly string[]): Record<string, number> {
  return Object.fromEntries(bucketKeys.map((key) => [key, 0]));
}

function normalizeZero(value: number): number {
  const rounded = round(value);
  return Math.abs(rounded) <= EPSILON ? 0 : rounded;
}

function compareAccounts(
  a: Pick<CashFlowLineItem, "number" | "name">,
  b: Pick<CashFlowLineItem, "number" | "name">
): number {
  return (
    (a.number ?? "").localeCompare(b.number ?? "", undefined, {
      numeric: true
    }) || a.name.localeCompare(b.name)
  );
}

function hasNonZeroValue(
  values: Record<string, number>,
  bucketKeys: readonly string[]
): boolean {
  return bucketKeys.some((key) => Math.abs(values[key] ?? 0) > EPSILON);
}

function sumLineValues(
  lines: readonly CashFlowLineItem[],
  bucketKeys: readonly string[]
): Record<string, number> {
  const totals = zeroByBucket(bucketKeys);
  for (const key of bucketKeys) {
    let sum = 0;
    for (const line of lines) {
      sum += line.values[key] ?? 0;
    }
    totals[key] = normalizeZero(sum);
  }
  return totals;
}

/**
 * Builds a multi-period Indirect Method Statement of Cash Flows from a chart
 * of accounts period series.
 *
 * Callers must fetch the series with `includeCurrentYearEarnings: false` so
 * only real posted balances participate. Synthetic `__net_income__` rows are
 * defensively ignored.
 *
 * When `useTranslated` is true (consolidated or foreign-currency translated
 * views), consecutive buckets chain `beginningCash[i] = endingCash[i - 1]`
 * (and bucket 0 uses `openingCashAtStart` when provided) so `fxEffectOnCash`
 * captures the ASC 230 / IAS 7 effect of exchange rate changes on cash and
 * Ending Cash ties to the translated Balance Sheet to $0.00.
 */
export function buildIndirectCashFlowSeries(
  accounts: readonly CashFlowAccountInput[],
  args: {
    bucketKeys: readonly string[];
    useTranslated?: boolean;
    /** Optional translated opening cash before bucket 0 (closing rate on day before start). */
    openingCashAtStart?: number;
    /** Set false only when columns are non-contiguous ranges. Defaults to true. */
    contiguousBuckets?: boolean;
    /** Include Balance Sheet accounts with zero cash effect in every column. */
    includeZeroAccounts?: boolean;
    /** Additional synthetic account ids to exclude from calculation. */
    excludeAccountIds?: ReadonlySet<string>;
  }
): CashFlowStatementResult {
  const bucketKeys = [...args.bucketKeys];
  const useTranslated = Boolean(args.useTranslated);
  const contiguousBuckets = args.contiguousBuckets ?? true;
  const includeZeroAccounts = Boolean(args.includeZeroAccounts);

  const readFlow = (cell: CashFlowPeriodCell | undefined): number =>
    useTranslated
      ? (cell?.translatedNetChange ?? cell?.netChange ?? 0)
      : (cell?.netChange ?? 0);

  const readEnding = (cell: CashFlowPeriodCell | undefined): number =>
    useTranslated
      ? (cell?.translatedBalance ?? cell?.balanceAtDate ?? 0)
      : (cell?.balanceAtDate ?? 0);

  const netIncomeRaw = zeroByBucket(bucketKeys);
  const nonCashLines: CashFlowLineItem[] = [];
  const workingCapitalLines: CashFlowLineItem[] = [];
  const investingLines: CashFlowLineItem[] = [];
  const financingLines: CashFlowLineItem[] = [];
  const cashAccounts: CashFlowLineItem[] = [];
  const rawBeginningCash = zeroByBucket(bucketKeys);
  const endingCash = zeroByBucket(bucketKeys);

  for (const account of accounts) {
    if (account.isGroup) continue;
    if (account.isSystem) continue;
    if (account.id === SYNTHETIC_NET_INCOME_ID) continue;
    if (args.excludeAccountIds?.has(account.id)) continue;

    if (account.incomeBalance === "Income Statement") {
      for (const key of bucketKeys) {
        const flow = readFlow(account.periods[key]);
        netIncomeRaw[key] =
          (netIncomeRaw[key] ?? 0) - toDebitSigned(account.class, flow);
      }
      continue;
    }

    const category = resolveCashFlowCategory(account);
    if (!category) continue;

    if (category === "Cash") {
      const cashEndingValues = zeroByBucket(bucketKeys);
      for (const key of bucketKeys) {
        const cell = account.periods[key];
        const ending = toDebitSigned(account.class, readEnding(cell));
        const flow = toDebitSigned(account.class, readFlow(cell));
        cashEndingValues[key] = normalizeZero(ending);
        endingCash[key] = (endingCash[key] ?? 0) + ending;
        rawBeginningCash[key] = (rawBeginningCash[key] ?? 0) + (ending - flow);
      }
      if (
        includeZeroAccounts ||
        hasNonZeroValue(cashEndingValues, bucketKeys)
      ) {
        cashAccounts.push({
          id: `cash:${account.id}`,
          accountId: account.id,
          number: account.number,
          name: account.name ?? account.id,
          accountType: account.accountType,
          cashFlowCategory: "Cash",
          values: cashEndingValues
        });
      }
      continue;
    }

    const values = zeroByBucket(bucketKeys);
    for (const key of bucketKeys) {
      const flow = readFlow(account.periods[key]);
      values[key] = normalizeZero(-toDebitSigned(account.class, flow));
    }

    if (!includeZeroAccounts && !hasNonZeroValue(values, bucketKeys)) {
      continue;
    }

    const line: CashFlowLineItem = {
      id: `account:${account.id}`,
      accountId: account.id,
      number: account.number,
      name: account.name ?? account.id,
      accountType: account.accountType,
      cashFlowCategory: category,
      values
    };

    if (category === "Operating") {
      if (account.accountType === "Accumulated Depreciation") {
        nonCashLines.push(line);
      } else {
        workingCapitalLines.push(line);
      }
    } else if (category === "Investing") {
      investingLines.push(line);
    } else {
      financingLines.push(line);
    }
  }

  nonCashLines.sort(compareAccounts);
  workingCapitalLines.sort(compareAccounts);
  investingLines.sort(compareAccounts);
  financingLines.sort(compareAccounts);
  cashAccounts.sort(compareAccounts);

  const netIncome = zeroByBucket(bucketKeys);
  for (const key of bucketKeys) {
    netIncome[key] = normalizeZero(netIncomeRaw[key] ?? 0);
  }

  const netIncomeLine: CashFlowLineItem = {
    id: "cash-flow:net-income",
    accountId: null,
    number: null,
    name: "Net Income",
    accountType: null,
    cashFlowCategory: "Operating",
    values: netIncome
  };

  const nonCashAdjustmentsTotal = sumLineValues(nonCashLines, bucketKeys);
  const workingCapitalTotal = sumLineValues(workingCapitalLines, bucketKeys);
  const operatingTotal = zeroByBucket(bucketKeys);
  const investingTotal = sumLineValues(investingLines, bucketKeys);
  const financingTotal = sumLineValues(financingLines, bucketKeys);
  const beginningCash = zeroByBucket(bucketKeys);
  const netChangeInCash = zeroByBucket(bucketKeys);
  const fxEffectOnCash = zeroByBucket(bucketKeys);

  for (let index = 0; index < bucketKeys.length; index++) {
    const key = bucketKeys[index]!;
    const ending = normalizeZero(endingCash[key] ?? 0);
    endingCash[key] = ending;

    let beginning: number;
    if (useTranslated && index === 0 && args.openingCashAtStart !== undefined) {
      beginning = normalizeZero(args.openingCashAtStart);
    } else if (useTranslated && contiguousBuckets && index > 0) {
      beginning = endingCash[bucketKeys[index - 1]!] ?? 0;
    } else {
      beginning = normalizeZero(rawBeginningCash[key] ?? 0);
    }
    beginningCash[key] = beginning;

    const operating = normalizeZero(
      (netIncome[key] ?? 0) +
        (nonCashAdjustmentsTotal[key] ?? 0) +
        (workingCapitalTotal[key] ?? 0)
    );
    operatingTotal[key] = operating;

    const netChange = normalizeZero(ending - beginning);
    netChangeInCash[key] = netChange;

    const fxEffect = normalizeZero(
      netChange -
        (operating + (investingTotal[key] ?? 0) + (financingTotal[key] ?? 0))
    );
    fxEffectOnCash[key] = fxEffect;
  }

  const showFxEffect =
    useTranslated || hasNonZeroValue(fxEffectOnCash, bucketKeys);

  return {
    bucketKeys,
    sections: {
      operating: {
        key: "operating",
        label: "Operating Activities",
        subSections: [
          {
            key: "netIncome",
            label: "Net Income",
            lines: [netIncomeLine],
            totals: netIncome
          },
          {
            key: "nonCashAdjustments",
            label: "Adjustments for Non-Cash Items",
            lines: nonCashLines,
            totals: nonCashAdjustmentsTotal
          },
          {
            key: "workingCapital",
            label: "Changes in Operating Assets and Liabilities",
            lines: workingCapitalLines,
            totals: workingCapitalTotal
          }
        ],
        lines: [netIncomeLine, ...nonCashLines, ...workingCapitalLines],
        totals: operatingTotal
      },
      investing: {
        key: "investing",
        label: "Investing Activities",
        lines: investingLines,
        totals: investingTotal
      },
      financing: {
        key: "financing",
        label: "Financing Activities",
        lines: financingLines,
        totals: financingTotal
      }
    },
    netIncome,
    nonCashAdjustmentsTotal,
    workingCapitalTotal,
    operatingTotal,
    investingTotal,
    financingTotal,
    fxEffectOnCash,
    showFxEffect,
    netChangeInCash,
    beginningCash,
    endingCash,
    cashAccounts
  };
}
