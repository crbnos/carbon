// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure bank reconciliation engine:
// - Normalizes GL journalLine amounts to bank-statement sign convention
// - Validates 1:1, 1:N, N:1, M:N, and PreCleared match groups
// - Suggests deterministic exact matches (check number, reference, 5-business-day window)
// - Evaluates deterministic bank matching rules
// - Computes reconciliation summary and Statement-to-GL tie-out math

import { getDayOfWeek, parseDate } from "@internationalized/date";
import { assertCurrencyDecimals } from "../accounting-currency";
import { type AccountClass, debitSigned } from "../ledger";
import { EPSILON, equals, round, SCALE } from "../precision";
import type { Enums } from "../types";

export type BankMatchSource = Enums<"bankMatchSource">;
export type BankStatementLineStatus = Enums<"bankStatementLineStatus">;
export type BankRuleDirection = Enums<"bankRuleDirection">;
export type BankRuleActionType = Enums<"bankRuleActionType">;

export type StatementLineCandidate = {
  id: string;
  currencyCode?: string;
  transactionDate: string;
  amount: number;
  status: BankStatementLineStatus;
  counterpartyName?: string | null;
  memo?: string | null;
  reference?: string | null;
  checkNumber?: string | null;
};

export type JournalLineCandidate = {
  id: string;
  currencyCode?: string;
  journalId: string;
  postingDate: string;
  accountClass: AccountClass;
  /** Natural-balance-signed amount stored on `journalLine.amount`. */
  amount: number;
  description?: string | null;
  reference?: string | null;
  checkNumber?: string | null;
  counterpartyName?: string | null;
};

export type BankRuleConditions = {
  counterpartyContains?: string | null;
  memoContains?: string | null;
  referenceContains?: string | null;
  amountMin?: number | null;
  amountMax?: number | null;
  exactAmount?: number | null;
};

export type BankMatchingRuleInput = {
  id: string;
  name: string;
  priority: number;
  direction: BankRuleDirection;
  conditions: BankRuleConditions;
  actionType: BankRuleActionType;
  targetAccountId?: string | null;
  descriptionTemplate?: string | null;
  dimensionValues?: Record<string, string> | null;
  active: boolean;
};

export type MatchGroupValidationResult =
  | {
      valid: true;
      statementTotal: number;
      journalTotal: number;
      variance: 0;
    }
  | {
      valid: false;
      code:
        | "CurrencyMismatch"
        | "InvalidAmount"
        | "EmptyMatchGroup"
        | "DuplicateLine"
        | "StatementLineNotUnmatched"
        | "MatchAmountMismatch";
      reason: string;
      statementTotal: number;
      journalTotal: number;
      variance: number;
    };

export type ExactMatchSuggestion = {
  statementLineId: string;
  journalLineId: string;
  matchReason: "check_number" | "reference" | "amount_date";
  dateGapBusinessDays: number;
  amount: number;
};

export type RuleEvaluationResult = {
  statementLineId: string;
  ruleId: string;
  ruleName: string;
  actionType: BankRuleActionType;
  targetAccountId: string | null;
  description: string;
  dimensionValues: Record<string, string> | null;
};

export type ReconciliationSummary = {
  beginningBalance: number;
  endingStatementBalance: number;
  clearedDeposits: number;
  clearedWithdrawals: number;
  clearedNet: number;
  clearedBalance: number;
  difference: number;
  isBalanced: boolean;
  depositsInTransit: number;
  outstandingChecks: number;
  adjustedStatementBalance: number;
  glBookBalanceAtStatementDate: number;
  bookVariance: number;
};

function normalizeZero(value: number, decimals = SCALE): number {
  // Restore the ledger sum before currency rounding so float noise cannot move a half-cent tie.
  const rounded = round(decimals < SCALE ? round(value) : value, decimals);
  return rounded === 0 ? 0 : rounded;
}

/**
 * Converts a natural-signed `journalLine.amount` into the bank statement's
 * signed convention:
 * - Bank/Cash (`Asset`): debit (+) = inflow (+), credit (-) = outflow (-).
 * - Credit Card (`Liability`): debit (-) natural -> payment (+), credit (+) natural -> charge (-).
 */
export function journalLineBankAmount(
  accountClass: AccountClass,
  naturalAmount: number
): number {
  return naturalAmount === 0 ? 0 : debitSigned(accountClass, naturalAmount);
}

function normalizeCheckNumber(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().replace(/^#+/, "");
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^0+(?=\d)/, "");
  return stripped.toLowerCase();
}

function normalizeReference(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().replace(/\s+/g, " ");
  if (/^(nonref|notprovided|n\/a)$/i.test(trimmed)) return null;
  return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

const monday = parseDate("1970-01-05");

function businessDay(date: string): number {
  const day = parseDate(date);
  const weekday = getDayOfWeek(day, "en-GB");
  // Saturday and Sunday share Friday's index. Complete weeks contribute five days.
  return ((day.compare(monday) - weekday) / 7) * 5 + Math.min(weekday, 4);
}

/** Number of weekdays between two dates, excluding the earlier date. */
export function businessDaysBetween(dateA: string, dateB: string): number {
  return Math.abs(businessDay(dateA) - businessDay(dateB));
}

/**
 * Validates a 1:1, 1:N, N:1, M:N, or PreCleared match group before persisting
 * rows in `bankReconciliationMatch`, `bankReconciliationMatchStatementLine`,
 * and `bankReconciliationMatchJournalLine`.
 */
export function validateMatchGroup(args: {
  /** Use the configured bank currency's decimalPlaces when comparing totals. */
  currencyDecimals?: number;
  statementLines: readonly Pick<
    StatementLineCandidate,
    "id" | "amount" | "status" | "currencyCode"
  >[];
  journalLines: readonly Pick<
    JournalLineCandidate,
    "id" | "accountClass" | "amount" | "currencyCode"
  >[];
  matchSource: BankMatchSource;
  tolerance?: number;
}): MatchGroupValidationResult {
  const tolerance = args.tolerance ?? EPSILON;
  const decimals = args.currencyDecimals ?? SCALE;
  assertCurrencyDecimals(decimals);
  const currencies = new Set(
    [...args.statementLines, ...args.journalLines].map((line) =>
      line.currencyCode?.trim().toUpperCase()
    )
  );
  if (currencies.size > 1) {
    return {
      valid: false,
      code: "CurrencyMismatch",
      reason: "All lines must use the same bank currency",
      statementTotal: 0,
      journalTotal: 0,
      variance: 0
    };
  }

  const statementIds = new Set<string>();
  for (const line of args.statementLines) {
    if (statementIds.has(line.id)) {
      return {
        valid: false,
        code: "DuplicateLine",
        reason: `Statement line ${line.id} appears more than once in the match group`,
        statementTotal: 0,
        journalTotal: 0,
        variance: 0
      };
    }
    statementIds.add(line.id);
    if (line.status !== "Unmatched") {
      return {
        valid: false,
        code: "StatementLineNotUnmatched",
        reason: `Statement line ${line.id} has status "${line.status}" and cannot be matched`,
        statementTotal: 0,
        journalTotal: 0,
        variance: 0
      };
    }
  }

  const journalIds = new Set<string>();
  for (const line of args.journalLines) {
    if (journalIds.has(line.id)) {
      return {
        valid: false,
        code: "DuplicateLine",
        reason: `Journal line ${line.id} appears more than once in the match group`,
        statementTotal: 0,
        journalTotal: 0,
        variance: 0
      };
    }
    journalIds.add(line.id);
  }

  const statementTotal = normalizeZero(
    args.statementLines.reduce((sum, line) => sum + line.amount, 0),
    decimals
  );
  const journalTotal = normalizeZero(
    args.journalLines.reduce(
      (sum, line) =>
        sum + journalLineBankAmount(line.accountClass, line.amount),
      0
    ),
    decimals
  );

  if (!Number.isFinite(statementTotal) || !Number.isFinite(journalTotal)) {
    return {
      valid: false,
      code: "InvalidAmount",
      reason: "Match amounts must be finite",
      statementTotal: 0,
      journalTotal: 0,
      variance: 0
    };
  }
  if (args.matchSource === "PreCleared") {
    if (args.journalLines.length === 0) {
      return {
        valid: false,
        code: "EmptyMatchGroup",
        reason:
          "A PreCleared match group must include at least one journal line",
        statementTotal,
        journalTotal,
        variance: normalizeZero(statementTotal - journalTotal)
      };
    }
    if (args.statementLines.length === 0) {
      return {
        valid: true,
        statementTotal: 0,
        journalTotal,
        variance: 0
      };
    }
  } else if (
    args.statementLines.length === 0 ||
    args.journalLines.length === 0
  ) {
    return {
      valid: false,
      code: "EmptyMatchGroup",
      reason:
        "Match group requires at least one bank statement line and one GL journal line",
      statementTotal,
      journalTotal,
      variance: normalizeZero(statementTotal - journalTotal)
    };
  }

  const variance = normalizeZero(statementTotal - journalTotal);
  if (!equals(statementTotal, journalTotal, tolerance)) {
    return {
      valid: false,
      code: "MatchAmountMismatch",
      reason: `Selected statement lines (${statementTotal}) do not equal selected GL lines (${journalTotal}). The variance is ${variance}`,
      statementTotal,
      journalTotal,
      variance
    };
  }

  return {
    valid: true,
    statementTotal,
    journalTotal,
    variance: 0
  };
}

type Candidate = {
  id: string;
  day: number;
  amount: number;
  currency: string | undefined;
  check: string | null;
  reference: string | null;
};

function compatible(a: Candidate, b: Candidate) {
  return (
    !(a.check && b.check && a.check !== b.check) &&
    !(a.reference && b.reference && a.reference !== b.reference)
  );
}

// Candidates stay in date order. Only the two dates around the insertion
// point and any ties on those dates can be closest.
function closest(group: Candidate[], day: number, maxDays: number) {
  let low = 0;
  let high = group.length;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    if (group[mid]!.day < day) low = mid + 1;
    else high = mid;
  }
  let best: Candidate | undefined;
  let gap = Infinity;
  for (let i = Math.max(low - 2, 0); i < Math.min(group.length, low + 2); i++) {
    const candidate = group[i]!;
    const distance = Math.abs(day - candidate.day);
    if (distance > maxDays) continue;
    if (distance === gap) {
      best = undefined;
    } else if (distance < gap) {
      best = candidate;
      gap = distance;
    }
  }
  return best;
}

/**
 * Suggest only mutually unique pairs. A conflicting or ambiguous check or
 * reference must stay unresolved even when dates and amounts happen to agree.
 */
export function suggestExactMatches(
  statementLines: readonly StatementLineCandidate[],
  journalLines: readonly JournalLineCandidate[],
  options?: { maxBusinessDays?: number; currencyDecimals?: number }
): ExactMatchSuggestion[] {
  const maxDays = options?.maxBusinessDays ?? 5;
  const decimals = options?.currencyDecimals ?? SCALE;
  assertCurrencyDecimals(decimals);
  const prepare = (
    line: StatementLineCandidate | JournalLineCandidate
  ): Candidate => ({
    id: line.id,
    day: businessDay(
      "postingDate" in line ? line.postingDate : line.transactionDate
    ),
    amount: normalizeZero(
      "accountClass" in line
        ? journalLineBankAmount(line.accountClass, line.amount)
        : line.amount,
      decimals
    ),
    currency: line.currencyCode?.trim().toUpperCase(),
    check: normalizeCheckNumber(line.checkNumber),
    reference: normalizeReference(line.reference)
  });
  const byDate = (a: Candidate, b: Candidate) =>
    a.day - b.day || a.id.localeCompare(b.id);
  const statements = statementLines
    .filter((line) => line.status === "Unmatched")
    .map(prepare)
    .sort(byDate);
  const journals = journalLines.map(prepare).sort(byDate);
  const suggestions: ExactMatchSuggestion[] = [];
  const reserved = new Set<Candidate>();

  for (const reason of ["check_number", "reference", "amount_date"] as const) {
    const key = (line: Candidate) => {
      const identifier =
        reason === "check_number"
          ? line.check
          : reason === "reference"
            ? line.reference
            : "";
      if (identifier === null || !Number.isFinite(line.amount)) return null;
      return JSON.stringify([line.currency, line.amount, identifier]);
    };
    const available = (line: Candidate) => !reserved.has(line);
    const bankGroups = Map.groupBy(statements.filter(available), key);
    const bookGroups = Map.groupBy(journals.filter(available), key);

    for (const [groupKey, bank] of bankGroups) {
      if (groupKey === null) continue;
      const book = bookGroups.get(groupKey);
      if (!book) continue;
      if (reason !== "amount_date") {
        for (const line of bank) reserved.add(line);
        for (const line of book) reserved.add(line);
        if (bank.length !== 1 || book.length !== 1) continue;
      }
      for (const statement of bank) {
        const journal =
          reason === "amount_date"
            ? closest(book, statement.day, maxDays)
            : book[0];
        if (!journal || !compatible(statement, journal)) continue;
        if (
          reason === "amount_date" &&
          closest(bank, journal.day, maxDays) !== statement
        )
          continue;
        suggestions.push({
          statementLineId: statement.id,
          journalLineId: journal.id,
          matchReason: reason,
          dateGapBusinessDays: Math.abs(statement.day - journal.day),
          amount: statement.amount
        });
      }
    }
  }
  return suggestions;
}

function matchesRule(
  line: StatementLineCandidate,
  rule: BankMatchingRuleInput
): boolean {
  if (rule.direction === "Inflow" && line.amount <= 0) return false;
  if (rule.direction === "Outflow" && line.amount >= 0) return false;

  const cond = rule.conditions;
  const hasAnyCondition =
    Boolean(cond.counterpartyContains?.trim()) ||
    Boolean(cond.memoContains?.trim()) ||
    Boolean(cond.referenceContains?.trim()) ||
    cond.amountMin != null ||
    cond.amountMax != null ||
    cond.exactAmount != null;
  if (!hasAnyCondition) return false;

  if (cond.counterpartyContains?.trim()) {
    const needle = cond.counterpartyContains.trim().toLowerCase();
    const haystack = (line.counterpartyName ?? "").toLowerCase();
    if (!haystack.includes(needle)) return false;
  }

  if (cond.memoContains?.trim()) {
    const needle = cond.memoContains.trim().toLowerCase();
    const haystack = (line.memo ?? "").toLowerCase();
    if (!haystack.includes(needle)) return false;
  }

  if (cond.referenceContains?.trim()) {
    const needle = cond.referenceContains.trim().toLowerCase();
    const haystack = (line.reference ?? "").toLowerCase();
    if (!haystack.includes(needle)) return false;
  }

  const magnitude = Math.abs(line.amount);
  if (
    cond.exactAmount != null &&
    !equals(magnitude, Math.abs(cond.exactAmount))
  ) {
    return false;
  }
  if (cond.amountMin != null && magnitude < cond.amountMin - EPSILON) {
    return false;
  }
  if (cond.amountMax != null && magnitude > cond.amountMax + EPSILON) {
    return false;
  }

  return true;
}

function renderDescriptionTemplate(
  template: string | null | undefined,
  line: StatementLineCandidate,
  fallbackName: string
): string {
  const base = template?.trim();
  if (!base) {
    return line.memo?.trim() || line.counterpartyName?.trim() || fallbackName;
  }
  return base
    .replace(/\{counterparty\}/g, line.counterpartyName ?? "")
    .replace(/\{memo\}/g, line.memo ?? "")
    .replace(/\{reference\}/g, line.reference ?? "")
    .replace(/\{checkNumber\}/g, line.checkNumber ?? "")
    .replace(/\{date\}/g, line.transactionDate)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Evaluates active bank matching rules in ascending `priority` order (tie-broken
 * by `id`), returning the first matching rule action for each unmatched line.
 */
export function evaluateMatchingRules(
  statementLines: readonly StatementLineCandidate[],
  rules: readonly BankMatchingRuleInput[]
): RuleEvaluationResult[] {
  const orderedRules = rules
    .filter((rule) => rule.active)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const results: RuleEvaluationResult[] = [];
  for (const line of statementLines) {
    if (line.status !== "Unmatched") continue;
    const matched = orderedRules.find((rule) => matchesRule(line, rule));
    if (!matched) continue;
    results.push({
      statementLineId: line.id,
      ruleId: matched.id,
      ruleName: matched.name,
      actionType: matched.actionType,
      targetAccountId: matched.targetAccountId ?? null,
      description: renderDescriptionTemplate(
        matched.descriptionTemplate,
        line,
        matched.name
      ),
      dimensionValues: matched.dimensionValues ?? null
    });
  }
  return results;
}

/**
 * Computes the Bank Reconciliation Summary tie-out:
 * 1. Statement proof: `beginningBalance + clearedDeposits - clearedWithdrawals === endingStatementBalance`
 * 2. Book proof: `endingStatementBalance + depositsInTransit - outstandingChecks === glBookBalanceAtStatementDate`
 */
export function computeReconciliationSummary(args: {
  /** Bank currency's decimalPlaces. Without it retain full ledger precision. */
  currencyDecimals?: number;
  /** Unresolved lines block completion even when the amounts cancel. */
  unmatchedStatementLineCount?: number;
  beginningBalance: number;
  endingStatementBalance: number;
  clearedStatementLines: readonly { amount: number }[];
  unreconciledJournalLinesAtOrBeforeStatementDate: readonly {
    accountClass: AccountClass;
    amount: number;
  }[];
  /** Debit-signed GL book balance on `bankAccount.glAccountId` as of `statementDate`. */
  glBookBalanceAtStatementDate: number;
}): ReconciliationSummary {
  const decimals = args.currencyDecimals ?? SCALE;
  assertCurrencyDecimals(decimals);
  const settle = (value: number) => normalizeZero(value, decimals);
  let clearedDeposits = 0;
  let clearedWithdrawals = 0;
  for (const line of args.clearedStatementLines) {
    if (!Number.isFinite(line.amount))
      throw new Error("Invalid statement amount");
    if (line.amount > 0) clearedDeposits += line.amount;
    else if (line.amount < 0) clearedWithdrawals += Math.abs(line.amount);
  }
  const clearedNet = settle(clearedDeposits - clearedWithdrawals);
  const clearedBalance = settle(args.beginningBalance + clearedNet);
  const difference = settle(args.endingStatementBalance - clearedBalance);

  let depositsInTransit = 0;
  let outstandingChecks = 0;
  for (const line of args.unreconciledJournalLinesAtOrBeforeStatementDate) {
    const bankAmt = journalLineBankAmount(line.accountClass, line.amount);
    if (!Number.isFinite(bankAmt)) throw new Error("Invalid journal amount");
    if (bankAmt > 0) depositsInTransit += bankAmt;
    else if (bankAmt < 0) outstandingChecks += Math.abs(bankAmt);
  }
  const adjustedStatementBalance = settle(
    args.endingStatementBalance + depositsInTransit - outstandingChecks
  );
  const glBookBalanceAtStatementDate = settle(
    args.glBookBalanceAtStatementDate
  );
  const bookVariance = settle(
    adjustedStatementBalance - glBookBalanceAtStatementDate
  );

  return {
    beginningBalance: settle(args.beginningBalance),
    endingStatementBalance: settle(args.endingStatementBalance),
    clearedDeposits: settle(clearedDeposits),
    clearedWithdrawals: settle(clearedWithdrawals),
    clearedNet,
    clearedBalance,
    difference,
    isBalanced:
      equals(difference, 0) &&
      equals(bookVariance, 0) &&
      (args.unmatchedStatementLineCount ?? 0) === 0,
    depositsInTransit: settle(depositsInTransit),
    outstandingChecks: settle(outstandingChecks),
    adjustedStatementBalance,
    glBookBalanceAtStatementDate,
    bookVariance
  };
}
