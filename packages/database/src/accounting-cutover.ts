// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The pure decisions of the accounting cutover: the opening journal, Migration
// Clearing per control account, the inventory reset and the re-costing of
// outbound movements after the cutover date. No database reads or writes here —
// the enable transaction feeds these and writes what they return.

import { parseDate } from "@internationalized/date";
import { isBeforeCutover } from "./accounting-cutover-dates";
import {
  type CostingMethod,
  type ReliefEvent,
  type ReliefLayer,
  replayReliefs
} from "./cost-relief";
import { type AccountClass, debitSigned } from "./ledger";
import { assertBalanced, EPSILON, equals, round } from "./precision";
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

function appendOpenItemLines(
  items: readonly OpenItem[],
  controlAccountIds: ReadonlySet<string>,
  clearing: MigrationClearingAccount,
  lines: OpeningJournalLine[],
  classByAccount: Map<string, AccountClass>
): void {
  const debitByControlAccount = new Map<string, number>();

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
    debitByControlAccount.set(
      item.accountId,
      (debitByControlAccount.get(item.accountId) ?? 0) +
        debitSigned(item.accountClass, item.amount)
    );
  }

  for (const [accountId, debitValue] of debitByControlAccount) {
    if (Math.abs(debitValue) <= EPSILON) continue;
    lines.push({
      accountId: clearing.accountId,
      amount: round(debitSigned(clearing.accountClass, -debitValue)),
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
  let debits = 0;
  let credits = 0;
  for (const line of lines) {
    const accountClass = classByAccount.get(line.accountId);
    if (!accountClass) {
      throw new Error(`Opening journal line on ${line.accountId} has no class`);
    }
    const debitValue = debitSigned(accountClass, line.amount);
    if (debitValue > 0) debits += debitValue;
    else credits -= debitValue;
  }
  assertBalanced(debits, credits, EPSILON, label);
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
 * Builds the `D - 1` Opening Balance handover journal when comparative
 * `'Historical'` journals already bring every account to its exact `D - 1`
 * balance:
 * - Non-control accounts emit zero lines (no double-counting).
 * - Each control account emits a `"Historical GL Reclassification"` line
 *   (`-historicalBalance`) paired against `Migration Clearing`, followed by
 *   every document-keyed `OpenItem` paired against `Migration Clearing`.
 * @throws If the historical ledger does not balance or the handover is invalid.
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

  // The clearing account must also start at zero. No open item may use it.
  const reconciliation = historicalMigrationClearingByAccount(
    items,
    historicalEnding,
    new Set([...controlAccountIds, clearing.accountId])
  );
  assertBalanced(
    reconciliation.historicalTrialBalanceImbalance,
    0,
    EPSILON,
    "Historical trial balance"
  );

  const lines: OpeningJournalLine[] = [];
  const classByAccount = new Map<string, AccountClass>([
    [clearing.accountId, clearing.accountClass]
  ]);

  for (const row of historicalEnding) {
    classByAccount.set(row.accountId, row.accountClass);
  }

  // The handover must leave every control unchanged even if differences offset.
  for (const { accountId, trialBalance, difference } of reconciliation.rows) {
    if (!equals(difference, 0)) {
      throw new Error(
        `Historical control account ${accountId} differs from open items by ${difference}`
      );
    }
    if (equals(trialBalance, 0)) continue;
    const accountClass = classByAccount.get(accountId)!;
    lines.push({
      accountId,
      amount: debitSigned(accountClass, -trialBalance),
      description: HISTORICAL_RECLASS_DESCRIPTION,
      documentType: null,
      documentId: null,
      documentLineReference: null,
      quantity: null
    });
    lines.push({
      accountId: clearing.accountId,
      amount: debitSigned(clearing.accountClass, trialBalance),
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
  const carbon = new Map<string, number>();
  for (const item of items) {
    carbon.set(
      item.accountId,
      (carbon.get(item.accountId) ?? 0) +
        debitSigned(item.accountClass, item.amount)
    );
  }

  const historicalControl = new Map<string, number>();
  let allAccountsDebit = 0;
  for (const row of historicalEnding) {
    const debitValue = debitSigned(row.accountClass, row.balance);
    allAccountsDebit += debitValue;
    if (controlAccountIds.has(row.accountId)) {
      historicalControl.set(
        row.accountId,
        (historicalControl.get(row.accountId) ?? 0) + debitValue
      );
    }
  }

  const rows = [...controlAccountIds].map((accountId) => {
    const historicalAmount = round(historicalControl.get(accountId) ?? 0);
    const carbonAmount = round(carbon.get(accountId) ?? 0);
    return {
      accountId,
      trialBalance: historicalAmount,
      carbon: carbonAmount,
      difference: round(historicalAmount - carbonAmount)
    };
  });

  const totalRaw = round(rows.reduce((sum, row) => sum + row.difference, 0));
  const imbalanceRaw = round(allAccountsDebit);
  return {
    rows,
    total: Math.abs(totalRaw) <= EPSILON ? 0 : totalRaw,
    historicalTrialBalanceImbalance:
      Math.abs(imbalanceRaw) <= EPSILON ? 0 : imbalanceRaw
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
 * optional caller-supplied `expectedTrialBalance` assertion.
 */
export function validateHistoricalTrialBalanceAssertion(
  historicalEnding: readonly HistoricalAccountBalance[],
  expectedTrialBalance: readonly TrialBalanceLine[],
  tolerance: number = EPSILON
): HistoricalTrialBalanceMismatch[] {
  const historicalByAccount = new Map<string, number>();
  for (const row of historicalEnding) {
    historicalByAccount.set(
      row.accountId,
      (historicalByAccount.get(row.accountId) ?? 0) +
        debitSigned(row.accountClass, row.balance)
    );
  }
  const expectedByAccount = new Map<string, number>();
  for (const row of expectedTrialBalance) {
    expectedByAccount.set(
      row.accountId,
      (expectedByAccount.get(row.accountId) ?? 0) + netDebit(row)
    );
  }

  const allIds = new Set([
    ...historicalByAccount.keys(),
    ...expectedByAccount.keys()
  ]);
  const mismatches: HistoricalTrialBalanceMismatch[] = [];
  for (const accountId of [...allIds].sort()) {
    const historicalDebit = round(historicalByAccount.get(accountId) ?? 0);
    const expectedDebit = round(expectedByAccount.get(accountId) ?? 0);
    const difference = round(historicalDebit - expectedDebit);
    if (!equals(difference, 0, tolerance)) {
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

type BankOpening = BankOpeningAccount & {
  baseCurrencyCode: string;
  cutoverDate: string;
  openingStatementDate: string;
  openingStatementBalance: number;
  /** Debit-signed GL book balance on `D - 1`. */
  glBookBalance: number;
  unclearedItems: readonly OpeningUnclearedBankItem[];
};

/**
 * The adjusted statement must agree with the ledger to its stored precision.
 * @throws If the statement or any staged item is invalid for this bank opening.
 */
export function validateBankOpeningTieOut(
  args: BankOpening
): BankOpeningTieOutResult {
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
  let total = 0;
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
    total += item.amount;
  }
  const openingStatementBalance = round(args.openingStatementBalance);
  const unclearedTotal = round(total);
  const impliedBookBalance = round(openingStatementBalance + unclearedTotal);
  const glBookBalance = round(args.glBookBalance);
  const varianceRaw = round(impliedBookBalance - glBookBalance);
  const variance = Math.abs(varianceRaw) <= EPSILON ? 0 : varianceRaw;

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
 * Converts a bank account's opening statement balance and staged uncleared
 * items into `OpenItem` rows for the `D - 1` `Opening Balance` journal:
 * - One `"Opening Statement Balance"` line (marked `PreCleared` during enable),
 * - One individual uncleared line per staged check or deposit in transit so
 *   post-cutover bank statements match them directly via `bankReconciliationMatchJournalLine`.
 * @throws If the bank opening does not reconcile to its GL account.
 */
export function buildBankOpeningOpenItems(args: BankOpening): OpenItem[] {
  const tieOut = validateBankOpeningTieOut(args);
  if (!tieOut.balanced) {
    throw new Error(
      `Bank opening for ${args.bankAccountId} differs from the ledger by ${tieOut.variance}`
    );
  }
  const items: OpenItem[] = [];
  const statementNatural = round(
    debitSigned(args.glAccountClass, args.openingStatementBalance)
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
    const natural = round(debitSigned(args.glAccountClass, item.amount));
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
    const trialBalanceAmount = round(asserted.get(accountId) ?? 0);
    const carbonAmount = round(carbon.get(accountId) ?? 0);
    return {
      accountId,
      trialBalance: trialBalanceAmount,
      carbon: carbonAmount,
      difference: round(trialBalanceAmount - carbonAmount)
    };
  });

  const itemsDebit = [...carbon.values()].reduce((sum, v) => sum + v, 0);
  // The clearing lines offset every item and every non-control trial balance
  // row, so the clearing account ends at minus their debit total.
  const total = round(-(itemsDebit + nonControlDebit));
  return { rows, total: total === 0 ? 0 : total };
}

/** Required control balances reconcile independently of offsetting differences. */
export function migrationReconciliationBlockers(
  rows: MigrationClearingRow[],
  requiredAccountIds: ReadonlySet<string>
): MigrationClearingRow[] {
  return rows.filter(
    (row) =>
      requiredAccountIds.has(row.accountId) &&
      !isMigrationClearingZero(row.difference)
  );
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

/** An existing open `< D` cost layer preserved intact across cutover. */
export type PreservedCostLayer = {
  id: string;
  itemId: string;
  projectId: string | null;
  trackedEntityId: string | null;
  postingDate: string;
  quantity: number;
  cost: number;
};

export type PreservedInventoryMismatch = {
  itemId: string;
  preservedQuantity: number;
  onHandQuantity: number;
  quantityDifference: number;
};

export type PreservedInventoryCutoverPlan = {
  /** Historical `< D` layers kept intact (FIFO/LIFO dates, project stripes, and serials). */
  preservedLayers: PreservedCostLayer[];
  /** Items with an explicit override (or no pre-cutover layers) that collapse via `planInventoryReset`. */
  resetLayers: OpeningLayer[];
  /** Exact opening inventory valuation per item. */
  valuationByItem: Map<string, number>;
  /** Items where preserved layer quantities disagree with on-hand stock at cutover. */
  mismatches: PreservedInventoryMismatch[];
};

/**
 * Plans an inventory cutover with `preservePreCutoverLayers = true`:
 * - Items with an explicit `accountingCutoverItemCost` override collapse into a
 *   single reset layer at the override unit cost (standard `planInventoryReset`).
 * - Items without an override that carry open `< D` layers keep every FIFO/LIFO,
 *   project-striped, and serialized layer intact so post-cutover `recostOutbound`
 *   relieves exact historical cost tiers.
 * - Any item whose preserved layer quantities do not tie to `onHandAtCutover`
 *   is surfaced in `mismatches` so activation refuses instead of silently drifting.
 */
export function planPreservedInventoryCutover(args: {
  onHandAtCutover: readonly { itemId: string; quantity: number }[];
  /** Supply same-day layers in ledger order (createdAt, then entryNumber). */
  existingLayersBeforeCutover: readonly PreservedCostLayer[];
  overrideUnitCostByItem: ReadonlyMap<string, number>;
  fallbackUnitCostByItem: ReadonlyMap<string, number>;
}): PreservedInventoryCutoverPlan {
  const layersByItem = new Map<string, PreservedCostLayer[]>();
  for (const layer of args.existingLayersBeforeCutover) {
    if (layer.quantity <= EPSILON) continue;
    const list = layersByItem.get(layer.itemId) ?? [];
    list.push(layer);
    layersByItem.set(layer.itemId, list);
  }

  const preservedLayers: PreservedCostLayer[] = [];
  const toReset: { itemId: string; quantity: number }[] = [];
  const resetCosts = new Map<string, number>();
  const valuationByItem = new Map<string, number>();
  const mismatches: PreservedInventoryMismatch[] = [];

  const onHand = new Map<string, number>();
  for (const { itemId, quantity } of args.onHandAtCutover) {
    onHand.set(itemId, (onHand.get(itemId) ?? 0) + quantity);
  }
  // A missing stock row is zero stock, even if cost layers remain open.
  for (const itemId of new Set([...onHand.keys(), ...layersByItem.keys()])) {
    const quantity = onHand.get(itemId) ?? 0;
    const overrideCost = args.overrideUnitCostByItem.get(itemId);
    const existing = layersByItem.get(itemId);

    if (!existing || (overrideCost !== undefined && quantity > EPSILON)) {
      if (quantity <= EPSILON) continue;
      toReset.push({ itemId, quantity });
      const unitCost = overrideCost ?? args.fallbackUnitCostByItem.get(itemId);
      if (unitCost !== undefined) {
        resetCosts.set(itemId, unitCost);
      }
      continue;
    }

    // The stable sort preserves ledger order for ties. IDs do not encode it.
    const ordered = existing.sort((a, b) =>
      a.postingDate.localeCompare(b.postingDate)
    );
    let preservedQuantity = 0;
    let preservedCost = 0;
    for (const layer of ordered) {
      preservedQuantity += layer.quantity;
      preservedCost += layer.cost;
      preservedLayers.push(layer);
    }
    const roundedQty = round(preservedQuantity);
    const roundedOnHand = round(quantity);
    const roundedCost = round(preservedCost);
    valuationByItem.set(itemId, roundedCost);

    if (!equals(roundedQty, roundedOnHand)) {
      mismatches.push({
        itemId,
        preservedQuantity: roundedQty,
        onHandQuantity: roundedOnHand,
        quantityDifference: round(roundedQty - roundedOnHand)
      });
    }
  }

  const resetLayers = planInventoryReset(toReset, resetCosts);
  for (const layer of resetLayers) {
    valuationByItem.set(layer.itemId, layer.cost);
  }

  return {
    preservedLayers,
    resetLayers,
    valuationByItem,
    mismatches
  };
}

/** A cost layer dated before the cutover, with its cost adjustments included. */
export type LayerBeforeCutover = { quantity: number; cost: number };

/**
 * The value of an item's stock at the cutover, replayed from its layers
 * dated before the cutover (oldest first). Relief before the cutover took
 * the oldest layers for FIFO and the newest for LIFO, so the stock left sits
 * in the newest layers for FIFO and the oldest for LIFO. Today's remaining
 * quantity cannot answer this: relief after the cutover has changed it.
 * A quantity no layer covers is valued at `fallbackUnitCost`.
 */
export function unitCostAtCutover(
  layers: LayerBeforeCutover[],
  onHandAtCutover: number,
  costingMethod: "FIFO" | "LIFO",
  fallbackUnitCost: number
): number {
  if (onHandAtCutover <= EPSILON) return fallbackUnitCost;
  const ordered = costingMethod === "FIFO" ? [...layers].reverse() : layers;
  let toCover = onHandAtCutover;
  let value = 0;
  for (const layer of ordered) {
    if (toCover <= EPSILON) break;
    if (layer.quantity <= EPSILON) continue;
    const take = Math.min(toCover, layer.quantity);
    value += (take * layer.cost) / layer.quantity;
    toCover -= take;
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

/** The re-cost's ledger, in order: the opening layers first, then every
 *  inbound layer and outbound movement after the cutover as it was posted.
 *  A layer with `costOf` takes its cost from that outbound movement (stock
 *  moved at cost between pools, see `ReliefEvent`). */
export type RecostEvent =
  | { layer: RecostLayer; costOf?: string }
  | { outbound: RecostOutbound };

/**
 * Re-costs the outbound movements dated on or after the cutover against the
 * reset layers: the events run in order, each outbound movement relieving the
 * layers open at that point as `calculateCOGS` relieves them
 * (`replayReliefs`). Only FIFO and LIFO items relieve layers; the caller
 * passes those only, as Standard and Average cost from `itemCost`. Returns
 * each movement's new cost and its difference from the stored one, and the
 * remaining quantity of every layer and child.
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
  const { costByKey, remainingById, layerCostById } = replayReliefs({
    events: events.map((event): ReliefEvent =>
      "layer" in event
        ? {
            kind: "layer",
            itemId: event.layer.itemId,
            layer: event.layer,
            costOf: event.costOf
          }
        : {
            kind: "relief",
            key: event.outbound.costLedgerId,
            itemId: event.outbound.itemId,
            quantity: event.outbound.quantity,
            trackedEntityIds: event.outbound.trackedEntityIds
          }
    ),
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
