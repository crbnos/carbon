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
import { type AccountClass, debitSigned } from "../ledger";
import { EPSILON, equals, round } from "../precision";

export type BankMatchSource = "Manual" | "Exact" | "Rule" | "PreCleared";
export type BankStatementLineStatus = "Unmatched" | "Matched" | "Excluded";
export type BankRuleDirection = "Inflow" | "Outflow" | "Both";
export type BankRuleActionType = "SuggestJournal" | "AutoMatch" | "Exclude";

export type StatementLineCandidate = {
  id: string;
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

function formatAmount(value: number): string {
  const minorUnits = round(value * 100, 0);
  const normalized = Object.is(minorUnits, -0) ? 0 : minorUnits;
  const sign = normalized < 0 ? "-" : "";
  const abs = Math.abs(normalized);
  const frac = abs % 100;
  const whole = (abs - frac) / 100;
  return `${sign}${whole}.${String(frac).padStart(2, "0")}`;
}

function normalizeZero(value: number): number {
  const rounded = round(value, 2);
  return Math.abs(rounded) <= EPSILON ? 0 : rounded;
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
  return normalizeZero(debitSigned(accountClass, naturalAmount));
}

function normalizeCheckNumber(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().replace(/^#+/, "");
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^0+(?=\d)/, "");
  return stripped.toLowerCase();
}

function normalizeReference(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim().replace(/\s+/g, " ");
  return trimmed.length > 0 ? trimmed.toLowerCase() : null;
}

/**
 * Whole weekday (Monday–Friday) count between two YYYY-MM-DD calendar dates
 * using `@internationalized/date` (zero JS Date). Symmetric and non-negative.
 */
export function businessDaysBetween(dateA: string, dateB: string): number {
  const a = parseDate(dateA);
  const b = parseDate(dateB);
  const cmp = a.compare(b);
  if (cmp === 0) return 0;
  const start = cmp < 0 ? a : b;
  const end = cmp < 0 ? b : a;
  let cursor = start;
  let businessDays = 0;
  while (cursor.compare(end) < 0) {
    cursor = cursor.add({ days: 1 });
    // en-GB: Mon=0..Fri=4, Sat=5, Sun=6
    const dow = getDayOfWeek(cursor, "en-GB");
    if (dow < 5) businessDays += 1;
  }
  return businessDays;
}

/**
 * Validates a 1:1, 1:N, N:1, M:N, or PreCleared match group before persisting
 * rows in `bankReconciliationMatch`, `bankReconciliationMatchStatementLine`,
 * and `bankReconciliationMatchJournalLine`.
 */
export function validateMatchGroup(args: {
  statementLines: readonly Pick<
    StatementLineCandidate,
    "id" | "amount" | "status"
  >[];
  journalLines: readonly Pick<
    JournalLineCandidate,
    "id" | "accountClass" | "amount"
  >[];
  matchSource: BankMatchSource;
  tolerance?: number;
}): MatchGroupValidationResult {
  const tolerance = args.tolerance ?? EPSILON;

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
    args.statementLines.reduce((sum, line) => sum + line.amount, 0)
  );
  const journalTotal = normalizeZero(
    args.journalLines.reduce(
      (sum, line) =>
        sum + journalLineBankAmount(line.accountClass, line.amount),
      0
    )
  );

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
      reason: `Selected statement lines (${formatAmount(statementTotal)}) do not equal selected GL lines (${formatAmount(journalTotal)}); variance is ${formatAmount(variance)}`,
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

/**
 * Deterministic 1:1 exact matcher prioritizing:
 * 1. Exact check number (leading zeros normalized) + exact signed amount
 * 2. Exact non-empty reference + exact signed amount
 * 3. Exact signed amount within `maxBusinessDays` (default 5), only when
 *    strictly unambiguous (one unique closest candidate).
 */
export function suggestExactMatches(
  statementLines: readonly StatementLineCandidate[],
  journalLines: readonly JournalLineCandidate[],
  options?: { maxBusinessDays?: number }
): ExactMatchSuggestion[] {
  const maxBusinessDays = options?.maxBusinessDays ?? 5;
  const unmatched = statementLines
    .filter((line) => line.status === "Unmatched")
    .sort(
      (a, b) =>
        a.transactionDate.localeCompare(b.transactionDate) ||
        a.id.localeCompare(b.id)
    );

  const normalizedJournals = journalLines
    .map((line) => ({
      line,
      bankAmount: journalLineBankAmount(line.accountClass, line.amount),
      checkNumber: normalizeCheckNumber(line.checkNumber),
      reference: normalizeReference(line.reference)
    }))
    .sort(
      (a, b) =>
        a.line.postingDate.localeCompare(b.line.postingDate) ||
        a.line.id.localeCompare(b.line.id)
    );

  const usedStatementIds = new Set<string>();
  const usedJournalIds = new Set<string>();
  const suggestions: ExactMatchSuggestion[] = [];

  const claim = (
    stmt: StatementLineCandidate,
    gl: (typeof normalizedJournals)[number],
    matchReason: ExactMatchSuggestion["matchReason"]
  ) => {
    usedStatementIds.add(stmt.id);
    usedJournalIds.add(gl.line.id);
    suggestions.push({
      statementLineId: stmt.id,
      journalLineId: gl.line.id,
      matchReason,
      dateGapBusinessDays: businessDaysBetween(
        gl.line.postingDate,
        stmt.transactionDate
      ),
      amount: normalizeZero(stmt.amount)
    });
  };

  // Pass 1: Check number + exact signed amount
  for (const stmt of unmatched) {
    if (usedStatementIds.has(stmt.id)) continue;
    const stmtCheck = normalizeCheckNumber(stmt.checkNumber);
    if (!stmtCheck) continue;
    const candidates = normalizedJournals.filter(
      (gl) =>
        !usedJournalIds.has(gl.line.id) &&
        gl.checkNumber === stmtCheck &&
        equals(gl.bankAmount, stmt.amount)
    );
    if (candidates.length === 1) {
      claim(stmt, candidates[0]!, "check_number");
    }
  }

  // Pass 2: Reference + exact signed amount
  for (const stmt of unmatched) {
    if (usedStatementIds.has(stmt.id)) continue;
    const stmtRef = normalizeReference(stmt.reference);
    if (!stmtRef) continue;
    const candidates = normalizedJournals
      .filter(
        (gl) =>
          !usedJournalIds.has(gl.line.id) &&
          gl.reference === stmtRef &&
          equals(gl.bankAmount, stmt.amount)
      )
      .map((gl) => ({
        gl,
        gap: businessDaysBetween(gl.line.postingDate, stmt.transactionDate)
      }))
      .sort((a, b) => a.gap - b.gap);
    if (
      candidates.length === 1 ||
      (candidates.length > 1 && candidates[0]!.gap < candidates[1]!.gap)
    ) {
      claim(stmt, candidates[0]!.gl, "reference");
    }
  }

  // Pass 3: Exact signed amount within maxBusinessDays (unambiguous closest match)
  for (const stmt of unmatched) {
    if (usedStatementIds.has(stmt.id)) continue;
    const candidates = normalizedJournals
      .filter(
        (gl) =>
          !usedJournalIds.has(gl.line.id) && equals(gl.bankAmount, stmt.amount)
      )
      .map((gl) => ({
        gl,
        gap: businessDaysBetween(gl.line.postingDate, stmt.transactionDate)
      }))
      .filter((entry) => entry.gap <= maxBusinessDays)
      .sort((a, b) => a.gap - b.gap);

    if (candidates.length === 0) continue;
    if (candidates.length > 1 && candidates[0]!.gap === candidates[1]!.gap) {
      continue;
    }

    // Also guard against a second unmatched statement line competing with the
    // exact same amount and gap for the same GL candidate.
    const chosen = candidates[0]!;
    const competingStatement = unmatched.some(
      (other) =>
        other.id !== stmt.id &&
        !usedStatementIds.has(other.id) &&
        equals(other.amount, stmt.amount) &&
        businessDaysBetween(
          chosen.gl.line.postingDate,
          other.transactionDate
        ) <= chosen.gap
    );
    if (competingStatement) continue;

    claim(stmt, chosen.gl, "amount_date");
  }

  return suggestions;
}

function matchesRule(
  line: StatementLineCandidate,
  rule: BankMatchingRuleInput
): boolean {
  if (!rule.active) return false;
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
  const orderedRules = [...rules]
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
  let clearedDeposits = 0;
  let clearedWithdrawals = 0;
  for (const line of args.clearedStatementLines) {
    if (line.amount > 0) clearedDeposits += line.amount;
    else if (line.amount < 0) clearedWithdrawals += Math.abs(line.amount);
  }
  clearedDeposits = normalizeZero(clearedDeposits);
  clearedWithdrawals = normalizeZero(clearedWithdrawals);
  const clearedNet = normalizeZero(clearedDeposits - clearedWithdrawals);
  const clearedBalance = normalizeZero(args.beginningBalance + clearedNet);
  const difference = normalizeZero(
    args.endingStatementBalance - clearedBalance
  );

  let depositsInTransit = 0;
  let outstandingChecks = 0;
  for (const line of args.unreconciledJournalLinesAtOrBeforeStatementDate) {
    const bankAmt = journalLineBankAmount(line.accountClass, line.amount);
    if (bankAmt > 0) depositsInTransit += bankAmt;
    else if (bankAmt < 0) outstandingChecks += Math.abs(bankAmt);
  }
  depositsInTransit = normalizeZero(depositsInTransit);
  outstandingChecks = normalizeZero(outstandingChecks);

  const adjustedStatementBalance = normalizeZero(
    args.endingStatementBalance + depositsInTransit - outstandingChecks
  );
  const glBookBalanceAtStatementDate = normalizeZero(
    args.glBookBalanceAtStatementDate
  );
  const bookVariance = normalizeZero(
    adjustedStatementBalance - glBookBalanceAtStatementDate
  );

  return {
    beginningBalance: normalizeZero(args.beginningBalance),
    endingStatementBalance: normalizeZero(args.endingStatementBalance),
    clearedDeposits,
    clearedWithdrawals,
    clearedNet,
    clearedBalance,
    difference,
    isBalanced: Math.abs(difference) <= EPSILON,
    depositsInTransit,
    outstandingChecks,
    adjustedStatementBalance,
    glBookBalanceAtStatementDate,
    bookVariance
  };
}
