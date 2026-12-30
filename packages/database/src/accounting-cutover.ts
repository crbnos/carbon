// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The pure decisions of the accounting cutover: the opening journal, Migration
// Clearing per control account, the inventory reset and the re-costing of
// outbound movements after the cutover date. No database reads or writes here —
// the enable transaction feeds these and writes what they return.

import { parseDate, startOfMonth } from "@internationalized/date";
import { assertCurrencyDecimals } from "./accounting-currency";
import { isBeforeCutover } from "./accounting-cutover-dates";
import {
  type CostingMethod,
  type ReliefChild,
  type ReliefEvent,
  type ReliefLayer,
  relieveLayers,
  replayReliefs
} from "./cost-relief";
import { type AccountClass, debitSigned } from "./ledger";
import {
  assertBalanced,
  EPSILON,
  equals,
  round,
  SCALE,
  sumAtScale
} from "./precision";
import type { Database } from "./types";

/** The document type a journal line carries. */
export type JournalLineDocumentType =
  Database["public"]["Enums"]["journalLineDocumentType"];

export type { AccountClass } from "./ledger";

/** Migration Clearing must total zero within this for the enable. */
export const MIGRATION_CLEARING_TOLERANCE = 0.01;

/** True when Migration Clearing totals zero within the tolerance. */
export function isMigrationClearingZero(total: number): boolean {
  return equals(total, 0, MIGRATION_CLEARING_TOLERANCE);
}

/** The search param the enable wizard carries the cutover date in. */
export const ACTIVATION_CUTOVER_PARAM = "cutover";

/** The day before the cutover: the date the opening journal carries. */
export function dayBeforeCutover(cutoverDate: string): string {
  return parseDate(cutoverDate).subtract({ days: 1 }).toString();
}

/**
 * The class the Migration Clearing account must have. Readiness refuses any
 * other, and the opening journal refuses to be built on one.
 */
export const MIGRATION_CLEARING_ACCOUNT_CLASS: AccountClass = "Equity";

/** The Migration Clearing account default, with its class. */
export type MigrationClearingAccount = {
  accountId: string;
  accountClass: AccountClass;
};

export type OpenItemType =
  | "Receivable"
  | "Payable"
  | "Reimbursement"
  | "Unapplied Credit"
  | "Customer Deposit"
  | "Supplier Prepayment"
  | "Received Not Invoiced"
  | "Invoiced Not Received"
  | "Work in Progress"
  | "Inventory"
  | "Fixed Asset Cost"
  | "Accumulated Depreciation"
  | "Deferred Revenue"
  | "Lease Net Investment"
  | "Lease Liability"
  | "Right-of-Use Asset"
  | "Accumulated ROU Amortization"
  | "Bank Opening";

/**
 * One item open at the cutover, in base currency, positive on the natural
 * side of its account. `amount` is `originalAmount − settledBeforeCutover`.
 * A document partly settled before the cutover keeps its original amount
 * because the payment lookup and the AR/AP readers subtract every settlement
 * from the original control line, the settlements before the cutover
 * included. An item that is not a document has `settledBeforeCutover = 0`.
 */
export type OpenItem = {
  openItemType: OpenItemType;
  accountId: string;
  accountClass: AccountClass;
  amount: number;
  originalAmount: number;
  settledBeforeCutover: number;
  documentType: JournalLineDocumentType | null;
  documentId: string | null;
  documentLineReference: string | null;
  description: string;
  /**
   * What the wizard shows for the item: the document's readable number and
   * its customer or supplier. Never written to the opening journal.
   */
  reference?: string | null;
  partyName?: string | null;
  /** The original line's quantity, for a reader that costs by quantity. */
  quantity?: number | null;
  /**
   * The original line is an accrual (`journalLine.accrual`). Invoiced-not-
   * received uses it: a receipt after the cutover costs the units invoiced
   * before it from the accrual lines of `purchase-invoice:<poLineId>`.
   */
  accrual?: boolean;
  /**
   * How the part settled before the cutover is keyed. Without it, that line
   * keeps the item's keys under "<description> (settled before cutover)".
   * Received-not-invoiced uses it: the invoices before the cutover cleared
   * GR/IR under `purchase-invoice:<poLineId>`, which the purchase invoice's
   * GR/IR walk does not read.
   */
  settled?: {
    documentLineReference: string | null;
    description: string;
    quantity?: number | null;
  } | null;
};

/** A line of the prior system's trial balance as of the day before the cutover. */
export type TrialBalanceLine = {
  accountId: string;
  accountClass: AccountClass;
  debit: number;
  credit: number;
};

export type OpeningJournalLine = {
  accountId: string;
  /** Natural-balance-signed, as every journal line in Carbon. */
  amount: number;
  description: string;
  documentType: JournalLineDocumentType | null;
  documentId: string | null;
  documentLineReference: string | null;
  quantity: number | null;
  /** Present, and true, on an open item's accrual line only. */
  accrual?: true;
};

export const SETTLED_BEFORE_CUTOVER_SUFFIX = " (settled before cutover)";
export const MIGRATION_CLEARING_DESCRIPTION = "Migration Clearing";
export const OPENING_BALANCE_DESCRIPTION = "Opening Balance";
export const HISTORICAL_RECLASS_DESCRIPTION = "Historical GL Reclassification";
export const OPENING_STATEMENT_BALANCE_DESCRIPTION =
  "Opening Statement Balance";

function netDebit(line: TrialBalanceLine) {
  return line.debit - line.credit;
}

function openingTotal(amounts: number[], scale: number) {
  const total = sumAtScale(amounts, scale);
  if (!Number.isFinite(total)) throw new Error("Invalid opening balance total");
  return total;
}

function appendOpenItemLines(
  items: readonly OpenItem[],
  controlAccountIds: ReadonlySet<string>,
  clearing: MigrationClearingAccount,
  lines: OpeningJournalLine[],
  classByAccount: Map<string, AccountClass>
): void {
  for (const item of items) {
    if (!controlAccountIds.has(item.accountId)) {
      throw new Error(
        `Open item on ${item.accountId} is not on a control account`
      );
    }
    classByAccount.set(item.accountId, item.accountClass);
    const keys = {
      documentType: item.documentType,
      documentId: item.documentId,
      documentLineReference: item.documentLineReference
    };
    lines.push({
      accountId: item.accountId,
      amount: round(item.originalAmount),
      description: item.description,
      ...keys,
      quantity: item.quantity ?? null,
      ...(item.accrual ? { accrual: true as const } : {})
    });
    if (Math.abs(item.settledBeforeCutover) > EPSILON) {
      lines.push({
        accountId: item.accountId,
        amount: round(-item.settledBeforeCutover),
        ...(item.settled
          ? {
              ...keys,
              description: item.settled.description,
              documentLineReference: item.settled.documentLineReference,
              quantity: item.settled.quantity ?? null
            }
          : {
              ...keys,
              description: `${item.description}${SETTLED_BEFORE_CUTOVER_SUFFIX}`,
              quantity: null
            })
      });
    }
  }

  const byAccount = Map.groupBy(items, (item) => item.accountId);
  for (const [accountId, group] of byAccount) {
    const debitValue = openingTotal(
      group.map((item) => debitSigned(item.accountClass, item.amount)),
      SCALE
    );
    if (Math.abs(debitValue) <= EPSILON) continue;
    lines.push({
      accountId: clearing.accountId,
      amount: debitSigned(clearing.accountClass, -debitValue),
      description: MIGRATION_CLEARING_DESCRIPTION,
      documentType: null,
      documentId: null,
      documentLineReference: accountId,
      quantity: null
    });
  }
}

function assertOpeningLinesBalanced(
  lines: readonly OpeningJournalLine[],
  classByAccount: ReadonlyMap<string, AccountClass>,
  label: string
): void {
  const signedAmounts = lines.map((line) => {
    const accountClass = classByAccount.get(line.accountId);
    if (!accountClass) {
      throw new Error(`Opening journal line on ${line.accountId} has no class`);
    }
    return debitSigned(accountClass, line.amount);
  });
  assertBalanced(openingTotal(signedAmounts, SCALE), 0, EPSILON, label);
}

/**
 * The opening journal's lines:
 * - per open item, its original amount with its own description, document
 *   keys and accrual flag, and, when part was settled before the cutover,
 *   that part with the opposite sign under a description the readers ignore;
 * - one Migration Clearing line per control account offsetting its items;
 * - per trial balance row on a non-control account, a line on that account
 *   and a Migration Clearing line offsetting it.
 * A trial balance row on a control account is an assertion only (it feeds
 * `migrationClearingByAccount`), never a line.
 *
 * Migration Clearing must be an Equity account; the lines are signed by its
 * class, and the function refuses lines that do not balance.
 */
export function buildOpeningJournalLines(
  items: OpenItem[],
  trialBalance: TrialBalanceLine[],
  controlAccountIds: ReadonlySet<string>,
  clearing: MigrationClearingAccount
): OpeningJournalLine[] {
  if (clearing.accountClass !== MIGRATION_CLEARING_ACCOUNT_CLASS) {
    throw new Error(
      `Migration Clearing must be an ${MIGRATION_CLEARING_ACCOUNT_CLASS} account, not ${clearing.accountClass}`
    );
  }

  const lines: OpeningJournalLine[] = [];
  const classByAccount = new Map<string, AccountClass>([
    [clearing.accountId, clearing.accountClass]
  ]);

  appendOpenItemLines(
    items,
    controlAccountIds,
    clearing,
    lines,
    classByAccount
  );

  for (const row of trialBalance) {
    if (controlAccountIds.has(row.accountId)) continue;
    const debitValue = netDebit(row);
    if (Math.abs(debitValue) <= EPSILON) continue;
    classByAccount.set(row.accountId, row.accountClass);
    lines.push({
      accountId: row.accountId,
      amount: round(debitSigned(row.accountClass, debitValue)),
      description: OPENING_BALANCE_DESCRIPTION,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      quantity: null
    });
    lines.push({
      accountId: clearing.accountId,
      amount: round(debitSigned(clearing.accountClass, -debitValue)),
      description: MIGRATION_CLEARING_DESCRIPTION,
      documentType: null,
      documentId: null,
      documentLineReference: row.accountId,
      quantity: null
    });
  }

  assertOpeningLinesBalanced(lines, classByAccount, "Opening journal");
  return lines;
}

/** One account's cumulative natural-signed balance from staged Historical journals <= D - 1. */
export type HistoricalAccountBalance = {
  accountId: string;
  accountClass: AccountClass;
  /** Natural-balance-signed cumulative sum of staged Historical lines through D - 1. */
  balance: number;
};

/**
 * Converts staged Historical ending balances to debit/credit `TrialBalanceLine`
 * rows so settlement-precision control evaluation shares one code path.
 */
export function historicalEndingToTrialBalanceLines(
  historicalEnding: readonly HistoricalAccountBalance[]
): TrialBalanceLine[] {
  const byAccount = new Map<
    string,
    { accountClass: AccountClass; amounts: number[] }
  >();
  for (const row of historicalEnding) {
    const debitValue = debitSigned(row.accountClass, row.balance);
    const existing = byAccount.get(row.accountId);
    if (existing) {
      existing.amounts.push(debitValue);
    } else {
      byAccount.set(row.accountId, {
        accountClass: row.accountClass,
        amounts: [debitValue]
      });
    }
  }
  const lines: TrialBalanceLine[] = [];
  for (const [accountId, entry] of byAccount) {
    const debitTotal = normalizeZero(openingTotal(entry.amounts, SCALE));
    lines.push({
      accountId,
      accountClass: entry.accountClass,
      debit: debitTotal > 0 ? round(debitTotal) : 0,
      credit: debitTotal < 0 ? round(-debitTotal) : 0
    });
  }
  return lines;
}

/**
 * Builds the `D - 1` Opening Balance handover journal when comparative
 * `'Historical'` journals already bring every account to its exact `D - 1`
 * balance:
 * - Non-control accounts emit zero lines (zero double-counting).
 * - Each control account (including qualifying bank registers) emits a
 *   `"Historical GL Reclassification"` offset (`-historicalBalance`,
 *   `documentId = null`) paired against `Migration Clearing`, followed by
 *   every document-keyed `OpenItem` paired against `Migration Clearing`.
 * When Historical GL control balances equal Carbon's open sub-ledgers, the
 * handover nets to zero on every control account and `Migration Clearing === 0`.
 */
export function buildHistoricalHandoverLines(args: {
  items: readonly OpenItem[];
  historicalEnding: readonly HistoricalAccountBalance[];
  controlAccountIds: ReadonlySet<string>;
  clearing: MigrationClearingAccount;
}): OpeningJournalLine[] {
  const { items, historicalEnding, controlAccountIds, clearing } = args;
  if (clearing.accountClass !== MIGRATION_CLEARING_ACCOUNT_CLASS) {
    throw new Error(
      `Migration Clearing must be an ${MIGRATION_CLEARING_ACCOUNT_CLASS} account, not ${clearing.accountClass}`
    );
  }

  const lines: OpeningJournalLine[] = [];
  const classByAccount = new Map<string, AccountClass>([
    [clearing.accountId, clearing.accountClass]
  ]);

  const historicalByControl = new Map<
    string,
    { accountClass: AccountClass; amounts: number[] }
  >();
  for (const row of historicalEnding) {
    if (!controlAccountIds.has(row.accountId)) continue;
    const debitValue = debitSigned(row.accountClass, row.balance);
    const existing = historicalByControl.get(row.accountId);
    if (existing) {
      existing.amounts.push(debitValue);
    } else {
      historicalByControl.set(row.accountId, {
        accountClass: row.accountClass,
        amounts: [debitValue]
      });
    }
  }

  for (const [accountId, entry] of historicalByControl) {
    const debitValue = openingTotal(entry.amounts, SCALE);
    if (Math.abs(debitValue) <= EPSILON) continue;
    classByAccount.set(accountId, entry.accountClass);
    lines.push({
      accountId,
      amount: round(debitSigned(entry.accountClass, -debitValue)),
      description: HISTORICAL_RECLASS_DESCRIPTION,
      documentType: null,
      documentId: null,
      documentLineReference: `historical-reclass:${accountId}`,
      quantity: null
    });
    lines.push({
      accountId: clearing.accountId,
      amount: round(debitSigned(clearing.accountClass, debitValue)),
      description: MIGRATION_CLEARING_DESCRIPTION,
      documentType: null,
      documentId: null,
      documentLineReference: accountId,
      quantity: null
    });
  }

  appendOpenItemLines(
    items,
    controlAccountIds,
    clearing,
    lines,
    classByAccount
  );

  assertOpeningLinesBalanced(
    lines,
    classByAccount,
    "Historical handover opening journal"
  );
  return lines;
}

/**
 * Migration Clearing per control account when staged `'Historical'` journals
 * drive the cutover balances at `D - 1`.
 */
export function historicalMigrationClearingByAccount(
  items: readonly OpenItem[],
  historicalEnding: readonly HistoricalAccountBalance[],
  controlAccountIds: ReadonlySet<string>
): {
  rows: MigrationClearingRow[];
  total: number;
  historicalTrialBalanceImbalance: number;
} {
  const carbonAmounts = new Map<string, number[]>();
  for (const item of items) {
    const debitValue = debitSigned(item.accountClass, item.amount);
    const list = carbonAmounts.get(item.accountId);
    if (list) list.push(debitValue);
    else carbonAmounts.set(item.accountId, [debitValue]);
  }

  const historicalControlAmounts = new Map<string, number[]>();
  const allAccountDebits: number[] = [];
  for (const row of historicalEnding) {
    const debitValue = debitSigned(row.accountClass, row.balance);
    allAccountDebits.push(debitValue);
    if (controlAccountIds.has(row.accountId)) {
      const list = historicalControlAmounts.get(row.accountId);
      if (list) list.push(debitValue);
      else historicalControlAmounts.set(row.accountId, [debitValue]);
    }
  }

  const rows = [...controlAccountIds].map((accountId) => {
    const historicalAmount = normalizeZero(
      openingTotal(historicalControlAmounts.get(accountId) ?? [], SCALE)
    );
    const carbonAmount = normalizeZero(
      openingTotal(carbonAmounts.get(accountId) ?? [], SCALE)
    );
    return {
      accountId,
      trialBalance: historicalAmount,
      carbon: carbonAmount,
      difference: normalizeZero(
        openingTotal([historicalAmount, -carbonAmount], SCALE)
      )
    };
  });

  const totalRaw = openingTotal(
    rows.map((row) => row.difference),
    SCALE
  );
  const imbalanceRaw = openingTotal(allAccountDebits, SCALE);
  return {
    rows,
    total: Math.abs(totalRaw) <= EPSILON ? 0 : normalizeZero(totalRaw),
    historicalTrialBalanceImbalance:
      Math.abs(imbalanceRaw) <= EPSILON ? 0 : normalizeZero(imbalanceRaw)
  };
}

export type HistoricalTrialBalanceMismatch = {
  accountId: string;
  historicalDebit: number;
  expectedDebit: number;
  difference: number;
};

/**
 * Compares staged `'Historical'` ending balances at `D - 1` against an
 * optional `expectedTrialBalance` assertion (either supplied inline or saved
 * as a Draft opening trial balance) at settlement precision.
 */
export function validateHistoricalTrialBalanceAssertion(
  historicalEnding: readonly HistoricalAccountBalance[],
  expectedTrialBalance: readonly TrialBalanceLine[],
  currencyDecimals: number = SCALE
): HistoricalTrialBalanceMismatch[] {
  assertCurrencyDecimals(currencyDecimals);
  const historicalAmounts = new Map<string, number[]>();
  for (const row of historicalEnding) {
    const debitValue = debitSigned(row.accountClass, row.balance);
    const list = historicalAmounts.get(row.accountId);
    if (list) list.push(debitValue);
    else historicalAmounts.set(row.accountId, [debitValue]);
  }
  const expectedAmounts = new Map<string, number[]>();
  for (const row of expectedTrialBalance) {
    const debitValue = netDebit(row);
    const list = expectedAmounts.get(row.accountId);
    if (list) list.push(debitValue);
    else expectedAmounts.set(row.accountId, [debitValue]);
  }

  const allIds = new Set([
    ...historicalAmounts.keys(),
    ...expectedAmounts.keys()
  ]);
  const mismatches: HistoricalTrialBalanceMismatch[] = [];
  for (const accountId of [...allIds].sort()) {
    const historicalDebit = normalizeZero(
      openingTotal(historicalAmounts.get(accountId) ?? [], currencyDecimals)
    );
    const expectedDebit = normalizeZero(
      openingTotal(expectedAmounts.get(accountId) ?? [], currencyDecimals)
    );
    const difference = controlAccountDifferenceAtScale(
      historicalDebit,
      expectedDebit,
      currencyDecimals
    );
    if (!equals(difference, 0)) {
      mismatches.push({
        accountId,
        historicalDebit,
        expectedDebit,
        difference
      });
    }
  }
  return mismatches;
}

export type FiscalYearEndCloseWarning = {
  code: "FiscalYearEndClosingJournalDetected";
  externalId: string;
  postingDate: string;
  message: string;
};

/**
 * True when `postingDate` is the final calendar day of a fiscal year starting
 * in `fiscalStartMonth` (1 = January .. 12 = December).
 */
export function isFiscalYearEndDate(
  postingDate: string,
  fiscalStartMonth: number
): boolean {
  const clampedStartMonth = Math.min(
    12,
    Math.max(1, Math.trunc(fiscalStartMonth))
  );
  try {
    const nextDay = parseDate(postingDate).add({ days: 1 });
    return nextDay.day === 1 && nextDay.month === clampedStartMonth;
  } catch {
    return false;
  }
}

/**
 * Detects historical journals dated on a fiscal year-end that post directly
 * between `retainedEarningsAccount` and Income Statement accounts. Carbon
 * computes fiscal year-end closing virtually on financial statements, so
 * importing a physical legacy closing entry would zero out year-end P&L.
 */
export function detectFiscalYearEndCloseWarnings(args: {
  journals: readonly {
    externalId: string;
    postingDate: string;
    lines: readonly {
      accountId: string;
      debit: number;
      credit: number;
    }[];
  }[];
  retainedEarningsAccountId: string | null;
  fiscalStartMonth: number;
  incomeBalanceByAccountId: ReadonlyMap<
    string,
    "Balance Sheet" | "Income Statement" | null
  >;
}): FiscalYearEndCloseWarning[] {
  const {
    journals,
    retainedEarningsAccountId,
    fiscalStartMonth,
    incomeBalanceByAccountId
  } = args;
  if (!retainedEarningsAccountId) return [];

  const warnings: FiscalYearEndCloseWarning[] = [];
  for (const journal of journals) {
    if (!isFiscalYearEndDate(journal.postingDate, fiscalStartMonth)) continue;
    let touchesRetainedEarnings = false;
    let touchesIncomeStatement = false;
    for (const line of journal.lines) {
      if (Math.abs(line.debit) <= EPSILON && Math.abs(line.credit) <= EPSILON) {
        continue;
      }
      if (line.accountId === retainedEarningsAccountId) {
        touchesRetainedEarnings = true;
      }
      if (incomeBalanceByAccountId.get(line.accountId) === "Income Statement") {
        touchesIncomeStatement = true;
      }
    }
    if (touchesRetainedEarnings && touchesIncomeStatement) {
      warnings.push({
        code: "FiscalYearEndClosingJournalDetected",
        externalId: journal.externalId,
        postingDate: journal.postingDate,
        message: `Journal "${journal.externalId}" on fiscal year-end ${journal.postingDate} posts between Retained Earnings and Income Statement account(s). Carbon performs fiscal year-end closing virtually; importing a legacy physical closing journal may zero out year-end P&L.`
      });
    }
  }
  return warnings;
}

/**
 * Counts inclusive calendar months spanning `[earliestDate, latestDate]`.
 * Returns `0` if `earliestDate > latestDate`.
 */
export function countMonthlyPeriodsBetween(
  earliestDate: string,
  latestDate: string
): number {
  const start = startOfMonth(parseDate(earliestDate));
  const end = startOfMonth(parseDate(latestDate));
  if (start.compare(end) > 0) return 0;
  return (end.year - start.year) * 12 + (end.month - start.month) + 1;
}

type BankOpeningAccount = {
  companyId: string;
  bankAccountId: string;
  glAccountId: string;
  glAccountClass: AccountClass;
  currencyCode: string;
};

/** One staged pre-cutover uncleared check or deposit in transit. */
export type OpeningUnclearedBankItem = BankOpeningAccount & {
  id: string;
  transactionDate: string;
  /** Signed in bank-statement convention (+ debit/inflow to GL, - credit/outflow to GL). */
  amount: number;
  checkNumber?: string | null;
  reference?: string | null;
  description: string;
};

export type BankOpeningTieOutResult = {
  bankAccountId: string;
  glAccountId: string;
  openingStatementBalance: number;
  unclearedTotal: number;
  impliedBookBalance: number;
  glBookBalance: number;
  variance: number;
  balanced: boolean;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export type ControlAccountSources = {
  defaultAccountIds: Iterable<string | null | undefined>;
  fixedAssetClassAccountIds?: Iterable<string | null | undefined>;
  itemAccountIds?: Iterable<string | null | undefined>;
  importedControlAccountIds?: Iterable<string | null | undefined>;
};

/**
 * Builds the complete control account set from account defaults, fixed asset
 * class mappings, open/inventory item accounts, and imported control mappings.
 */
export function collectControlAccountIds(
  sources: ControlAccountSources
): Set<string> {
  const ids = new Set<string>();
  for (const group of [
    sources.defaultAccountIds,
    sources.fixedAssetClassAccountIds ?? [],
    sources.itemAccountIds ?? [],
    sources.importedControlAccountIds ?? []
  ]) {
    for (const id of group) {
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * Debit-signed difference between an asserted source balance and Carbon's
 * supporting open-item balance, evaluated at settlement/currency precision.
 * Any single minor-unit miss (e.g. $0.01 in USD, 1 in JPY, 0.001 in KWD) is
 * nonzero and never masked by `MIGRATION_CLEARING_TOLERANCE`.
 */
export function controlAccountDifferenceAtScale(
  trialBalance: number,
  carbon: number,
  currencyDecimals: number = SCALE
): number {
  assertCurrencyDecimals(currencyDecimals);
  const assertedAtScale = openingTotal([trialBalance], currencyDecimals);
  const carbonAtScale = openingTotal([carbon], currencyDecimals);
  return normalizeZero(
    openingTotal([assertedAtScale, -carbonAtScale], currencyDecimals)
  );
}

export type BankOpening = BankOpeningAccount & {
  baseCurrencyCode: string;
  cutoverDate: string;
  openingStatementDate: string;
  openingStatementBalance: number;
  /** Debit-signed GL book balance on `D - 1`. */
  glBookBalance: number;
  unclearedItems: readonly OpeningUnclearedBankItem[];
};

/**
 * The adjusted statement must agree with the ledger.
 * @param currencyDecimals - Settlement precision (`currency.decimalPlaces`).
 * Defaults to internal ledger precision (`SCALE`) when omitted.
 * @throws If the statement or any staged item is invalid for this bank opening.
 */
export function validateBankOpeningTieOut(
  args: BankOpening,
  currencyDecimals = SCALE
): BankOpeningTieOutResult {
  assertCurrencyDecimals(currencyDecimals);
  if (args.openingStatementDate !== dayBeforeCutover(args.cutoverDate)) {
    throw new Error("The opening statement must end the day before cutover");
  }
  if (!args.currencyCode || args.currencyCode !== args.baseCurrencyCode) {
    throw new Error(
      "Bank openings require a statement in the GL base currency"
    );
  }
  if (args.glAccountClass !== "Asset" && args.glAccountClass !== "Liability") {
    throw new Error("A bank opening requires an asset or liability account");
  }
  if (
    !Number.isFinite(args.openingStatementBalance) ||
    !Number.isFinite(args.glBookBalance)
  ) {
    throw new Error("Bank opening balances must be finite");
  }
  const seenIds = new Set<string>();
  const amounts: number[] = [];
  for (const item of args.unclearedItems) {
    if (
      item.companyId !== args.companyId ||
      item.bankAccountId !== args.bankAccountId ||
      item.glAccountId !== args.glAccountId ||
      item.glAccountClass !== args.glAccountClass ||
      item.currencyCode !== args.currencyCode
    ) {
      throw new Error(
        `Uncleared item ${item.id} does not belong to this bank opening`
      );
    }
    if (seenIds.has(item.id)) {
      throw new Error(`Duplicate uncleared item ${item.id}`);
    }
    seenIds.add(item.id);
    if (!isBeforeCutover(item.transactionDate, args.cutoverDate)) {
      throw new Error(`Uncleared item ${item.id} must predate the cutover`);
    }
    if (!Number.isFinite(item.amount) || equals(item.amount, 0)) {
      throw new Error(`Invalid amount for uncleared item ${item.id}`);
    }
    amounts.push(item.amount);
  }

  const sum = (values: number[]) => openingTotal(values, currencyDecimals);
  const openingStatementBalance = normalizeZero(
    sum([args.openingStatementBalance])
  );
  const unclearedTotal = normalizeZero(sum(amounts));
  // A check for half a minor unit rounds differently on its own than as part of a positive balance.
  const impliedBookBalance = normalizeZero(
    sum([args.openingStatementBalance, ...amounts])
  );
  const glBookBalance = normalizeZero(sum([args.glBookBalance]));
  const variance = normalizeZero(sum([impliedBookBalance, -glBookBalance]));

  return {
    bankAccountId: args.bankAccountId,
    glAccountId: args.glAccountId,
    openingStatementBalance,
    unclearedTotal,
    impliedBookBalance,
    glBookBalance,
    variance,
    balanced: equals(variance, 0)
  };
}

/**
 * Split the opening journal into the statement balance and one line per outstanding check or deposit.
 * Only lines linked to outstanding items can match a later statement.
 * @param currencyDecimals - Must match the settlement precision passed to preview/validation.
 * @throws If the bank opening does not reconcile to its GL account.
 */
export function buildBankOpeningOpenItems(
  args: BankOpening,
  currencyDecimals = SCALE
): OpenItem[] {
  const tieOut = validateBankOpeningTieOut(args, currencyDecimals);
  if (!tieOut.balanced) {
    throw new Error(
      `Bank opening for ${args.bankAccountId} differs from the ledger by ${tieOut.variance}`
    );
  }
  const items: OpenItem[] = [];
  const statementNatural = normalizeZero(
    round(
      debitSigned(args.glAccountClass, args.openingStatementBalance),
      currencyDecimals
    )
  );
  if (Math.abs(statementNatural) > EPSILON) {
    items.push({
      openItemType: "Bank Opening",
      accountId: args.glAccountId,
      accountClass: args.glAccountClass,
      amount: statementNatural,
      originalAmount: statementNatural,
      settledBeforeCutover: 0,
      documentType: null,
      documentId: null,
      documentLineReference: `bank-opening-statement:${args.bankAccountId}`,
      description: OPENING_STATEMENT_BALANCE_DESCRIPTION
    });
  }

  for (const item of args.unclearedItems) {
    const natural = normalizeZero(
      round(debitSigned(args.glAccountClass, item.amount), currencyDecimals)
    );
    if (Math.abs(natural) <= EPSILON) continue;
    const labelParts = [item.description.trim()];
    if (item.checkNumber?.trim()) {
      labelParts.push(`Check #${item.checkNumber.trim()}`);
    }
    if (item.reference?.trim()) {
      labelParts.push(`Ref ${item.reference.trim()}`);
    }
    items.push({
      openItemType: "Bank Opening",
      accountId: args.glAccountId,
      accountClass: args.glAccountClass,
      amount: natural,
      originalAmount: natural,
      settledBeforeCutover: 0,
      documentType: null,
      documentId: null,
      documentLineReference: `bank-opening-item:${item.id}`,
      description: labelParts.join(" — "),
      reference: item.reference ?? item.checkNumber ?? null
    });
  }

  return items;
}

export type MigrationClearingRow = {
  accountId: string;
  /** Debit-signed balance the prior system's trial balance asserts. */
  trialBalance: number;
  /** Debit-signed balance of Carbon's open items on the account. */
  carbon: number;
  difference: number;
};

export type ControlAccountAssertionStatus =
  | "matched"
  | "mismatch"
  | "missing-assertion"
  | "explicit-zero-mismatch";

export type ControlAccountAssertion = MigrationClearingRow & {
  /** True when the source trial balance explicitly carried a row for this account (including explicit zero). */
  hasSourceAssertion: boolean;
  /** Debit-signed balance asserted in the source trial balance, or null when omitted. */
  assertedSourceBalance: number | null;
  /** Debit-signed difference evaluated at settlement/currency precision. */
  settlementDifference: number;
  status: ControlAccountAssertionStatus;
};

/**
 * Migration Clearing per control account, and its total. The total is the
 * debit-signed balance Migration Clearing ends at after the opening journal:
 * the sum of the control-account differences plus any imbalance of the trial
 * balance itself. The enable needs it to be zero.
 */
export function migrationClearingByAccount(
  items: OpenItem[],
  trialBalance: TrialBalanceLine[],
  controlAccountIds: ReadonlySet<string>
): { rows: MigrationClearingRow[]; total: number } {
  const carbon = new Map<string, number>();
  for (const item of items) {
    carbon.set(
      item.accountId,
      (carbon.get(item.accountId) ?? 0) +
        debitSigned(item.accountClass, item.amount)
    );
  }
  const asserted = new Map<string, number>();
  let nonControlDebit = 0;
  for (const row of trialBalance) {
    if (controlAccountIds.has(row.accountId)) {
      asserted.set(
        row.accountId,
        (asserted.get(row.accountId) ?? 0) + netDebit(row)
      );
    } else {
      nonControlDebit += netDebit(row);
    }
  }

  const rows = [...controlAccountIds].map((accountId) => {
    const trialBalanceAmount = normalizeZero(
      round(asserted.get(accountId) ?? 0)
    );
    const carbonAmount = normalizeZero(round(carbon.get(accountId) ?? 0));
    return {
      accountId,
      trialBalance: trialBalanceAmount,
      carbon: carbonAmount,
      difference: normalizeZero(round(trialBalanceAmount - carbonAmount))
    };
  });

  const itemsDebit = [...carbon.values()].reduce((sum, v) => sum + v, 0);
  // The clearing lines offset every item and every non-control trial balance
  // row, so the clearing account ends at minus their debit total.
  const total = round(-(itemsDebit + nonControlDebit));
  return { rows, total: total === 0 ? 0 : total };
}

/**
 * Evaluates every control account independently at settlement precision,
 * preserving the distinction between missing assertions and explicit zero
 * assertions, and never letting opposite-sign control differences cancel out.
 */
export function evaluateControlAccountAssertions(
  items: readonly OpenItem[],
  sourceTrialBalance: readonly TrialBalanceLine[],
  controlAccountIds: ReadonlySet<string>,
  requiredAccountIds: ReadonlySet<string> = controlAccountIds,
  currencyDecimals: number = SCALE
): {
  assertions: ControlAccountAssertion[];
  blockers: ControlAccountAssertion[];
} {
  assertCurrencyDecimals(currencyDecimals);
  const carbon = new Map<string, number>();
  for (const item of items) {
    carbon.set(
      item.accountId,
      (carbon.get(item.accountId) ?? 0) +
        debitSigned(item.accountClass, item.amount)
    );
  }
  const asserted = new Map<string, number>();
  const assertedAccountIds = new Set<string>();
  for (const row of sourceTrialBalance) {
    if (!controlAccountIds.has(row.accountId)) continue;
    assertedAccountIds.add(row.accountId);
    asserted.set(
      row.accountId,
      (asserted.get(row.accountId) ?? 0) + netDebit(row)
    );
  }

  const assertions: ControlAccountAssertion[] = [...controlAccountIds].map(
    (accountId) => {
      const hasSourceAssertion = assertedAccountIds.has(accountId);
      const assertedSourceBalance = hasSourceAssertion
        ? normalizeZero(round(asserted.get(accountId) ?? 0))
        : null;
      const trialBalanceAmount = assertedSourceBalance ?? 0;
      const carbonAmount = normalizeZero(round(carbon.get(accountId) ?? 0));
      const difference = normalizeZero(
        round(trialBalanceAmount - carbonAmount)
      );
      const settlementDifference = controlAccountDifferenceAtScale(
        trialBalanceAmount,
        carbonAmount,
        currencyDecimals
      );
      let status: ControlAccountAssertionStatus;
      if (equals(settlementDifference, 0)) {
        status = "matched";
      } else if (!hasSourceAssertion) {
        status = "missing-assertion";
      } else if (equals(assertedSourceBalance ?? 0, 0)) {
        status = "explicit-zero-mismatch";
      } else {
        status = "mismatch";
      }
      return {
        accountId,
        trialBalance: trialBalanceAmount,
        carbon: carbonAmount,
        difference,
        hasSourceAssertion,
        assertedSourceBalance,
        settlementDifference,
        status
      };
    }
  );

  const blockers = assertions.filter(
    (row) => requiredAccountIds.has(row.accountId) && row.status !== "matched"
  );
  return { assertions, blockers };
}

/**
 * Required control balances reconcile independently of offsetting differences
 * and at settlement precision (a single minor-unit miss blocks).
 */
export function migrationReconciliationBlockers(
  rows: MigrationClearingRow[],
  requiredAccountIds: ReadonlySet<string>,
  currencyDecimals: number = SCALE
): MigrationClearingRow[] {
  assertCurrencyDecimals(currencyDecimals);
  return rows.filter((row) => {
    if (!requiredAccountIds.has(row.accountId)) return false;
    const diff = controlAccountDifferenceAtScale(
      row.trialBalance,
      row.carbon,
      currencyDecimals
    );
    return !equals(diff, 0);
  });
}

/**
 * Formats an account-specific refusal message detailing each unreconciled
 * control account's asserted balance, Carbon supporting balance, and difference.
 */
export function formatControlReconciliationError(
  blockers: readonly Pick<
    ControlAccountAssertion,
    "accountId" | "trialBalance" | "carbon" | "settlementDifference" | "status"
  >[],
  options?: {
    accountLabels?: ReadonlyMap<string, string>;
    unreviewedBridge?: boolean;
    staleBridge?: boolean;
  }
): string {
  const details = blockers.map((blocker) => {
    const label =
      options?.accountLabels?.get(blocker.accountId) ?? blocker.accountId;
    const assertedText =
      blocker.status === "missing-assertion"
        ? "missing assertion"
        : `asserted ${blocker.trialBalance}`;
    return `${label} (${assertedText}, Carbon ${blocker.carbon}, difference ${blocker.settlementDifference})`;
  });
  const suffix = options?.staleBridge
    ? " The reviewed trial balance bridge is stale because opening balances changed."
    : options?.unreviewedBridge
      ? " Adopting Carbon balances requires a reviewed bridge or reconciling the source trial balance."
      : "";
  return `Reconcile control accounts on the trial balance before setting up accounting: ${details.join("; ")}.${suffix}`;
}

/**
 * An open item the user may ignore on Migration Clearing: a sales or purchase
 * invoice. Before the cutover another system kept the books, so an invoice
 * open in Carbon may already be settled there. The enable marks an ignored
 * invoice Paid as of the day before the cutover, which every receivables and
 * payables reader already treats as closed. Any other item has no such state:
 * leaving it out of the opening journal would misstate what reads it later.
 *
 * Not an invoice Carbon itself settles on or after the cutover
 * (`settledFromCutoverIds`): that payment's journal credits the control
 * account, which with no opening line would leave it short by the payment.
 */
export function isIgnorableOpenItem(
  item: OpenItem,
  settledFromCutoverIds: ReadonlySet<string>
): boolean {
  return (
    (item.openItemType === "Receivable" || item.openItemType === "Payable") &&
    item.documentType === "Invoice" &&
    item.documentId !== null &&
    !settledFromCutoverIds.has(item.documentId)
  );
}

/**
 * The trial balance with every control account set to Carbon's opening total
 * for it, debit-signed as `migrationClearingByAccount` reports it, and every
 * other row kept. Each control account's difference becomes zero. What is
 * left — the Migration Clearing total — is the amount the trial balance is
 * now out of balance by; it goes to `balancingAccountId` (retained
 * earnings), added to any row already there, so Migration Clearing totals
 * zero and the plug is a trial balance line the user can see and change.
 */
export function applyCarbonToTrialBalance(
  trialBalance: TrialBalanceLine[],
  rows: MigrationClearingRow[],
  controlAccountIds: ReadonlySet<string>,
  balancingAccountId: string
): { accountId: string; debit: number; credit: number }[] {
  if (controlAccountIds.has(balancingAccountId)) {
    throw new Error("The balancing account cannot be a control account");
  }
  const debitByAccount = new Map<string, number>();
  const add = (accountId: string, value: number) =>
    debitByAccount.set(accountId, (debitByAccount.get(accountId) ?? 0) + value);
  for (const line of trialBalance) {
    if (!controlAccountIds.has(line.accountId)) {
      add(line.accountId, netDebit(line));
    }
  }
  for (const row of rows) add(row.accountId, row.carbon);
  const outOfBalance = [...debitByAccount.values()].reduce(
    (sum, value) => sum + value,
    0
  );
  add(balancingAccountId, -outOfBalance);

  return [...debitByAccount].flatMap(([accountId, value]) => {
    const amount = round(value);
    if (Math.abs(amount) <= EPSILON) return [];
    return [
      {
        accountId,
        debit: amount > 0 ? amount : 0,
        credit: amount < 0 ? -amount : 0
      }
    ];
  });
}

/** The layer that opens an item's stock at the cutover. */
export type OpeningLayer = {
  itemId: string;
  quantity: number;
  cost: number;
};

/** An opening layer on one stock stripe: a project, or null for common stock. */
export type StripedOpeningLayer = OpeningLayer & { projectId: string | null };

/**
 * Splits each item's opening layer across its stock stripes, at the item's
 * one unit cost. Each project stripe with stock at the cutover takes its
 * on-hand quantity (never more than the item has left); common stock takes
 * the rest, and the rest of the cost, so the layers of an item sum exactly
 * to its opening layer. `calculateCOGS` relieves a stripe from its own
 * layers only, so a reset without stripes would leave project stock with no
 * layer to relieve.
 */
export function splitOpeningLayersByStripe(
  layers: readonly OpeningLayer[],
  projectOnHand: readonly {
    itemId: string;
    projectId: string;
    quantity: number;
  }[]
): StripedOpeningLayer[] {
  const stripesByItem = Map.groupBy(
    [...projectOnHand]
      .filter((stripe) => stripe.quantity > EPSILON)
      .sort((a, b) => a.projectId.localeCompare(b.projectId)),
    (stripe) => stripe.itemId
  );
  return layers.flatMap((layer) => {
    const unitCost = layer.quantity > 0 ? layer.cost / layer.quantity : 0;
    let quantityLeft = layer.quantity;
    let costLeft = layer.cost;
    const striped: StripedOpeningLayer[] = [];
    for (const stripe of stripesByItem.get(layer.itemId) ?? []) {
      if (quantityLeft <= EPSILON) break;
      const quantity = round(Math.min(stripe.quantity, quantityLeft));
      const cost = round(quantity * unitCost);
      striped.push({
        itemId: layer.itemId,
        projectId: stripe.projectId,
        quantity,
        cost
      });
      quantityLeft = round(quantityLeft - quantity);
      costLeft = round(costLeft - cost);
    }
    if (quantityLeft > EPSILON) {
      striped.push({
        itemId: layer.itemId,
        projectId: null,
        quantity: quantityLeft,
        cost: costLeft
      });
    } else if (striped.length > 0 && costLeft !== 0) {
      // Rounding left a residual and no common layer to hold it.
      const last = striped[striped.length - 1]!;
      last.cost = round(last.cost + costLeft);
    }
    return striped;
  });
}

/**
 * The inventory reset as of the cutover date: one opening layer per item with
 * stock, at the reviewed unit cost. The caller closes every layer dated
 * before the cutover. Cost layers have no location, so on-hand is per item.
 */
export function planInventoryReset(
  onHandAtCutover: { itemId: string; quantity: number }[],
  unitCostByItem: ReadonlyMap<string, number>
): OpeningLayer[] {
  return onHandAtCutover.flatMap(({ itemId, quantity }) => {
    if (quantity <= EPSILON) return [];
    const unitCost = unitCostByItem.get(itemId);
    if (unitCost === undefined) {
      throw new Error(
        `Item ${itemId} has stock at the cutover but no unit cost`
      );
    }
    return [
      { itemId, quantity: round(quantity), cost: round(quantity * unitCost) }
    ];
  });
}

/** An existing pre-cutover (`< D`) inbound cost layer read from `costLedger`. */
export type PreCutoverCostLayerInput = {
  id: string;
  itemId: string;
  projectId: string | null;
  trackedEntityId: string | null;
  postingDate: string;
  /** Normalized UTC ISO timestamp (microsecond precision) for deterministic ordering. */
  createdAt: string;
  entryNumber: number;
  quantity: number;
  cost: number;
  nominalCost?: number;
  itemLedgerType?: Database["public"]["Enums"]["itemLedgerType"];
  costLedgerType?: Database["public"]["Enums"]["costLedgerType"];
  documentType?: Database["public"]["Enums"]["itemLedgerDocumentType"] | null;
  documentId?: string | null;
  externalDocumentId?: string | null;
  supplierId?: string | null;
  /** Explicit intra-day order from migration import metadata when present. */
  sourceOrder?: number | null;
  /** True when the layer originated from an imported opening-layer migration mapping. */
  isImportedOpeningLayer?: boolean;
};

/** A pre-cutover (`< D`) child cost adjustment row (`appliesToCostLedgerId`). */
export type PreCutoverChildAdjustmentInput = {
  id: string;
  appliesToCostLedgerId: string;
  itemId: string;
  projectId: string | null;
  postingDate: string;
  createdAt: string;
  entryNumber: number;
  quantity: number;
  cost: number;
  nominalCost?: number;
  itemLedgerType?: Database["public"]["Enums"]["itemLedgerType"];
  costLedgerType?: Database["public"]["Enums"]["costLedgerType"];
  documentType?: Database["public"]["Enums"]["itemLedgerDocumentType"] | null;
  documentId?: string | null;
  externalDocumentId?: string | null;
  supplierId?: string | null;
};

/** A zero-unit invoice reversal references the exact adjustment it closes. */
export function reversedInvoiceAdjustmentId(child: {
  documentType?: string | null;
  quantity: number;
  externalDocumentId?: string | null;
}): string | undefined {
  return child.documentType === "Purchase Invoice" &&
    Number(child.quantity) === 0
    ? (child.externalDocumentId ?? undefined)
    : undefined;
}

/** A pre-cutover (`< D`) outbound cost relief row (unsigned positive quantity). */
export type PreCutoverReliefInput = {
  id: string;
  itemId: string;
  projectId: string | null;
  postingDate: string;
  createdAt: string;
  entryNumber: number;
  quantity: number;
  trackedEntityIds: readonly string[];
};

/** A surviving pre-cutover child adjustment carried onto a preserved opening layer. */
export type PreservedOpeningLayerChild = {
  sourceChildId: string;
  sourceLayerId: string;
  itemId: string;
  projectId: string | null;
  postingDate: string;
  createdAt: string;
  entryNumber: number;
  quantity: number;
  cost: number;
  nominalCost: number;
  itemLedgerType: Database["public"]["Enums"]["itemLedgerType"];
  costLedgerType: Database["public"]["Enums"]["costLedgerType"];
  documentType: Database["public"]["Enums"]["itemLedgerDocumentType"] | null;
  documentId: string | null;
  externalDocumentId: string | null;
  supplierId: string | null;
};

/** A historical `< D` FIFO/LIFO/serial cost tier preserved intact across cutover. */
export type PreservedOpeningLayer = {
  sourceLayerId: string;
  itemId: string;
  projectId: string | null;
  trackedEntityId: string | null;
  postingDate: string;
  createdAt: string;
  entryNumber: number;
  sourceOrder: number | null;
  /** Deterministic 0-based order within `(itemId, projectId, postingDate)` used to persist strictly ascending `createdAt`. */
  intraDayIndex: number;
  /** Exact remaining quantity as of the cutover boundary (`< cutoverDate`). */
  quantity: number;
  /** Base layer remaining cost at the cutover boundary (excluding children). */
  cost: number;
  /** Exact extended cost at the cutover boundary (`cost + sum(children.cost)`). */
  extendedCost: number;
  children: PreservedOpeningLayerChild[];
  itemLedgerType: Database["public"]["Enums"]["itemLedgerType"];
  costLedgerType: Database["public"]["Enums"]["costLedgerType"];
  documentType: Database["public"]["Enums"]["itemLedgerDocumentType"] | null;
  documentId: string | null;
  externalDocumentId: string | null;
  supplierId: string | null;
  isImportedOpeningLayer: boolean;
};

export type PreservedInventoryIssueCode =
  | "PRESERVATION_REQUIRED_FOR_IMPORTED_LAYERS"
  | "CONTRADICTORY_ITEM_COST_OVERRIDE"
  | "AMBIGUOUS_LAYER_ORDERING"
  | "INVALID_LAYER_DATE"
  | "NEGATIVE_STRIPE_STOCK"
  | "STRIPE_QUANTITY_MISMATCH"
  | "MISSING_PHYSICAL_LOCATION"
  | "NEGATIVE_LOCATION_STOCK"
  | "LOCATION_QUANTITY_MISMATCH"
  | "TRACKED_ENTITY_MISMATCH"
  | "VALUATION_MISMATCH"
  | "ACCOUNT_VALUATION_MISMATCH";

export type PreservedInventoryIssue = {
  code: PreservedInventoryIssueCode;
  itemId?: string;
  accountId?: string;
  projectId?: string | null;
  locationId?: string | null;
  trackedEntityId?: string | null;
  message: string;
};

export type DerivedPreCutoverItemResult = {
  itemId: string;
  layers: PreservedOpeningLayer[];
  totalQuantity: number;
  totalExtendedCost: number;
  issues: PreservedInventoryIssue[];
};

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function compareLayerOrder(
  a: {
    postingDate: string;
    sourceOrder: number | null;
    createdAt: string;
    entryNumber: number;
    id: string;
  },
  b: {
    postingDate: string;
    sourceOrder: number | null;
    createdAt: string;
    entryNumber: number;
    id: string;
  }
): number {
  const byDate = a.postingDate.localeCompare(b.postingDate);
  if (byDate !== 0) return byDate;
  if (a.sourceOrder !== null && b.sourceOrder !== null) {
    const bySource = a.sourceOrder - b.sourceOrder;
    if (bySource !== 0) return bySource;
  }
  const byCreated = a.createdAt.localeCompare(b.createdAt);
  if (byCreated !== 0) return byCreated;
  const byEntry = a.entryNumber - b.entryNumber;
  if (byEntry !== 0) return byEntry;
  return a.id.localeCompare(b.id);
}

/**
 * Derives the exact remaining FIFO/LIFO/serial cost layers and surviving child
 * adjustments AS OF the cutover boundary (`< cutoverDate`) from original
 * pre-cutover inbound layers, pre-cutover child adjustments, and pre-cutover
 * outbound reliefs — never from live `remainingQuantity` (which already
 * reflects post-cutover `>= D` reliefs).
 *
 * Matches live `calculateCOGS` / `relieveLayers` ordering (posting date,
 * explicit source order or `createdAt`, serial specific identification, and
 * chronological child adjustment attachment). Flags ambiguous same-day ties
 * and invalid dates so activation refuses instead of guessing relief order.
 */
export function derivePreCutoverCostLayers(args: {
  itemId: string;
  itemLabel?: string;
  costingMethod: CostingMethod;
  layers: readonly PreCutoverCostLayerInput[];
  children: readonly PreCutoverChildAdjustmentInput[];
  reliefs: readonly PreCutoverReliefInput[];
  fallbackUnitCost: number;
}): DerivedPreCutoverItemResult {
  const label = args.itemLabel ?? args.itemId;
  const issues: PreservedInventoryIssue[] = [];

  const validLayers = args.layers.filter((layer) => layer.quantity > EPSILON);
  const childrenByParent = Map.groupBy(
    args.children,
    (child) => child.appliesToCostLedgerId
  );

  for (const layer of validLayers) {
    if (!ISO_DATE_PATTERN.test(layer.postingDate)) {
      issues.push({
        code: "INVALID_LAYER_DATE",
        itemId: args.itemId,
        projectId: layer.projectId,
        trackedEntityId: layer.trackedEntityId,
        message: `Item ${label} has a pre-cutover cost layer (${layer.id}) with an invalid posting date "${layer.postingDate}".`
      });
    }
  }

  // Validate deterministic ordering across equal posting dates within each
  // `(projectId, trackedEntityId, postingDate)` bucket. Distinct serials
  // relieve by specific identification (`trackedEntityId`) and do not tie
  // against each other.
  const sameDayBuckets = Map.groupBy(
    validLayers,
    (layer) =>
      `${layer.projectId ?? ""}\u0000${layer.trackedEntityId ?? ""}\u0000${layer.postingDate}`
  );
  for (const group of sameDayBuckets.values()) {
    if (group.length <= 1) continue;
    const withSourceOrder = group.filter(
      (layer) => layer.sourceOrder !== null && layer.sourceOrder !== undefined
    );
    const hasImported = group.some((layer) => layer.isImportedOpeningLayer);
    if (withSourceOrder.length > 0) {
      if (withSourceOrder.length !== group.length) {
        issues.push({
          code: "AMBIGUOUS_LAYER_ORDERING",
          itemId: args.itemId,
          projectId: group[0]!.projectId,
          trackedEntityId: group[0]!.trackedEntityId,
          message: `Item ${label} has mixed source ordering on ${group[0]!.postingDate}: some same-day cost layers carry an explicit source sequence and others do not.`
        });
        continue;
      }
      const seenOrders = new Set<number>();
      let duplicateOrder = false;
      for (const layer of group) {
        const order = layer.sourceOrder!;
        if (!Number.isFinite(order) || seenOrders.has(order)) {
          duplicateOrder = true;
          break;
        }
        seenOrders.add(order);
      }
      if (duplicateOrder) {
        issues.push({
          code: "AMBIGUOUS_LAYER_ORDERING",
          itemId: args.itemId,
          projectId: group[0]!.projectId,
          trackedEntityId: group[0]!.trackedEntityId,
          message: `Item ${label} has duplicate or non-finite intra-day source sequence numbers on ${group[0]!.postingDate}, making ${args.costingMethod} relief order ambiguous.`
        });
      }
      continue;
    }

    // No explicit sourceOrder: identical `createdAt` timestamps on the same
    // postingDate are ambiguous whenever layers differ in unit cost, carry
    // child adjustments, or come from an unordered historical import.
    const byCreatedAt = Map.groupBy(group, (layer) => layer.createdAt);
    for (const tied of byCreatedAt.values()) {
      if (tied.length <= 1) continue;
      const first = tied[0]!;
      const firstChildren = childrenByParent.get(first.id) ?? [];
      const firstUnitCost = first.cost / first.quantity;
      const differs = tied.slice(1).some((other) => {
        const otherChildren = childrenByParent.get(other.id) ?? [];
        if (firstChildren.length > 0 || otherChildren.length > 0) return true;
        return !equals(other.cost / other.quantity, firstUnitCost);
      });
      if (differs || hasImported) {
        issues.push({
          code: "AMBIGUOUS_LAYER_ORDERING",
          itemId: args.itemId,
          projectId: first.projectId,
          trackedEntityId: first.trackedEntityId,
          message: `Item ${label} has ${tied.length} cost layers on ${first.postingDate} with identical timestamps and no explicit source order, making ${args.costingMethod} relief order ambiguous.`
        });
      }
    }
  }

  type RuntimeChild = {
    source: PreCutoverChildAdjustmentInput;
    remainingQuantity: number;
  };
  type RuntimeLayer = {
    source: PreCutoverCostLayerInput;
    sourceOrder: number | null;
    remainingQuantity: number;
    children: RuntimeChild[];
  };
  type ChronologicalEvent =
    | {
        kind: "layer";
        createdAt: string;
        tieRank: 0;
        postingDate: string;
        sourceOrder: number | null;
        entryNumber: number;
        id: string;
        layer: PreCutoverCostLayerInput;
      }
    | {
        kind: "child";
        createdAt: string;
        tieRank: 1;
        postingDate: string;
        sourceOrder: null;
        entryNumber: number;
        id: string;
        child: PreCutoverChildAdjustmentInput;
      }
    | {
        kind: "relief";
        createdAt: string;
        tieRank: 2;
        postingDate: string;
        sourceOrder: null;
        entryNumber: number;
        id: string;
        relief: PreCutoverReliefInput;
      };

  const events: ChronologicalEvent[] = [
    ...validLayers.map((layer): ChronologicalEvent => ({
      kind: "layer",
      createdAt: layer.createdAt,
      tieRank: 0,
      postingDate: layer.postingDate,
      sourceOrder:
        layer.sourceOrder !== undefined && layer.sourceOrder !== null
          ? layer.sourceOrder
          : null,
      entryNumber: layer.entryNumber,
      id: layer.id,
      layer
    })),
    ...args.children
      .filter(
        (child) =>
          child.quantity > EPSILON || reversedInvoiceAdjustmentId(child)
      )
      .map((child): ChronologicalEvent => ({
        kind: "child",
        createdAt: child.createdAt,
        tieRank: 1,
        postingDate: child.postingDate,
        sourceOrder: null,
        entryNumber: child.entryNumber,
        id: child.id,
        child
      })),
    ...args.reliefs
      .filter((relief) => relief.quantity > EPSILON)
      .map((relief): ChronologicalEvent => ({
        kind: "relief",
        createdAt: relief.createdAt,
        tieRank: 2,
        postingDate: relief.postingDate,
        sourceOrder: null,
        entryNumber: relief.entryNumber,
        id: relief.id,
        relief
      }))
  ];

  events.sort((a, b) => {
    const byCreated = a.createdAt.localeCompare(b.createdAt);
    if (byCreated !== 0) return byCreated;
    const byRank = a.tieRank - b.tieRank;
    if (byRank !== 0) return byRank;
    if (a.kind === "layer" && b.kind === "layer") {
      return compareLayerOrder(a, b);
    }
    const byEntry = a.entryNumber - b.entryNumber;
    if (byEntry !== 0) return byEntry;
    return a.id.localeCompare(b.id);
  });

  const openByPool = new Map<string, RuntimeLayer[]>();
  const runtimeById = new Map<string, RuntimeLayer>();

  for (const event of events) {
    if (event.kind === "layer") {
      const pool = event.layer.projectId ?? "";
      const runtime: RuntimeLayer = {
        source: event.layer,
        sourceOrder: event.sourceOrder,
        remainingQuantity: event.layer.quantity,
        children: []
      };
      runtimeById.set(event.layer.id, runtime);
      const poolLayers = openByPool.get(pool) ?? [];
      let insertAt = poolLayers.length;
      for (let i = poolLayers.length - 1; i >= 0; i -= 1) {
        const other = poolLayers[i]!;
        const cmp = compareLayerOrder(
          {
            postingDate: other.source.postingDate,
            sourceOrder: other.sourceOrder,
            createdAt: other.source.createdAt,
            entryNumber: other.source.entryNumber,
            id: other.source.id
          },
          {
            postingDate: runtime.source.postingDate,
            sourceOrder: runtime.sourceOrder,
            createdAt: runtime.source.createdAt,
            entryNumber: runtime.source.entryNumber,
            id: runtime.source.id
          }
        );
        if (cmp <= 0) {
          insertAt = i + 1;
          break;
        }
        insertAt = i;
      }
      poolLayers.splice(insertAt, 0, runtime);
      openByPool.set(pool, poolLayers);
      continue;
    }

    if (event.kind === "child") {
      const parent = runtimeById.get(event.child.appliesToCostLedgerId);
      if (parent) {
        const reversed = reversedInvoiceAdjustmentId(event.child);
        if (reversed) {
          const original = parent.children.find(
            (child) => child.source.id === reversed
          );
          if (original) original.remainingQuantity = 0;
          continue;
        }
        parent.children.push({
          source: event.child,
          remainingQuantity: event.child.quantity
        });
      }
      continue;
    }

    const pool = event.relief.projectId ?? "";
    const poolLayers = openByPool.get(pool) ?? [];
    if (poolLayers.length === 0) continue;

    const reliefInput: ReliefLayer[] = poolLayers.map((runtime) => ({
      id: runtime.source.id,
      postingDate: runtime.source.postingDate,
      quantity: runtime.source.quantity,
      cost: runtime.source.cost,
      remainingQuantity: runtime.remainingQuantity,
      trackedEntityId: runtime.source.trackedEntityId,
      children: runtime.children.map((child) => ({
        id: child.source.id,
        quantity: child.source.quantity,
        cost: child.source.cost,
        remainingQuantity: child.remainingQuantity
      }))
    }));
    const result = relieveLayers(
      reliefInput,
      args.costingMethod,
      {
        quantity: event.relief.quantity,
        trackedEntityIds: event.relief.trackedEntityIds
      },
      args.fallbackUnitCost
    );
    for (const runtime of poolLayers) {
      const nextRemaining = result.remaining.get(runtime.source.id);
      if (nextRemaining !== undefined) {
        runtime.remainingQuantity = nextRemaining;
      }
      for (const child of runtime.children) {
        const nextChildRemaining = result.remaining.get(child.source.id);
        if (nextChildRemaining !== undefined) {
          child.remainingQuantity = nextChildRemaining;
        }
      }
    }
    if (result.remaining.size > 0) {
      openByPool.set(
        pool,
        poolLayers.filter((runtime) => runtime.remainingQuantity > EPSILON)
      );
    }
  }

  // Collect all surviving layers across all project stripes in deterministic order.
  const surviving: RuntimeLayer[] = [];
  for (const poolLayers of openByPool.values()) {
    for (const runtime of poolLayers) {
      if (runtime.remainingQuantity > EPSILON) {
        surviving.push(runtime);
      }
    }
  }
  surviving.sort((a, b) => {
    const byProject = (a.source.projectId ?? "").localeCompare(
      b.source.projectId ?? ""
    );
    if (byProject !== 0) return byProject;
    return compareLayerOrder(
      {
        postingDate: a.source.postingDate,
        sourceOrder: a.sourceOrder,
        createdAt: a.source.createdAt,
        entryNumber: a.source.entryNumber,
        id: a.source.id
      },
      {
        postingDate: b.source.postingDate,
        sourceOrder: b.sourceOrder,
        createdAt: b.source.createdAt,
        entryNumber: b.source.entryNumber,
        id: b.source.id
      }
    );
  });

  const intraDayCounter = new Map<string, number>();
  const layers: PreservedOpeningLayer[] = surviving.map((runtime) => {
    const dayKey = `${runtime.source.projectId ?? ""}\u0000${runtime.source.postingDate}`;
    const intraDayIndex = intraDayCounter.get(dayKey) ?? 0;
    intraDayCounter.set(dayKey, intraDayIndex + 1);

    const remainingQuantity = round(runtime.remainingQuantity);
    const fullLayer = equals(remainingQuantity, runtime.source.quantity);
    const baseCost = fullLayer
      ? round(runtime.source.cost)
      : round(
          (runtime.source.cost * remainingQuantity) / runtime.source.quantity
        );

    const preservedChildren: PreservedOpeningLayerChild[] = runtime.children
      .filter((child) => child.remainingQuantity > EPSILON)
      .map((child) => {
        const childQty = round(child.remainingQuantity);
        const fullChild = equals(childQty, child.source.quantity);
        const childCost = fullChild
          ? round(child.source.cost)
          : round((child.source.cost * childQty) / child.source.quantity);
        const sourceNominal = child.source.nominalCost ?? child.source.cost;
        const childNominal = fullChild
          ? round(sourceNominal)
          : round((sourceNominal * childQty) / child.source.quantity);
        return {
          sourceChildId: child.source.id,
          sourceLayerId: runtime.source.id,
          itemId: args.itemId,
          projectId: child.source.projectId ?? runtime.source.projectId,
          postingDate: child.source.postingDate,
          createdAt: child.source.createdAt,
          entryNumber: child.source.entryNumber,
          quantity: childQty,
          cost: childCost,
          nominalCost: childNominal,
          itemLedgerType: child.source.itemLedgerType ?? "Purchase",
          costLedgerType: child.source.costLedgerType ?? "Direct Cost",
          documentType: child.source.documentType ?? "Purchase Invoice",
          documentId: child.source.documentId ?? null,
          externalDocumentId: child.source.externalDocumentId ?? null,
          supplierId: child.source.supplierId ?? null
        };
      });

    const extendedCost = normalizeZero(
      openingTotal(
        [baseCost, ...preservedChildren.map((child) => child.cost)],
        SCALE
      )
    );

    return {
      sourceLayerId: runtime.source.id,
      itemId: args.itemId,
      projectId: runtime.source.projectId,
      trackedEntityId: runtime.source.trackedEntityId,
      postingDate: runtime.source.postingDate,
      createdAt: runtime.source.createdAt,
      entryNumber: runtime.source.entryNumber,
      sourceOrder: runtime.sourceOrder,
      intraDayIndex,
      quantity: remainingQuantity,
      cost: normalizeZero(baseCost),
      extendedCost,
      children: preservedChildren,
      itemLedgerType: runtime.source.itemLedgerType ?? "Purchase",
      costLedgerType: runtime.source.costLedgerType ?? "Direct Cost",
      documentType: runtime.source.documentType ?? "Purchase Receipt",
      documentId: runtime.source.documentId ?? null,
      externalDocumentId: runtime.source.externalDocumentId ?? null,
      supplierId: runtime.source.supplierId ?? null,
      isImportedOpeningLayer: runtime.source.isImportedOpeningLayer === true
    };
  });

  const totalQuantity = normalizeZero(
    openingTotal(
      layers.map((layer) => layer.quantity),
      SCALE
    )
  );
  const totalExtendedCost = normalizeZero(
    openingTotal(
      layers.map((layer) => layer.extendedCost),
      SCALE
    )
  );

  return {
    itemId: args.itemId,
    layers,
    totalQuantity,
    totalExtendedCost,
    issues
  };
}

export type PreservedInventoryPlanItemInput = {
  itemId: string;
  readableId: string;
  name: string;
  costingMethod: string;
  itemTrackingType: string;
  quantity: number;
  unitCost: number;
  value: number;
  costOverridden: boolean;
  inventoryAccountId: string;
};

export type PreservedInventorySummary = {
  preservePreCutoverLayers: boolean;
  preservedItemCount: number;
  preservedLayerCount: number;
  preservedChildAdjustmentCount: number;
  preservedSerialLayerCount: number;
  preservedTotalValue: number;
  resetItemCount: number;
  overriddenLayeredItemIds: string[];
  importedOpeningLayerItemIds: string[];
};

export type PreservedInventoryCutoverPlan = {
  /** Historical `< D` FIFO/LIFO/serial layers kept intact across cutover. */
  preservedLayers: PreservedOpeningLayer[];
  /** Opening reset layers for Standard/Average items (or all items in legacy reset mode). */
  resetLayers: StripedOpeningLayer[];
  /** Per-item opening valuation (`extendedCost` for preserved items, reset cost otherwise). */
  valuationByItem: Map<string, number>;
  /** Per-inventory-GL-account opening valuation matching the opening journal. */
  valuationByAccount: Map<string, number>;
  summary: PreservedInventorySummary;
  issues: PreservedInventoryIssue[];
};

function isLayeredMethod(method: string): method is CostingMethod {
  return method === "FIFO" || method === "LIFO";
}

/**
 * Plans an inventory cutover for either legacy reset mode
 * (`preservePreCutoverLayers = false`) or historical layer preservation mode
 * (`preservePreCutoverLayers = true`):
 * - Requires preservation when full historical FIFO/LIFO/serial layers were
 *   imported via `openingInventoryLayer` mappings.
 * - Refuses manual `accountingCutoverItemCost` overrides that contradict
 *   `preservePreCutoverLayers = true`.
 * - Reconciles quantity and extended cost by `(itemId, projectId)`,
 *   `trackedEntityId` (serial identity), and `inventoryAccountId` (cost pool)
 *   against `getCutoverInventoryValuation` before posting opening journal lines.
 * - Reconciles physical locations independently from `itemLedger`.
 */
export function planPreservedInventoryCutover(args: {
  preservePreCutoverLayers: boolean;
  inventoryItems: readonly PreservedInventoryPlanItemInput[];
  valuationAccounts: readonly { accountId: string; value: number }[];
  stripeOnHand: readonly {
    itemId: string;
    projectId: string | null;
    quantity: number;
  }[];
  locationOnHand: readonly {
    itemId: string;
    locationId: string | null;
    projectId: string | null;
    quantity: number;
  }[];
  trackedEntityOnHand: readonly {
    itemId: string;
    projectId: string | null;
    trackedEntityId: string;
    quantity: number;
  }[];
  derivedByItem: ReadonlyMap<string, DerivedPreCutoverItemResult>;
  overriddenItemIds?: ReadonlySet<string>;
  importedOpeningLayerItemIds?: ReadonlySet<string>;
}): PreservedInventoryCutoverPlan {
  const issues: PreservedInventoryIssue[] = [];
  const overriddenItemIds = args.overriddenItemIds ?? new Set<string>();
  const importedOpeningLayerItemIds =
    args.importedOpeningLayerItemIds ?? new Set<string>();

  const itemById = new Map(
    args.inventoryItems.map((item) => [item.itemId, item])
  );
  const layeredItemsOnHand = args.inventoryItems.filter(
    (item) => isLayeredMethod(item.costingMethod) && item.quantity > EPSILON
  );
  const overriddenLayeredItems = layeredItemsOnHand.filter(
    (item) => item.costOverridden || overriddenItemIds.has(item.itemId)
  );
  const importedLayeredItems = layeredItemsOnHand.filter((item) =>
    importedOpeningLayerItemIds.has(item.itemId)
  );

  // Task 8 step 2: full historical FIFO, LIFO and serial imports require layer
  // preservation, and overrides contradicting them are refused.
  if (!args.preservePreCutoverLayers && importedLayeredItems.length > 0) {
    for (const item of importedLayeredItems) {
      issues.push({
        code: "PRESERVATION_REQUIRED_FOR_IMPORTED_LAYERS",
        itemId: item.itemId,
        message: `Item ${item.readableId} has imported historical ${item.costingMethod} opening layers and requires preservePreCutoverLayers: true.`
      });
      if (item.costOverridden || overriddenItemIds.has(item.itemId)) {
        issues.push({
          code: "CONTRADICTORY_ITEM_COST_OVERRIDE",
          itemId: item.itemId,
          message: `Item ${item.readableId} has a manual opening unit cost override (${item.unitCost}) that contradicts its imported historical ${item.costingMethod} opening layers.`
        });
      }
    }
  }

  if (!args.preservePreCutoverLayers) {
    const projectOnHand = args.stripeOnHand
      .filter(
        (row): row is { itemId: string; projectId: string; quantity: number } =>
          row.projectId !== null && row.quantity > EPSILON
      )
      .map((row) => ({
        itemId: row.itemId,
        projectId: row.projectId,
        quantity: row.quantity
      }));
    const openingLayers: OpeningLayer[] = args.inventoryItems.flatMap(
      (item) => {
        if (item.quantity <= EPSILON) return [];
        return [
          {
            itemId: item.itemId,
            quantity: round(item.quantity),
            cost: round(item.value)
          }
        ];
      }
    );
    const resetLayers = splitOpeningLayersByStripe(
      openingLayers,
      projectOnHand
    );
    const valuationByItem = new Map<string, number>(
      openingLayers.map((layer) => [layer.itemId, layer.cost])
    );
    const valuationByAccount = new Map<string, number>(
      args.valuationAccounts.map((account) => [
        account.accountId,
        round(account.value)
      ])
    );
    return {
      preservedLayers: [],
      resetLayers,
      valuationByItem,
      valuationByAccount,
      summary: {
        preservePreCutoverLayers: false,
        preservedItemCount: 0,
        preservedLayerCount: 0,
        preservedChildAdjustmentCount: 0,
        preservedSerialLayerCount: 0,
        preservedTotalValue: 0,
        resetItemCount: openingLayers.length,
        overriddenLayeredItemIds: overriddenLayeredItems.map(
          (item) => item.itemId
        ),
        importedOpeningLayerItemIds: importedLayeredItems.map(
          (item) => item.itemId
        )
      },
      issues
    };
  }

  // Preservation mode: refuse manual opening unit cost overrides that collapse tiers.
  for (const item of overriddenLayeredItems) {
    issues.push({
      code: "CONTRADICTORY_ITEM_COST_OVERRIDE",
      itemId: item.itemId,
      message: `Item ${item.readableId} has a manual opening unit cost override (${item.unitCost}), which collapses ${item.costingMethod} tiers and conflicts with preservePreCutoverLayers. Clear the override or disable layer preservation.`
    });
  }

  const stripesByItem = Map.groupBy(args.stripeOnHand, (row) => row.itemId);
  const locationsByItem = Map.groupBy(args.locationOnHand, (row) => row.itemId);
  const trackedByItem = Map.groupBy(
    args.trackedEntityOnHand,
    (row) => row.itemId
  );

  // Also check layered items that have negative total stock at cutover, or
  // offsetting project stripes that sum to zero across the item.
  for (const item of args.inventoryItems) {
    if (isLayeredMethod(item.costingMethod) && item.quantity < -EPSILON) {
      issues.push({
        code: "NEGATIVE_STRIPE_STOCK",
        itemId: item.itemId,
        message: `Item ${item.readableId} has negative on-hand stock (${round(item.quantity)}) at the cutover date and cannot preserve historical cost layers.`
      });
    }
  }
  for (const stripe of args.stripeOnHand) {
    if (stripe.quantity >= -EPSILON) continue;
    const item = itemById.get(stripe.itemId);
    if (item && item.quantity > EPSILON) continue; // handled in the per-item loop below
    if (item && !isLayeredMethod(item.costingMethod)) continue;
    issues.push({
      code: "NEGATIVE_STRIPE_STOCK",
      itemId: stripe.itemId,
      projectId: stripe.projectId,
      message: `Item ${item?.readableId ?? stripe.itemId} has negative on-hand stock (${round(stripe.quantity)})${stripe.projectId ? ` on project stripe ${stripe.projectId}` : " in common stock"} at the cutover date.`
    });
  }

  const preservedLayers: PreservedOpeningLayer[] = [];
  const nonLayeredItems: PreservedInventoryPlanItemInput[] = [];
  const valuationByItem = new Map<string, number>();
  const accountCostCollector = new Map<string, number[]>();

  const recordAccountCost = (accountId: string, cost: number) => {
    const list = accountCostCollector.get(accountId) ?? [];
    list.push(cost);
    accountCostCollector.set(accountId, list);
  };

  for (const item of args.inventoryItems) {
    if (item.quantity <= EPSILON) continue;
    if (!isLayeredMethod(item.costingMethod)) {
      nonLayeredItems.push(item);
      valuationByItem.set(item.itemId, round(item.value));
      recordAccountCost(item.inventoryAccountId, round(item.value));
      continue;
    }

    const derived = args.derivedByItem.get(item.itemId) ?? {
      itemId: item.itemId,
      layers: [],
      totalQuantity: 0,
      totalExtendedCost: 0,
      issues: []
    };
    issues.push(...derived.issues);

    // 1. Independent physical location reconciliation from itemLedger.
    const itemLocations = locationsByItem.get(item.itemId) ?? [];
    const locationSumByStripe = new Map<string, number>();
    for (const loc of itemLocations) {
      if (Math.abs(loc.quantity) <= EPSILON) continue;
      if (!loc.locationId) {
        issues.push({
          code: "MISSING_PHYSICAL_LOCATION",
          itemId: item.itemId,
          projectId: loc.projectId,
          locationId: null,
          message: `Item ${item.readableId} has pre-cutover stock (${round(loc.quantity)}) with no physical location.`
        });
      }
      if (loc.quantity < -EPSILON) {
        issues.push({
          code: "NEGATIVE_LOCATION_STOCK",
          itemId: item.itemId,
          projectId: loc.projectId,
          locationId: loc.locationId,
          message: `Item ${item.readableId} has negative on-hand stock (${round(loc.quantity)}) at location ${loc.locationId ?? "(none)"}${loc.projectId ? ` (project ${loc.projectId})` : ""} at the cutover date.`
        });
      }
      const stripeKey = loc.projectId ?? "";
      locationSumByStripe.set(
        stripeKey,
        round((locationSumByStripe.get(stripeKey) ?? 0) + loc.quantity)
      );
    }

    // 2. Stripe (`itemId`, `projectId`) quantity reconciliation.
    const itemStripes = stripesByItem.get(item.itemId) ?? [];
    const stripeQtyByKey = new Map<string, number>();
    for (const stripe of itemStripes) {
      if (Math.abs(stripe.quantity) <= EPSILON) continue;
      const stripeKey = stripe.projectId ?? "";
      stripeQtyByKey.set(
        stripeKey,
        round((stripeQtyByKey.get(stripeKey) ?? 0) + stripe.quantity)
      );
      if (stripe.quantity < -EPSILON) {
        issues.push({
          code: "NEGATIVE_STRIPE_STOCK",
          itemId: item.itemId,
          projectId: stripe.projectId,
          message: `Item ${item.readableId} has negative on-hand stock (${round(stripe.quantity)})${stripe.projectId ? ` on project stripe ${stripe.projectId}` : " in common stock"} at the cutover date.`
        });
      }
    }

    const layerQtyByStripe = new Map<string, number>();
    for (const layer of derived.layers) {
      const stripeKey = layer.projectId ?? "";
      layerQtyByStripe.set(
        stripeKey,
        round((layerQtyByStripe.get(stripeKey) ?? 0) + layer.quantity)
      );
    }

    const allStripeKeys = new Set([
      ...stripeQtyByKey.keys(),
      ...layerQtyByStripe.keys(),
      ...locationSumByStripe.keys()
    ]);
    for (const stripeKey of allStripeKeys) {
      const projectId = stripeKey === "" ? null : stripeKey;
      const stripeQty = stripeQtyByKey.get(stripeKey) ?? 0;
      const locationQty = locationSumByStripe.get(stripeKey) ?? 0;
      const layerQty = layerQtyByStripe.get(stripeKey) ?? 0;
      if (!equals(locationQty, stripeQty)) {
        issues.push({
          code: "LOCATION_QUANTITY_MISMATCH",
          itemId: item.itemId,
          projectId,
          message: `Item ${item.readableId} physical location quantities (${locationQty}) do not match stripe on-hand (${stripeQty})${projectId ? ` on project ${projectId}` : ""}.`
        });
      }
      if (!equals(layerQty, stripeQty)) {
        issues.push({
          code: "STRIPE_QUANTITY_MISMATCH",
          itemId: item.itemId,
          projectId,
          message: `Item ${item.readableId} preserved cost layer quantity (${layerQty}) does not match pre-cutover on-hand (${stripeQty})${projectId ? ` on project stripe ${projectId}` : ""}: source cost history is incomplete.`
        });
      }
    }

    // 3. Serial / tracked entity reconciliation (`itemId`, `projectId`, `trackedEntityId`).
    const itemTracked = trackedByItem.get(item.itemId) ?? [];
    const trackedOnHandByKey = new Map<string, number>();
    for (const row of itemTracked) {
      if (Math.abs(row.quantity) <= EPSILON) continue;
      const key = `${row.projectId ?? ""}\u0000${row.trackedEntityId}`;
      trackedOnHandByKey.set(
        key,
        round((trackedOnHandByKey.get(key) ?? 0) + row.quantity)
      );
      if (row.quantity < -EPSILON) {
        issues.push({
          code: "TRACKED_ENTITY_MISMATCH",
          itemId: item.itemId,
          projectId: row.projectId,
          trackedEntityId: row.trackedEntityId,
          message: `Item ${item.readableId} tracked unit ${row.trackedEntityId} has negative on-hand stock (${round(row.quantity)}) at the cutover date.`
        });
      }
    }

    const stampedQtyByKey = new Map<string, number>();
    for (const layer of derived.layers) {
      if (!layer.trackedEntityId) continue;
      const key = `${layer.projectId ?? ""}\u0000${layer.trackedEntityId}`;
      stampedQtyByKey.set(
        key,
        round((stampedQtyByKey.get(key) ?? 0) + layer.quantity)
      );
    }

    for (const [key, stampedQty] of stampedQtyByKey) {
      const [stripeKey, trackedEntityId] = key.split("\u0000") as [
        string,
        string
      ];
      const projectId = stripeKey === "" ? null : stripeKey;
      const onHandQty = trackedOnHandByKey.get(key) ?? 0;
      if (onHandQty <= EPSILON || stampedQty > onHandQty + EPSILON) {
        issues.push({
          code: "TRACKED_ENTITY_MISMATCH",
          itemId: item.itemId,
          projectId,
          trackedEntityId,
          message: `Item ${item.readableId} preserved layer for tracked unit ${trackedEntityId} (${stampedQty}) does not match pre-cutover on-hand (${onHandQty}).`
        });
      } else if (
        item.itemTrackingType === "Serial" &&
        !equals(stampedQty, onHandQty)
      ) {
        issues.push({
          code: "TRACKED_ENTITY_MISMATCH",
          itemId: item.itemId,
          projectId,
          trackedEntityId,
          message: `Serial unit ${trackedEntityId} of item ${item.readableId} has preserved layer quantity ${stampedQty} instead of ${onHandQty}.`
        });
      }
    }

    if (
      item.itemTrackingType === "Serial" &&
      importedOpeningLayerItemIds.has(item.itemId)
    ) {
      for (const [key, onHandQty] of trackedOnHandByKey) {
        if (onHandQty <= EPSILON) continue;
        const [stripeKey, trackedEntityId] = key.split("\u0000") as [
          string,
          string
        ];
        const stampedQty = stampedQtyByKey.get(key) ?? 0;
        if (!equals(stampedQty, onHandQty)) {
          issues.push({
            code: "TRACKED_ENTITY_MISMATCH",
            itemId: item.itemId,
            projectId: stripeKey === "" ? null : stripeKey,
            trackedEntityId,
            message: `Imported serial unit ${trackedEntityId} of item ${item.readableId} is missing a matching preserved serial cost layer.`
          });
        }
      }
    }

    // 4. Reconcile extended cost per item against `getCutoverInventoryValuation`.
    const expectedItemValue = round(item.value);
    if (
      !item.costOverridden &&
      !overriddenItemIds.has(item.itemId) &&
      !equals(derived.totalExtendedCost, expectedItemValue)
    ) {
      issues.push({
        code: "VALUATION_MISMATCH",
        itemId: item.itemId,
        accountId: item.inventoryAccountId,
        message: `Item ${item.readableId} preserved cost layers total ${derived.totalExtendedCost}, which disagrees with cutover inventory valuation ${expectedItemValue}.`
      });
    }

    preservedLayers.push(...derived.layers);
    valuationByItem.set(item.itemId, derived.totalExtendedCost);
    recordAccountCost(item.inventoryAccountId, derived.totalExtendedCost);
  }

  // 5. Reconcile extended cost by inventory GL account / cost pool against `getCutoverInventoryValuation`.
  const valuationByAccount = new Map<string, number>();
  for (const [accountId, costs] of accountCostCollector) {
    const total = normalizeZero(openingTotal(costs, SCALE));
    if (Math.abs(total) > EPSILON) {
      valuationByAccount.set(accountId, total);
    }
  }
  const expectedByAccount = new Map<string, number>(
    args.valuationAccounts.map((account) => [
      account.accountId,
      round(account.value)
    ])
  );
  const allAccounts = new Set([
    ...valuationByAccount.keys(),
    ...expectedByAccount.keys()
  ]);
  for (const accountId of allAccounts) {
    const actual = valuationByAccount.get(accountId) ?? 0;
    const expected = expectedByAccount.get(accountId) ?? 0;
    if (!equals(actual, expected)) {
      const hasOverrideOnAccount = overriddenLayeredItems.some(
        (item) => item.inventoryAccountId === accountId
      );
      if (!hasOverrideOnAccount) {
        issues.push({
          code: "ACCOUNT_VALUATION_MISMATCH",
          accountId,
          message: `Preserved inventory layers on account ${accountId} total ${actual}, which disagrees with cutover inventory valuation ${expected}.`
        });
      }
    }
  }

  // Non-FIFO/LIFO items (Standard, Average) still open via reset layers split by project stripe.
  const nonLayeredProjectOnHand = args.stripeOnHand
    .filter(
      (row): row is { itemId: string; projectId: string; quantity: number } =>
        row.projectId !== null &&
        row.quantity > EPSILON &&
        !isLayeredMethod(itemById.get(row.itemId)?.costingMethod ?? "")
    )
    .map((row) => ({
      itemId: row.itemId,
      projectId: row.projectId,
      quantity: row.quantity
    }));
  const resetLayers = splitOpeningLayersByStripe(
    nonLayeredItems.map((item) => ({
      itemId: item.itemId,
      quantity: round(item.quantity),
      cost: round(item.value)
    })),
    nonLayeredProjectOnHand
  );

  const preservedItemIds = new Set(
    preservedLayers.map((layer) => layer.itemId)
  );
  const preservedChildAdjustmentCount = preservedLayers.reduce(
    (sum, layer) => sum + layer.children.length,
    0
  );
  const preservedSerialLayerCount = preservedLayers.filter(
    (layer) => layer.trackedEntityId !== null
  ).length;
  const preservedTotalValue = normalizeZero(
    openingTotal(
      preservedLayers.map((layer) => layer.extendedCost),
      SCALE
    )
  );

  return {
    preservedLayers,
    resetLayers,
    valuationByItem,
    valuationByAccount,
    summary: {
      preservePreCutoverLayers: true,
      preservedItemCount: preservedItemIds.size,
      preservedLayerCount: preservedLayers.length,
      preservedChildAdjustmentCount,
      preservedSerialLayerCount,
      preservedTotalValue,
      resetItemCount: nonLayeredItems.length,
      overriddenLayeredItemIds: overriddenLayeredItems.map(
        (item) => item.itemId
      ),
      importedOpeningLayerItemIds: importedLayeredItems.map(
        (item) => item.itemId
      )
    },
    issues
  };
}

/** Formats preserved inventory cutover blockers into one actionable refusal message. */
export function formatPreservedInventoryIssues(
  issues: readonly PreservedInventoryIssue[]
): string {
  if (issues.length === 0) return "";
  if (issues.length === 1) return issues[0]!.message;
  return `Cannot activate accounting with the current inventory layer preservation state: ${issues.map((issue) => issue.message).join(" ")}`;
}

/**
 * Verifies the inventory valuation totals bound to activation confirmation
 * against the locked live valuation. Returns null when matched, or a refusal
 * reason when stale or changed under lock.
 */
export function validateExpectedInventoryConfirmation(args: {
  preservePreCutoverLayers: boolean;
  actualTotal: number;
  actualAccounts: readonly { accountId: string; value: number }[];
  expectedInventoryTotal?: number;
  expectedInventoryByAccount?: Readonly<Record<string, number>>;
}): string | null {
  const modeLabel = args.preservePreCutoverLayers
    ? "preservePreCutoverLayers=true"
    : "preservePreCutoverLayers=false";
  if (args.expectedInventoryTotal !== undefined) {
    if (!Number.isFinite(args.expectedInventoryTotal)) {
      return `Invalid expected inventory total for activation (${modeLabel}).`;
    }
    const expected = round(args.expectedInventoryTotal);
    const actual = round(args.actualTotal);
    if (!equals(actual, expected)) {
      return `Inventory valuation changed before activation (expected ${expected}, current ${actual} under ${modeLabel}). Refresh and confirm again.`;
    }
  }
  if (args.expectedInventoryByAccount !== undefined) {
    const actualByAccount = new Map<string, number>(
      args.actualAccounts.map((row) => [row.accountId, round(row.value)])
    );
    const allAccountIds = new Set([
      ...actualByAccount.keys(),
      ...Object.keys(args.expectedInventoryByAccount)
    ]);
    for (const accountId of allAccountIds) {
      const rawExpected = args.expectedInventoryByAccount[accountId] ?? 0;
      if (!Number.isFinite(rawExpected)) {
        return `Invalid expected inventory balance for account ${accountId} (${modeLabel}).`;
      }
      const expected = round(rawExpected);
      const actual = actualByAccount.get(accountId) ?? 0;
      if (!equals(actual, expected)) {
        return `Inventory valuation changed before activation on account ${accountId} (expected ${expected}, current ${actual} under ${modeLabel}). Refresh and confirm again.`;
      }
    }
  }
  return null;
}

/** A layer with its adjustments, or a negative quantity that relieved stock. */
export type LayerBeforeCutover = {
  quantity: number;
  cost: number;
  postingDate?: string;
  projectId?: string | null;
  trackedEntityId?: string | null;
};

/**
 * Replay one item's movements in the order they were entered. Today's
 * remaining quantities include movements after the cutover. Each project
 * draws only from its own stock, as it does in `calculateCOGS`.
 */
export function unitCostAtCutover(
  rows: LayerBeforeCutover[],
  onHandAtCutover: number,
  costingMethod: CostingMethod,
  fallbackUnitCost: number
): number {
  if (onHandAtCutover <= EPSILON) return fallbackUnitCost;
  const layers: ReliefLayer[] = [];
  const events: ReliefEvent[] = [];
  const methodByItem = new Map<string, CostingMethod>();
  const fallbackUnitCostByItem = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    const itemId = row.projectId ?? "";
    const id = String(index);
    if (row.quantity > EPSILON) {
      const layer = {
        id,
        postingDate: row.postingDate,
        quantity: row.quantity,
        cost: row.cost,
        remainingQuantity: row.quantity,
        trackedEntityId: row.trackedEntityId ?? null,
        children: []
      };
      layers.push(layer);
      events.push({ kind: "layer", itemId, layer });
    } else if (row.quantity < -EPSILON) {
      methodByItem.set(itemId, costingMethod);
      fallbackUnitCostByItem.set(itemId, fallbackUnitCost);
      events.push({
        kind: "relief",
        itemId,
        key: id,
        quantity: -row.quantity,
        trackedEntityIds: row.trackedEntityId ? [row.trackedEntityId] : []
      });
    }
  }
  const { remainingById } = replayReliefs({
    events,
    methodByItem,
    fallbackUnitCostByItem
  });
  // Value the units still held first. A job return opens no layer, so
  // those units take the cost of the last stock relieved.
  layers.sort((a, b) =>
    (a.postingDate ?? "").localeCompare(b.postingDate ?? "")
  );
  if (costingMethod === "FIFO") layers.reverse();
  let toCover = onHandAtCutover;
  let value = 0;
  for (const held of [true, false]) {
    for (const layer of layers) {
      if (toCover <= EPSILON) break;
      const remaining = remainingById.get(layer.id) ?? 0;
      const available = held ? remaining : layer.quantity - remaining;
      if (available <= EPSILON) continue;
      const take = Math.min(toCover, available);
      value += (take * layer.cost) / layer.quantity;
      toCover -= take;
    }
  }
  if (toCover > EPSILON) value += toCover * fallbackUnitCost;
  return round(value / onHandAtCutover);
}

/** A layer the re-cost opens: the opening layer or an inbound layer after
 *  the cutover, at its full quantity, with its adjustment children. */
export type RecostLayer = ReliefLayer & { itemId: string };

/** An outbound movement after the cutover; quantity and cost are positive. */
export type RecostOutbound = {
  costLedgerId: string;
  itemId: string;
  quantity: number;
  cost: number;
  /** The serial units leaving with it. */
  trackedEntityIds: readonly string[];
};

/** A child adjustment attached chronologically to an existing layer during replay. */
export type RecostChildAttachment = {
  parentLayerId: string;
  itemId: string;
  reversesChildId?: string;
  child: ReliefChild;
};

/** The re-cost's ledger, in order: the opening layers first, then every
 *  inbound layer, chronological child adjustment, and outbound movement after
 *  the cutover as it was posted. A layer with `costOf` takes its cost from
 *  that outbound movement (stock moved at cost between pools, see `ReliefEvent`). */
export type RecostEvent =
  | { layer: RecostLayer; costOf?: string }
  | { child: RecostChildAttachment }
  | { outbound: RecostOutbound };

/**
 * Re-costs the outbound movements dated on or after the cutover against the
 * opening layers (reset or preserved): the events run in order, each outbound
 * movement relieving the layers open at that point as `calculateCOGS` relieves
 * them (`replayReliefs` / `relieveLayers`). Only FIFO and LIFO items relieve
 * layers; the caller passes those only, as Standard and Average cost from
 * `itemCost`. Returns each movement's new cost and its difference from the
 * stored one, and the remaining quantity of every layer and child.
 */
export function recostOutbound(
  events: readonly RecostEvent[],
  methodByItem: ReadonlyMap<string, CostingMethod>,
  fallbackUnitCostByItem: ReadonlyMap<string, number>
): {
  movements: { costLedgerId: string; newCost: number; delta: number }[];
  remainingById: Map<string, number>;
  /** The new cost of each layer that took it from a movement (`costOf`). */
  layerCostById: Map<string, number>;
} {
  const outbound = events.flatMap((event) =>
    "outbound" in event ? [event.outbound] : []
  );
  const hasChronologicalChildren = events.some((event) => "child" in event);
  if (!hasChronologicalChildren) {
    const { costByKey, remainingById, layerCostById } = replayReliefs({
      events: events.map((event): ReliefEvent => {
        if ("layer" in event) {
          return {
            kind: "layer",
            itemId: event.layer.itemId,
            layer: event.layer,
            costOf: event.costOf
          };
        }
        if ("outbound" in event) {
          return {
            kind: "relief",
            key: event.outbound.costLedgerId,
            itemId: event.outbound.itemId,
            quantity: event.outbound.quantity,
            trackedEntityIds: event.outbound.trackedEntityIds
          };
        }
        throw new Error("Unexpected child event");
      }),
      methodByItem,
      fallbackUnitCostByItem
    });
    return {
      movements: outbound.map((movement) => {
        const newCost = costByKey.get(movement.costLedgerId) ?? 0;
        return {
          costLedgerId: movement.costLedgerId,
          newCost,
          delta: round(newCost - movement.cost)
        };
      }),
      remainingById,
      layerCostById
    };
  }

  // Chronological replay with mid-stream child adjustments: identical relief
  // order and arithmetic to `replayReliefs`, using `relieveLayers`.
  const open = new Map<string, ReliefLayer[]>();
  const layerById = new Map<string, ReliefLayer>();
  const costByKey = new Map<string, number>();
  const quantityByKey = new Map<string, number>();
  const remainingById = new Map<string, number>();
  const layerCostById = new Map<string, number>();

  for (const event of events) {
    if ("layer" in event) {
      const layer: ReliefLayer = {
        ...event.layer,
        children: event.layer.children.map((child) => ({ ...child }))
      };
      if (event.costOf !== undefined) {
        const reliefCost = costByKey.get(event.costOf);
        const reliefQuantity = quantityByKey.get(event.costOf);
        if (reliefCost === undefined || !reliefQuantity) {
          throw new Error(
            `Layer ${layer.id} takes its cost from relief ${event.costOf}, which has not run`
          );
        }
        layer.cost = round((reliefCost * layer.quantity) / reliefQuantity);
        layerCostById.set(layer.id, layer.cost);
      }
      const layers = open.get(event.layer.itemId) ?? [];
      const { postingDate } = layer;
      const index = postingDate
        ? layers.findLastIndex(
            (other) => (other.postingDate ?? "") <= postingDate
          ) + 1
        : layers.length;
      layers.splice(index, 0, layer);
      open.set(event.layer.itemId, layers);
      layerById.set(layer.id, layer);
      remainingById.set(layer.id, layer.remainingQuantity);
      for (const child of layer.children) {
        remainingById.set(child.id, child.remainingQuantity);
      }
      continue;
    }

    if ("child" in event) {
      const parent = layerById.get(event.child.parentLayerId);
      if (!parent) {
        throw new Error(
          `Cost adjustment ${event.child.child.id} references layer ${event.child.parentLayerId}, which is not open`
        );
      }
      if (event.child.reversesChildId) {
        const original = parent.children.find(
          (child) => child.id === event.child.reversesChildId
        );
        // A fully relieved adjustment before cutover has no opening child.
        if (original) {
          original.remainingQuantity = 0;
          remainingById.set(original.id, 0);
        }
        remainingById.set(event.child.child.id, 0);
        continue;
      }
      const childCopy: ReliefChild = { ...event.child.child };
      parent.children.push(childCopy);
      remainingById.set(childCopy.id, childCopy.remainingQuantity);
      continue;
    }

    const method = methodByItem.get(event.outbound.itemId);
    const fallbackUnitCost = fallbackUnitCostByItem.get(event.outbound.itemId);
    if (!method || fallbackUnitCost === undefined) {
      throw new Error(
        `Item ${event.outbound.itemId} has no costing method or unit cost to relieve its layers`
      );
    }
    const layers = open.get(event.outbound.itemId) ?? [];
    const result = relieveLayers(
      layers,
      method,
      {
        quantity: event.outbound.quantity,
        trackedEntityIds: event.outbound.trackedEntityIds
      },
      fallbackUnitCost
    );
    costByKey.set(event.outbound.costLedgerId, round(result.totalCost));
    quantityByKey.set(event.outbound.costLedgerId, event.outbound.quantity);
    for (const layer of layers) {
      const layerRemaining = result.remaining.get(layer.id);
      if (layerRemaining !== undefined) {
        layer.remainingQuantity = layerRemaining;
      }
      for (const child of layer.children) {
        const childRemaining = result.remaining.get(child.id);
        if (childRemaining !== undefined) {
          child.remainingQuantity = childRemaining;
        }
      }
    }
    for (const [id, quantity] of result.remaining) {
      remainingById.set(id, quantity);
    }
    if (result.remaining.size > 0) {
      open.set(
        event.outbound.itemId,
        layers.filter((layer) => layer.remainingQuantity > EPSILON)
      );
    }
  }

  for (const [id, quantity] of remainingById) {
    remainingById.set(id, round(quantity));
  }

  return {
    movements: outbound.map((movement) => {
      const newCost = costByKey.get(movement.costLedgerId) ?? 0;
      return {
        costLedgerId: movement.costLedgerId,
        newCost,
        delta: round(newCost - movement.cost)
      };
    }),
    remainingById,
    layerCostById
  };
}
