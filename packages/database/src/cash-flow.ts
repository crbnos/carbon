// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure Indirect Method Statement of Cash Flows engine.
// Takes the multi-period account series already produced by the financial
// statement readers (with `includeCurrentYearEarnings: false`, so only real
// posted balances enter the calculation) and builds Operating, Investing,
// Financing, FX Effect on Cash, and Cash Summary sections.

import { debitSigned, isAccountClass } from "./ledger";
import { EPSILON, equals, round } from "./precision";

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
  /**
   * Natural-signed movement for the statement, in reporting currency at
   * transaction rates. Derive it from postings. Exclude direct noncash
   * acquisitions from both the asset and its financing, explicitly using
   * zero when the entire movement was noncash.
   */
  cashFlowChange?: number;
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

/** Balance sheets inject this row into equity. Its income already comes from the posted accounts. */
export const NET_INCOME_ACCOUNT_ID = "net-income";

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
 * only real posted balances participate. Synthetic Net Income rows are
 * defensively ignored.
 *
 * Supply `cashFlowChange` for investing and financing movements and for
 * translated cash. Also supply it for operating adjustments whose transaction
 * rates differ from the balance sheet rates. The activity totals must
 * reconcile to the cash postings independently of the exchange effect.
 *
 * @throws If a posting account lacks a valid class or amounts do not reconcile.
 * @throws If balances, translations or required posting details are missing or invalid.
 */
export function buildIndirectCashFlowSeries(
  accounts: readonly CashFlowAccountInput[],
  args: {
    bucketKeys: readonly string[];
    useTranslated?: boolean;
    /** Translated opening cash at the preceding close. Separate ranges need one value per key. */
    openingCashAtStart?: number | Readonly<Record<string, number>>;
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

  const readPeriod = (
    account: CashFlowAccountInput,
    key: string,
    category: CashFlowCategory | null
  ) => {
    const cell = account.periods[key];
    const flow = useTranslated ? cell?.translatedNetChange : cell?.netChange;
    const ending = useTranslated
      ? cell?.translatedBalance
      : cell?.balanceAtDate;
    if (
      flow == null ||
      !Number.isFinite(flow) ||
      ending == null ||
      !Number.isFinite(ending)
    ) {
      throw new Error(
        `Incomplete ${useTranslated ? "translated " : ""}balances for account ${account.id} in ${key}`
      );
    }
    if (category === null || (category === "Cash" && !useTranslated)) {
      return { flow, ending };
    }
    // Balance changes alone cannot distinguish buying equipment for a
    // note from borrowing cash and then spending it on the equipment.
    const movement = cell?.cashFlowChange;
    const needsDetail =
      category === "Cash" ||
      ((category === "Investing" || category === "Financing") &&
        Math.abs(flow) > EPSILON);
    if (movement === undefined ? needsDetail : !Number.isFinite(movement)) {
      throw new Error(
        `Missing or invalid cash flow detail for account ${account.id} in ${key}`
      );
    }
    return { flow: movement ?? flow, ending };
  };

  const netIncomeRaw = zeroByBucket(bucketKeys);
  const nonCashLines: CashFlowLineItem[] = [];
  const workingCapitalLines: CashFlowLineItem[] = [];
  const investingLines: CashFlowLineItem[] = [];
  const financingLines: CashFlowLineItem[] = [];
  const cashAccounts: CashFlowLineItem[] = [];
  const cashMovements = zeroByBucket(bucketKeys);
  const endingCash = zeroByBucket(bucketKeys);

  for (const account of accounts) {
    if (account.isGroup) continue;
    if (account.isSystem) continue;
    if (account.id === NET_INCOME_ACCOUNT_ID || account.id === "__net_income__")
      continue;
    if (args.excludeAccountIds?.has(account.id)) continue;
    if (!isAccountClass(account.class)) {
      throw new Error(`Invalid class for account ${account.id}`);
    }

    const category = resolveCashFlowCategory(account);
    if (category === null) {
      for (const key of bucketKeys) {
        const { flow } = readPeriod(account, key, category);
        netIncomeRaw[key] =
          (netIncomeRaw[key] ?? 0) - debitSigned(account.class, flow);
      }
      continue;
    }

    if (category === "Cash") {
      const cashEndingValues = zeroByBucket(bucketKeys);
      for (const key of bucketKeys) {
        const period = readPeriod(account, key, category);
        const ending = debitSigned(account.class, period.ending);
        const flow = debitSigned(account.class, period.flow);
        cashEndingValues[key] = normalizeZero(ending);
        endingCash[key] = (endingCash[key] ?? 0) + ending;
        cashMovements[key] = (cashMovements[key] ?? 0) + flow;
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
      const { flow } = readPeriod(account, key, category);
      values[key] = normalizeZero(-debitSigned(account.class, flow));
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
    const movement = normalizeZero(cashMovements[key] ?? 0);

    let beginning: number;
    if (contiguousBuckets && index > 0) {
      beginning = endingCash[bucketKeys[index - 1]!]!;
    } else if (useTranslated) {
      // The previous close can use a different rate from this period's cash postings.
      const opening = args.openingCashAtStart;
      const prior =
        typeof opening === "number"
          ? index === 0
            ? opening
            : undefined
          : opening?.[key];
      if (prior == null || !Number.isFinite(prior)) {
        throw new Error(`Missing or invalid translated opening cash in ${key}`);
      }
      beginning = normalizeZero(prior);
    } else {
      beginning = normalizeZero(ending - movement);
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

    if (!useTranslated && !equals(netChange, movement)) {
      throw new Error(
        `Cash postings do not reconcile to the closing balance in ${key}`
      );
    }
    const activity =
      operating + (investingTotal[key] ?? 0) + (financingTotal[key] ?? 0);
    if (!equals(activity, movement)) {
      throw new Error(
        `Cash flow activities differ from cash postings by ${round(activity - movement)} in ${key}`
      );
    }
    fxEffectOnCash[key] = useTranslated
      ? normalizeZero(netChange - movement)
      : 0;
  }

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
    showFxEffect: useTranslated,
    netChangeInCash,
    beginningCash,
    endingCash,
    cashAccounts
  };
}
