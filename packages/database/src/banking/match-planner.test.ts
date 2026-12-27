// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type BankMatchingRuleInput,
  businessDaysBetween,
  computeReconciliationSummary,
  evaluateMatchingRules,
  type JournalLineCandidate,
  journalLineBankAmount,
  type StatementLineCandidate,
  suggestExactMatches,
  validateMatchGroup
} from "./match-planner";

describe("journalLineBankAmount & businessDaysBetween", () => {
  it("normalizes Bank (Asset) and Credit Card (Liability) journal lines to statement sign convention", () => {
    // Asset: positive debit = inflow (+), negative credit = outflow (-)
    expect(journalLineBankAmount("Asset", 500)).toBe(500);
    expect(journalLineBankAmount("Asset", -125)).toBe(-125);
    // Liability (Credit Card): positive credit (charge) = outflow (-), negative debit (payment) = inflow (+)
    expect(journalLineBankAmount("Liability", 85)).toBe(-85);
    expect(journalLineBankAmount("Liability", -200)).toBe(200);
  });

  it("counts Monday-Friday business days across weekends", () => {
    // 2026-10-02 is Friday, 2026-10-05 is Monday -> 1 business day
    expect(businessDaysBetween("2026-10-02", "2026-10-05")).toBe(1);
    expect(businessDaysBetween("2026-10-05", "2026-10-02")).toBe(1);
    expect(businessDaysBetween("2026-10-05", "2026-10-12")).toBe(5);
  });
});

describe("validateMatchGroup", () => {
  it.each(["Asset", "Liability"] as const)(
    "agrees with the ledger at a half-cent boundary on a %s account",
    (accountClass) => {
      // 0.70 + 0.095 is a true tie. 0.794999 only ties after rounding twice.
      for (const [currencyDecimals, amounts, expected] of [
        [0, [4.499999], 4],
        [2, [0.794999], 0.79],
        [2, [0.795], 0.8],
        [2, [0.7, 0.095], 0.8],
        [2, [0.004, 0.004], 0.01],
        [3, [1.234499], 1.234]
      ] as const) {
        const journalLines = amounts.map((amount, i) => ({
          id: String(i),
          accountClass,
          amount
        }));
        const amount = accountClass === "Asset" ? expected : -expected;
        expect(
          validateMatchGroup({
            currencyDecimals,
            matchSource: "Manual",
            statementLines: [{ id: "s", amount, status: "Unmatched" }],
            journalLines
          })
        ).toMatchObject({ valid: true, journalTotal: amount });
        expect(
          computeReconciliationSummary({
            currencyDecimals,
            beginningBalance: 0,
            endingStatementBalance: 0,
            clearedStatementLines: [],
            unreconciledJournalLinesAtOrBeforeStatementDate: journalLines,
            glBookBalanceAtStatementDate: amount
          })
        ).toMatchObject({
          depositsInTransit: accountClass === "Asset" ? expected : 0,
          outstandingChecks: accountClass === "Liability" ? expected : 0,
          adjustedStatementBalance: amount,
          bookVariance: 0,
          isBalanced: true
        });
      }
    }
  );

  it("never pre-clears a non-finite ledger amount", () => {
    expect(
      validateMatchGroup({
        matchSource: "PreCleared",
        statementLines: [],
        journalLines: [{ id: "j", accountClass: "Asset", amount: Number.NaN }]
      })
    ).toMatchObject({ valid: false, code: "InvalidAmount" });
  });

  it("rounds the GL total once at the bank currency's precision", () => {
    // Two allocations at 1.004 produce a single settlement of 2.01.
    const match = (amount: number, currencyDecimals: number) =>
      validateMatchGroup({
        currencyDecimals,
        matchSource: "Manual",
        statementLines: [{ id: "s", amount, status: "Unmatched" }],
        journalLines: [
          { id: "a", accountClass: "Asset", amount: 1.004 },
          { id: "b", accountClass: "Asset", amount: 1.004 }
        ]
      });
    expect(match(2, 2)).toMatchObject({ valid: false, variance: -0.01 });
    expect(match(2.01, 2)).toEqual({
      valid: true,
      statementTotal: 2.01,
      journalTotal: 2.01,
      variance: 0
    });
    expect(match(2.01, 3)).toMatchObject({ valid: false, variance: 0.002 });
  });

  it("refuses to net equal amounts in different currencies", () => {
    expect(
      validateMatchGroup({
        matchSource: "Manual",
        statementLines: [
          { id: "s", amount: 100, currencyCode: "CAD", status: "Unmatched" }
        ],
        journalLines: [
          { id: "j", accountClass: "Asset", currencyCode: "USD", amount: 100 }
        ]
      })
    ).toMatchObject({ valid: false, code: "CurrencyMismatch" });
  });

  it("accepts 1:N batch deposit and M:N credit card match groups when totals balance exactly", () => {
    // 1 deposit ($1,500) matching 2 GL customer receipts ($900 + $600)
    const oneToMany = validateMatchGroup({
      matchSource: "Manual",
      statementLines: [{ id: "s1", amount: 1500, status: "Unmatched" }],
      journalLines: [
        { id: "j1", accountClass: "Asset", amount: 900 },
        { id: "j2", accountClass: "Asset", amount: 600 }
      ]
    });
    expect(oneToMany).toEqual({
      valid: true,
      statementTotal: 1500,
      journalTotal: 1500,
      variance: 0
    });

    // M:N Credit Card liability match: 2 card charges (-300, -150) + 1 refund (+50) = -400
    // against 2 GL liability credit lines (+250, +150) -> debit-signed -400
    const manyToMany = validateMatchGroup({
      matchSource: "Manual",
      statementLines: [
        { id: "s1", amount: -300, status: "Unmatched" },
        { id: "s2", amount: -150, status: "Unmatched" },
        { id: "s3", amount: 50, status: "Unmatched" }
      ],
      journalLines: [
        { id: "j1", accountClass: "Liability", amount: 250 },
        { id: "j2", accountClass: "Liability", amount: 150 }
      ]
    });
    expect(manyToMany).toEqual({
      valid: true,
      statementTotal: -400,
      journalTotal: -400,
      variance: 0
    });
  });

  it("refuses unbalanced, already-matched, duplicate, or empty match groups", () => {
    expect(
      validateMatchGroup({
        matchSource: "Manual",
        statementLines: [{ id: "s1", amount: 100, status: "Unmatched" }],
        journalLines: [{ id: "j1", accountClass: "Asset", amount: 99.99 }]
      })
    ).toMatchObject({
      valid: false,
      code: "MatchAmountMismatch",
      variance: 0.01
    });

    expect(
      validateMatchGroup({
        matchSource: "Manual",
        statementLines: [{ id: "s1", amount: 100, status: "Matched" }],
        journalLines: [{ id: "j1", accountClass: "Asset", amount: 100 }]
      })
    ).toMatchObject({ valid: false, code: "StatementLineNotUnmatched" });

    expect(
      validateMatchGroup({
        matchSource: "PreCleared",
        statementLines: [],
        journalLines: [{ id: "j1", accountClass: "Asset", amount: 100000 }]
      })
    ).toMatchObject({ valid: true, statementTotal: 0, journalTotal: 100000 });
  });
});

describe("suggestExactMatches", () => {
  const deposit: StatementLineCandidate = {
    id: "s1",
    transactionDate: "2026-10-05",
    status: "Unmatched",
    amount: 100
  };
  const receipt: JournalLineCandidate = {
    id: "j1",
    journalId: "je1",
    postingDate: "2026-10-05",
    accountClass: "Asset",
    amount: 100
  };

  it("suggests only the correct cent just below a half-cent boundary", () => {
    expect(
      suggestExactMatches(
        [
          { ...deposit, amount: 0.8 },
          { ...deposit, id: "s2", amount: 0.79 }
        ],
        [{ ...receipt, amount: 0.794999 }],
        { currencyDecimals: 2 }
      )
    ).toMatchObject([{ statementLineId: "s2", amount: 0.79 }]);
  });

  it.each([
    [{ checkNumber: "4012" }, { checkNumber: "4013" }],
    [
      { checkNumber: "4012", reference: "batch" },
      { checkNumber: "4013", reference: "batch" }
    ],
    [{ reference: "A" }, { reference: "B" }],
    [{ currencyCode: "CAD" }, { currencyCode: "USD" }]
  ])("keeps conflicting identifiers %o and %o for manual review", (a, b) => {
    expect(
      suggestExactMatches([{ ...deposit, ...a }], [{ ...receipt, ...b }])
    ).toEqual([]);
  });

  it.each([{ checkNumber: "4012" }, { reference: "ACH-3" }, {}])(
    "leaves %o unmatched when either side has a tie",
    (fields) => {
      const statement = { ...deposit, ...fields };
      const journal = { ...receipt, ...fields };
      expect(
        suggestExactMatches([statement, { ...statement, id: "s2" }], [journal])
      ).toEqual([]);
      expect(
        suggestExactMatches([statement], [journal, { ...journal, id: "j2" }])
      ).toEqual([]);
    }
  );

  it("uses the fifth business day as the last eligible date without a bank reference", () => {
    const day = (postingDate: string) =>
      suggestExactMatches([deposit], [{ ...receipt, postingDate }]);
    expect(day("2026-10-12")).toEqual([
      {
        statementLineId: "s1",
        journalLineId: "j1",
        amount: 100,
        dateGapBusinessDays: 5,
        matchReason: "amount_date"
      }
    ]);
    expect(day("2026-10-13")).toEqual([]);
  });

  it("pairs check number, reference, and unambiguous 5-business-day matches without guessing on ties", () => {
    const statementLines: StatementLineCandidate[] = [
      {
        id: "s-check",
        transactionDate: "2026-10-20",
        amount: -1200,
        status: "Unmatched",
        checkNumber: "004012"
      },
      {
        id: "s-ref",
        transactionDate: "2026-10-14",
        amount: 3450,
        status: "Unmatched",
        reference: "STRIPE-PO-99"
      },
      {
        id: "s-window",
        transactionDate: "2026-10-08",
        amount: -775.25,
        status: "Unmatched"
      },
      // Ambiguous pair: two identical $50 fees on the same day must NOT auto-guess
      {
        id: "s-tie-1",
        transactionDate: "2026-10-15",
        amount: -50,
        status: "Unmatched"
      },
      {
        id: "s-tie-2",
        transactionDate: "2026-10-15",
        amount: -50,
        status: "Unmatched"
      }
    ];

    const journalLines: JournalLineCandidate[] = [
      {
        id: "j-check",
        journalId: "je-1",
        postingDate: "2026-10-01",
        accountClass: "Asset",
        amount: -1200,
        checkNumber: "4012"
      },
      {
        id: "j-ref",
        journalId: "je-2",
        postingDate: "2026-10-12",
        accountClass: "Asset",
        amount: 3450,
        reference: "stripe-po-99"
      },
      {
        id: "j-window",
        journalId: "je-3",
        postingDate: "2026-10-02",
        accountClass: "Asset",
        amount: -775.25
      },
      {
        id: "j-tie-1",
        journalId: "je-4",
        postingDate: "2026-10-15",
        accountClass: "Asset",
        amount: -50
      },
      {
        id: "j-tie-2",
        journalId: "je-5",
        postingDate: "2026-10-15",
        accountClass: "Asset",
        amount: -50
      }
    ];

    const suggestions = suggestExactMatches(statementLines, journalLines);
    expect(suggestions).toEqual([
      {
        statementLineId: "s-check",
        journalLineId: "j-check",
        matchReason: "check_number",
        dateGapBusinessDays: 13,
        amount: -1200
      },
      {
        statementLineId: "s-ref",
        journalLineId: "j-ref",
        matchReason: "reference",
        dateGapBusinessDays: 2,
        amount: 3450
      },
      {
        statementLineId: "s-window",
        journalLineId: "j-window",
        matchReason: "amount_date",
        dateGapBusinessDays: 4,
        amount: -775.25
      }
    ]);
  });
});

describe("evaluateMatchingRules & computeReconciliationSummary", () => {
  it.each([
    { book: 400, unmatched: 0, variance: -300 },
    { book: 100, unmatched: 2, variance: 0 },
    { book: 99.999499, unmatched: 0, variance: 0.001 },
    { book: 100.001, unmatched: 0, variance: -0.001 }
  ])(
    "refuses completion with book balance $book and $unmatched unresolved lines",
    ({ book, unmatched, variance }) => {
      // Two offsetting unmatched lines can leave both totals apparently reconciled.
      expect(
        computeReconciliationSummary({
          beginningBalance: 100,
          endingStatementBalance: 100,
          clearedStatementLines: [],
          unmatchedStatementLineCount: unmatched,
          unreconciledJournalLinesAtOrBeforeStatementDate: [],
          glBookBalanceAtStatementDate: book,
          currencyDecimals: 3
        })
      ).toMatchObject({
        difference: 0,
        bookVariance: variance,
        isBalanced: false
      });
    }
  );

  it("evaluates active matching rules in ascending priority order and renders templates", () => {
    const rules: BankMatchingRuleInput[] = [
      {
        id: "r-low",
        name: "Catch-all fees",
        priority: 200,
        direction: "Outflow",
        conditions: { memoContains: "fee" },
        actionType: "SuggestJournal",
        targetAccountId: "acct-bank-fees",
        descriptionTemplate: "Bank Fee - {memo}",
        active: true
      },
      {
        id: "r-high",
        name: "Wire fee",
        priority: 10,
        direction: "Outflow",
        conditions: { memoContains: "wire fee", amountMax: 50 },
        actionType: "SuggestJournal",
        targetAccountId: "acct-wire-fees",
        descriptionTemplate: "Wire Fee ({date})",
        active: true
      }
    ];

    const matches = evaluateMatchingRules(
      [
        {
          id: "s1",
          transactionDate: "2026-10-15",
          amount: -25,
          status: "Unmatched",
          memo: "Outgoing Wire Fee"
        },
        {
          id: "s2",
          transactionDate: "2026-10-16",
          amount: 25,
          status: "Unmatched",
          memo: "Wire Fee Refund"
        }
      ],
      rules
    );

    expect(matches).toEqual([
      {
        statementLineId: "s1",
        ruleId: "r-high",
        ruleName: "Wire fee",
        actionType: "SuggestJournal",
        targetAccountId: "acct-wire-fees",
        description: "Wire Fee (2026-10-15)",
        dimensionValues: null
      }
    ]);
  });

  it("proves both statement balance and adjusted statement-to-GL book tie-out", () => {
    // Opening $100,000; cleared deposits +$15,000, cleared withdrawals -$8,000 => Ending $107,000
    // Unreconciled at statement date: Deposit in transit +$2,000, Outstanding checks -$5,000
    // Adjusted Statement Balance = $107,000 + $2,000 - $5,000 = $104,000 === GL Book Balance
    const summary = computeReconciliationSummary({
      beginningBalance: 100000,
      endingStatementBalance: 107000,
      clearedStatementLines: [
        { amount: 10000 },
        { amount: 5000 },
        { amount: -6000 },
        { amount: -2000 }
      ],
      unreconciledJournalLinesAtOrBeforeStatementDate: [
        { accountClass: "Asset", amount: 2000 },
        { accountClass: "Asset", amount: -4000 },
        { accountClass: "Asset", amount: -1000 }
      ],
      glBookBalanceAtStatementDate: 104000
    });

    expect(summary).toEqual({
      beginningBalance: 100000,
      endingStatementBalance: 107000,
      clearedDeposits: 15000,
      clearedWithdrawals: 8000,
      clearedNet: 7000,
      clearedBalance: 107000,
      difference: 0,
      isBalanced: true,
      depositsInTransit: 2000,
      outstandingChecks: 5000,
      adjustedStatementBalance: 104000,
      glBookBalanceAtStatementDate: 104000,
      bookVariance: 0
    });
  });
});
