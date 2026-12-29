// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The pure decisions of the accounting cutover: the opening journal, Migration
// Clearing per control account, the inventory reset and the re-costing of
// outbound movements after the cutover date. No database reads or writes here —
// the enable transaction feeds these and writes what they return.

import { parseDate } from "@internationalized/date";
import { assertCurrencyDecimals } from "./accounting-currency";
import { isBeforeCutover } from "./accounting-cutover-dates";
import {
  type CostingMethod,
  type ReliefEvent,
  type ReliefLayer,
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

  const signedAmounts = lines.map((line) => {
    const accountClass = classByAccount.get(line.accountId);
    if (!accountClass) {
      throw new Error(`Opening journal line on ${line.accountId} has no class`);
    }
    return debitSigned(accountClass, line.amount);
  });
  assertBalanced(
    openingTotal(signedAmounts, SCALE),
    0,
    EPSILON,
    "Opening journal"
  );

  return lines;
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
