// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure Indirect Method Statement of Cash Flows engine.
// Consumes the multi-period account series produced by the financial statement
// readers (with `includeCurrentYearEarnings: false`, so only real posted
// balances enter the calculation) and builds Operating, Investing, Financing,
// Effect of Exchange Rate Changes on Cash, and Cash Summary sections.

import { Constants } from "./constants";
import { debitSigned, isAccountClass } from "./ledger";
import { EPSILON, equals, round } from "./precision";

export const CASH_FLOW_CATEGORIES = Constants.public.Enums.cashFlowCategory;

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
   * Optional natural-signed period movement for the cash flow statement
   * (for example, flows translated at the period average exchange rate under
   * ASC 230 / IAS 7, or movements adjusted to exclude direct non-cash
   * acquisitions). When omitted, falls back to `translatedNetChange` when
   * `useTranslated` is true and `netChange` otherwise.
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

/** A direct exchange of an investing asset for debt or equity moves no cash.
 * The journal reader must check both sides and exclude any other postings. */
export function directFinancingAccounts(
  accounts: readonly CashFlowAccountInput[]
) {
  const investing: string[] = [];
  const financing: string[] = [];
  for (const account of accounts) {
    if (account.isGroup || account.isSystem) continue;
    const category = resolveCashFlowCategory(account);
    if (category === "Investing" && account.class === "Asset") {
      investing.push(account.id);
    }
    if (
      category === "Financing" &&
      (account.class === "Liability" || account.class === "Equity")
    ) {
      financing.push(account.id);
    }
  }
  return { investing, financing };
}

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

/** Default tie-out tolerance matching one settlement cent on multi-currency rounded books. */
const DEFAULT_CASH_FLOW_TOLERANCE = 0.01;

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
 * When `useTranslated` is true (single foreign-currency translation or
 * multi-company consolidation), callers supply `openingCashAtStart` translated
 * at the prior closing rate and `cashFlowChange` translated at each period's
 * average exchange rate so Operating, Investing, and Financing reflect
 * transaction-rate flows while `fxEffectOnCash` reconciles translated
 * Beginning Cash to translated Ending Cash (`Ending Cash === Balance Sheet Cash`).
 *
 * @throws If a posting account lacks a valid class or amounts do not reconcile.
 * @throws If balances or translations are missing or non-finite.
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
    /** Reconciliation tolerance for ledger tie-out checks. Defaults to 0.01. */
    tolerance?: number;
  }
): CashFlowStatementResult {
  const bucketKeys = [...args.bucketKeys];
  const useTranslated = Boolean(args.useTranslated);
  const contiguousBuckets = args.contiguousBuckets ?? true;
  const includeZeroAccounts = Boolean(args.includeZeroAccounts);
  const tolerance = args.tolerance ?? DEFAULT_CASH_FLOW_TOLERANCE;

  const readPeriod = (account: CashFlowAccountInput, key: string) => {
    const cell = account.periods[key];
    const baseFlow = useTranslated
      ? cell?.translatedNetChange
      : cell?.netChange;
    const ending = useTranslated
      ? cell?.translatedBalance
      : cell?.balanceAtDate;
    if (
      baseFlow == null ||
      !Number.isFinite(baseFlow) ||
      ending == null ||
      !Number.isFinite(ending)
    ) {
      throw new Error(
        `Incomplete ${useTranslated ? "translated " : ""}balances for account ${account.id} in ${key}`
      );
    }
    const explicitFlow = cell?.cashFlowChange;
    if (explicitFlow !== undefined && !Number.isFinite(explicitFlow)) {
      throw new Error(
        `Invalid cash flow movement for account ${account.id} in ${key}`
      );
    }
    return {
      flow: explicitFlow ?? baseFlow,
      ending,
      hasExplicitFlow: explicitFlow !== undefined
    };
  };

  const netIncomeRaw = zeroByBucket(bucketKeys);
  const nonCashLines: CashFlowLineItem[] = [];
  const workingCapitalLines: CashFlowLineItem[] = [];
  const investingLines: CashFlowLineItem[] = [];
  const financingLines: CashFlowLineItem[] = [];
  const cashAccounts: CashFlowLineItem[] = [];
  const cashMovements = zeroByBucket(bucketKeys);
  const endingCash = zeroByBucket(bucketKeys);
  const cashHasExplicitFlow = Object.fromEntries(
    bucketKeys.map((key) => [key, true])
  );
  let sawCashAccount = false;

  for (const account of accounts) {
    if (
      account.isGroup ||
      account.isSystem ||
      account.id === NET_INCOME_ACCOUNT_ID
    ) {
      continue;
    }
    if (args.excludeAccountIds?.has(account.id)) continue;
    if (!isAccountClass(account.class)) {
      throw new Error(`Invalid class for account ${account.id}`);
    }

    const category = resolveCashFlowCategory(account);
    if (category === null) {
      for (const key of bucketKeys) {
        const { flow } = readPeriod(account, key);
        netIncomeRaw[key] =
          (netIncomeRaw[key] ?? 0) - debitSigned(account.class, flow);
      }
      continue;
    }

    if (category === "Cash") {
      sawCashAccount = true;
      const cashEndingValues = zeroByBucket(bucketKeys);
      for (const key of bucketKeys) {
        const period = readPeriod(account, key);
        const ending = debitSigned(account.class, period.ending);
        const flow = debitSigned(account.class, period.flow);
        cashEndingValues[key] = normalizeZero(ending);
        endingCash[key] = (endingCash[key] ?? 0) + ending;
        cashMovements[key] = (cashMovements[key] ?? 0) + flow;
        if (!period.hasExplicitFlow) {
          cashHasExplicitFlow[key] = false;
        }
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
      const { flow } = readPeriod(account, key);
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
      // Prior close can use a different exchange rate than this period's cash postings.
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

    const activity = normalizeZero(
      operating + (investingTotal[key] ?? 0) + (financingTotal[key] ?? 0)
    );

    if (!useTranslated) {
      if (!equals(netChange, movement, tolerance)) {
        throw new Error(
          `Cash postings do not reconcile to the closing balance in ${key}`
        );
      }
      if (!equals(activity, movement, tolerance)) {
        throw new Error(
          `Cash flow activities differ from cash postings by ${round(activity - movement)} in ${key}`
        );
      }
      fxEffectOnCash[key] = 0;
    } else {
      // When every cash account carried an explicit transaction/average-rate
      // flow (the standard service path), activity must still agree with cash
      // postings independently of FX translation so non-cash balance-sheet
      // translation differences cannot leak into FX on cash.
      if (
        sawCashAccount &&
        cashHasExplicitFlow[key] &&
        !equals(activity, movement, tolerance)
      ) {
        throw new Error(
          `Translated cash flow activities differ from translated cash postings by ${round(activity - movement)} in ${key}`
        );
      }
      fxEffectOnCash[key] = normalizeZero(netChange - activity);
    }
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
