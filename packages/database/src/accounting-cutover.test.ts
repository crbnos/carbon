// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyCarbonToTrialBalance,
  buildBankOpeningOpenItems,
  buildHistoricalHandoverLines,
  buildOpeningJournalLines,
  collectControlAccountIds,
  controlAccountDifferenceAtScale,
  countMonthlyPeriodsBetween,
  dayBeforeCutover,
  derivePreCutoverCostLayers,
  detectFiscalYearEndCloseWarnings,
  evaluateControlAccountAssertions,
  formatControlReconciliationError,
  formatPreservedInventoryIssues,
  HISTORICAL_RECLASS_DESCRIPTION,
  type HistoricalAccountBalance,
  historicalEndingToTrialBalanceLines,
  historicalMigrationClearingByAccount,
  isFiscalYearEndDate,
  isIgnorableOpenItem,
  isMigrationClearingZero,
  MIGRATION_CLEARING_DESCRIPTION,
  type MigrationClearingAccount,
  migrationClearingByAccount,
  migrationReconciliationBlockers,
  OPENING_STATEMENT_BALANCE_DESCRIPTION,
  type OpenItem,
  type OpeningJournalLine,
  planInventoryReset,
  planPreservedInventoryCutover,
  type PreCutoverCostLayerInput,
  type RecostEvent,
  type RecostLayer,
  recostOutbound,
  splitOpeningLayersByStripe,
  type TrialBalanceLine,
  unitCostAtCutover,
  validateBankOpeningTieOut,
  validateExpectedInventoryConfirmation,
  validateHistoricalTrialBalanceAssertion
} from "./accounting-cutover.ts";

const AR = "acct-ar";
const AP = "acct-ap";
const CASH = "acct-cash";
const EQUITY = "acct-equity";
const ACCUMULATED_DEPRECIATION = "acct-accumulated-depreciation";
const CLEARING = "acct-clearing";
const CLEARING_ACCOUNT: MigrationClearingAccount = {
  accountId: CLEARING,
  accountClass: "Equity"
};

function receivable(
  documentId: string,
  originalAmount: number,
  settledBeforeCutover = 0
): OpenItem {
  return {
    openItemType: "Receivable",
    accountId: AR,
    accountClass: "Asset",
    amount: originalAmount - settledBeforeCutover,
    originalAmount,
    settledBeforeCutover,
    documentType: "Invoice",
    documentId,
    documentLineReference: null,
    description: "Accounts Receivable"
  };
}

const classOf: Record<string, OpenItem["accountClass"]> = {
  [AR]: "Asset",
  [AP]: "Liability",
  [CASH]: "Asset",
  [EQUITY]: "Equity",
  [ACCUMULATED_DEPRECIATION]: "Asset",
  [CLEARING]: "Equity",
  "acct-grni": "Liability"
};

/** Debits minus credits of a natural-balance-signed journal. */
function imbalance(lines: OpeningJournalLine[]) {
  return lines.reduce((sum, line) => {
    const accountClass = classOf[line.accountId];
    const debit =
      accountClass === "Asset" || accountClass === "Expense"
        ? line.amount
        : -line.amount;
    return sum + debit;
  }, 0);
}

const controls = new Set([AR]);

describe("buildOpeningJournalLines", () => {
  it("keeps the original amount and books the part settled before the cutover on its own line", () => {
    const lines = buildOpeningJournalLines(
      [receivable("inv-1", 100, 40)],
      [],
      controls,
      CLEARING_ACCOUNT
    );

    const arLines = lines.filter((line) => line.accountId === AR);
    expect(arLines).toEqual([
      expect.objectContaining({
        amount: 100,
        description: "Accounts Receivable",
        documentId: "inv-1"
      }),
      expect.objectContaining({
        amount: -40,
        description: "Accounts Receivable (settled before cutover)",
        documentId: "inv-1"
      })
    ]);
    expect(arLines.reduce((sum, line) => sum + line.amount, 0)).toBe(60);
  });

  it("keys received-not-invoiced by reference: received on receipt:, cleared on purchase-invoice:", () => {
    const GRNI = "acct-grni";
    const lines = buildOpeningJournalLines(
      [
        {
          openItemType: "Received Not Invoiced",
          accountId: GRNI,
          accountClass: "Liability",
          amount: 60,
          originalAmount: 100,
          settledBeforeCutover: 40,
          documentType: null,
          documentId: null,
          documentLineReference: "receipt:po-line-1",
          description: "Goods Received Not Invoiced",
          quantity: 10,
          settled: {
            documentLineReference: "purchase-invoice:po-line-1",
            description: "GR/IR Clearing",
            quantity: 4
          }
        }
      ],
      [],
      new Set([GRNI]),
      CLEARING_ACCOUNT
    );

    expect(lines).toEqual([
      {
        accountId: GRNI,
        amount: 100,
        description: "Goods Received Not Invoiced",
        documentType: null,
        documentId: null,
        documentLineReference: "receipt:po-line-1",
        quantity: 10
      },
      {
        accountId: GRNI,
        amount: -40,
        description: "GR/IR Clearing",
        documentType: null,
        documentId: null,
        documentLineReference: "purchase-invoice:po-line-1",
        quantity: 4
      },
      {
        accountId: CLEARING,
        amount: -60,
        description: MIGRATION_CLEARING_DESCRIPTION,
        documentType: null,
        documentId: null,
        documentLineReference: GRNI,
        quantity: null
      }
    ]);
  });

  it("opens an invoice-first accrual as an accrual debit on purchase-invoice:, offset on Migration Clearing", () => {
    const GRNI = "acct-grni";
    const lines = buildOpeningJournalLines(
      [
        {
          openItemType: "Invoiced Not Received",
          accountId: GRNI,
          accountClass: "Liability",
          amount: -45,
          originalAmount: -45,
          settledBeforeCutover: 0,
          documentType: null,
          documentId: null,
          documentLineReference: "purchase-invoice:po-line-1",
          description: "GR/IR Clearing",
          quantity: 5,
          accrual: true
        }
      ],
      [],
      new Set([GRNI]),
      CLEARING_ACCOUNT
    );

    expect(lines).toEqual([
      {
        accountId: GRNI,
        amount: -45,
        description: "GR/IR Clearing",
        documentType: null,
        documentId: null,
        documentLineReference: "purchase-invoice:po-line-1",
        quantity: 5,
        accrual: true
      },
      {
        accountId: CLEARING,
        amount: 45,
        description: MIGRATION_CLEARING_DESCRIPTION,
        documentType: null,
        documentId: null,
        documentLineReference: GRNI,
        quantity: null
      }
    ]);
    // Only the accrual line carries the flag; post-receipt reads it.
    expect(lines[1]).not.toHaveProperty("accrual");
  });

  it("books a trial balance row on cash as a cash line and a clearing line, and none for a control row", () => {
    const lines = buildOpeningJournalLines(
      [],
      [
        { accountId: CASH, accountClass: "Asset", debit: 30, credit: 0 },
        { accountId: AR, accountClass: "Asset", debit: 99, credit: 0 }
      ],
      controls,
      CLEARING_ACCOUNT
    );

    expect(lines).toEqual([
      expect.objectContaining({ accountId: CASH, amount: 30 }),
      expect.objectContaining({
        accountId: CLEARING,
        amount: 30,
        description: MIGRATION_CLEARING_DESCRIPTION
      })
    ]);
    expect(imbalance(lines)).toBeCloseTo(0, 6);
  });

  it("refuses a Migration Clearing account that is not Equity", () => {
    expect(() =>
      buildOpeningJournalLines([receivable("inv-1", 100)], [], controls, {
        accountId: CLEARING,
        accountClass: "Liability"
      })
    ).toThrow(/Migration Clearing must be an Equity account/);
  });

  it("refuses an opening journal that does not balance", () => {
    // The amount open disagrees with the original less the settled part, so
    // the clearing line offsets 90 against a receivable line of 100.
    const item = { ...receivable("inv-1", 100), amount: 90 };
    expect(() =>
      buildOpeningJournalLines([item], [], controls, CLEARING_ACCOUNT)
    ).toThrow(/Opening journal does not balance/);
  });
});

describe("isIgnorableOpenItem", () => {
  const none = new Set<string>();

  it("lets a receivable or payable invoice be ignored", () => {
    expect(isIgnorableOpenItem(receivable("inv-1", 100), none)).toBe(true);
    expect(
      isIgnorableOpenItem(
        {
          ...receivable("pinv-1", 100),
          openItemType: "Payable",
          accountId: AP,
          accountClass: "Liability"
        },
        none
      )
    ).toBe(true);
  });

  it("keeps a memo, and an invoice's deferred revenue, in the opening journal", () => {
    expect(
      isIgnorableOpenItem(
        { ...receivable("memo-1", 100), documentType: "Memo" },
        none
      )
    ).toBe(false);
    expect(
      isIgnorableOpenItem(
        { ...receivable("inv-1", 100), openItemType: "Deferred Revenue" },
        none
      )
    ).toBe(false);
  });
});

describe("applyCarbonToTrialBalance", () => {
  const RETAINED = "acct-retained";
  const classed = (
    lines: { accountId: string; debit: number; credit: number }[]
  ) =>
    lines.map((line) => ({
      ...line,
      accountClass:
        line.accountId === RETAINED
          ? ("Equity" as const)
          : (classOf[line.accountId] ?? "Asset")
    }));

  it("sets each control account to Carbon's total and balances on retained earnings", () => {
    const items = [receivable("inv-1", 100), receivable("inv-2", 20)];
    const trialBalance: TrialBalanceLine[] = [
      { accountId: AR, accountClass: "Asset", debit: 105, credit: 0 },
      { accountId: CASH, accountClass: "Asset", debit: 50, credit: 0 },
      { accountId: EQUITY, accountClass: "Equity", debit: 0, credit: 155 }
    ];
    const before = migrationClearingByAccount(items, trialBalance, controls);
    expect(before.total).toBe(-15);

    const applied = applyCarbonToTrialBalance(
      trialBalance,
      before.rows,
      controls,
      RETAINED
    );

    expect(applied).toEqual([
      { accountId: CASH, debit: 50, credit: 0 },
      { accountId: EQUITY, debit: 0, credit: 155 },
      { accountId: AR, debit: 120, credit: 0 },
      { accountId: RETAINED, debit: 0, credit: 15 }
    ]);
    const after = migrationClearingByAccount(items, classed(applied), controls);
    expect(after.rows.every((row) => row.difference === 0)).toBe(true);
    expect(after.total).toBe(0);
  });

  it("adds to a retained earnings row already there, and drops a control account Carbon has nothing on", () => {
    const both = new Set([AP, AR]);
    const payable: OpenItem = {
      ...receivable("pinv-1", 300),
      openItemType: "Payable",
      accountId: AP,
      accountClass: "Liability"
    };
    const trialBalance: TrialBalanceLine[] = [
      { accountId: AR, accountClass: "Asset", debit: 40, credit: 0 },
      { accountId: RETAINED, accountClass: "Equity", debit: 0, credit: 40 }
    ];
    const { rows } = migrationClearingByAccount([payable], trialBalance, both);

    const applied = applyCarbonToTrialBalance(
      trialBalance,
      rows,
      both,
      RETAINED
    );

    expect(applied).toEqual([
      { accountId: RETAINED, debit: 300, credit: 0 },
      { accountId: AP, debit: 0, credit: 300 }
    ]);
    expect(
      migrationClearingByAccount([payable], classed(applied), both).total
    ).toBe(0);
  });

  it("refuses to balance on a control account", () => {
    expect(() => applyCarbonToTrialBalance([], [], controls, AR)).toThrow(
      /control account/
    );
  });
});

describe("planInventoryReset", () => {
  it("refuses stock with no unit cost", () => {
    expect(() =>
      planInventoryReset([{ itemId: "item-a", quantity: 1 }], new Map())
    ).toThrow(/no unit cost/);
  });

  it("opens one layer per item with stock", () => {
    const openingLayers = planInventoryReset(
      [
        { itemId: "item-a", quantity: 4 },
        { itemId: "item-b", quantity: 0 }
      ],
      new Map([
        ["item-a", 2.5],
        ["item-b", 9]
      ])
    );

    expect(openingLayers).toEqual([
      { itemId: "item-a", quantity: 4, cost: 10 }
    ]);
  });
});

describe("recostOutbound", () => {
  const layer = (
    id: string,
    quantity: number,
    cost: number,
    children: RecostLayer["children"] = []
  ): RecostEvent => ({
    layer: {
      id,
      itemId: "item-a",
      quantity,
      cost,
      remainingQuantity: quantity,
      trackedEntityId: null,
      children
    }
  });
  const fifo = new Map([["item-a", "FIFO" as const]]);

  it("relieves a serial unit from its own layer", () => {
    const result = recostOutbound(
      [
        layer("opening", 2, 20),
        {
          layer: {
            id: "unit-layer",
            itemId: "item-a",
            quantity: 1,
            cost: 60,
            remainingQuantity: 1,
            trackedEntityId: "unit-1",
            children: []
          }
        },
        {
          outbound: {
            costLedgerId: "ship-1",
            itemId: "item-a",
            quantity: 1,
            cost: 10,
            trackedEntityIds: ["unit-1"]
          }
        }
      ],
      fifo,
      new Map([["item-a", 0]])
    );

    expect(result.movements).toEqual([
      { costLedgerId: "ship-1", newCost: 60, delta: 50 }
    ]);
    expect(result.remainingById.get("opening")).toBe(2);
    expect(result.remainingById.get("unit-layer")).toBe(0);
  });
});

describe("splitOpeningLayersByStripe", () => {
  it("gives each project stripe its on-hand and common stock the rest", () => {
    expect(
      splitOpeningLayersByStripe(
        [{ itemId: "item-a", quantity: 10, cost: 100 }],
        [
          { itemId: "item-a", projectId: "p2", quantity: 3 },
          { itemId: "item-a", projectId: "p1", quantity: 2 }
        ]
      )
    ).toEqual([
      { itemId: "item-a", projectId: "p1", quantity: 2, cost: 20 },
      { itemId: "item-a", projectId: "p2", quantity: 3, cost: 30 },
      { itemId: "item-a", projectId: null, quantity: 5, cost: 50 }
    ]);
  });

  it("puts the rounding residual on the last stripe when no common stock is left", () => {
    // 3 units for 10.00: 1 + 2 at 3.33333 each.
    const layers = splitOpeningLayersByStripe(
      [{ itemId: "item-a", quantity: 3, cost: 10 }],
      [
        { itemId: "item-a", projectId: "p1", quantity: 1 },
        { itemId: "item-a", projectId: "p2", quantity: 2 }
      ]
    );
    expect(layers.map((layer) => layer.projectId)).toEqual(["p1", "p2"]);
    expect(layers.reduce((sum, layer) => sum + layer.cost, 0)).toBeCloseTo(
      10,
      10
    );
  });
});

describe("unitCostAtCutover", () => {
  // Oldest first: 4 at 10, then 4 at 20.
  const layers = [
    { quantity: 4, cost: 40 },
    { quantity: 4, cost: 80 }
  ];

  it("values FIFO stock from the newest layers", () => {
    // 5 on hand: 4 × 20 + 1 × 10.
    expect(unitCostAtCutover(layers, 5, "FIFO", 0)).toBe(18);
  });

  it("values LIFO stock from the oldest layers", () => {
    // 5 on hand: 4 × 10 + 1 × 20.
    expect(unitCostAtCutover(layers, 5, "LIFO", 0)).toBe(12);
  });

  it("a FIFO sale can only take backdated stock if the return was already reversed", () => {
    const receipt = { quantity: 5, cost: 60, postingDate: "2026-11-05" };
    const restored = { quantity: 5, cost: 40, postingDate: "2026-11-02" };
    const sale = { quantity: -5, cost: -60, postingDate: "2026-11-06" };
    expect(unitCostAtCutover([receipt, sale, restored], 5, "FIFO", 0)).toBe(8);
    expect(unitCostAtCutover([receipt, restored, sale], 5, "FIFO", 0)).toBe(12);
  });

  it("a shipment leaves common stock and the other project's stock untouched", () => {
    // Five common units at 8 and five for A at 10 remain after B ships.
    const rows = [
      { quantity: 5, cost: 40 },
      { quantity: 5, cost: 50, projectId: "a" },
      { quantity: 5, cost: 60, projectId: "b" },
      { quantity: -5, cost: -60, projectId: "b" }
    ];
    expect(unitCostAtCutover(rows, 10, "FIFO", 0)).toBe(9);
  });

  it("takes a sold serial's own cost before other FIFO layers", () => {
    const serial = { quantity: 1, cost: 60, trackedEntityId: "serial" };
    const sold = { quantity: -1, cost: -60, trackedEntityId: "serial" };
    expect(unitCostAtCutover([...layers, serial, sold], 8, "FIFO", 0)).toBe(15);
  });

  it("a job return takes the last units relieved even when the oldest layer was entered last", () => {
    // Of six issued at 4 × 10 + 2 × 20, three come back at 2 × 20 + 1 × 10.
    const rows = [
      { quantity: 4, cost: 80, postingDate: "2026-11-05" },
      { quantity: 4, cost: 40, postingDate: "2026-11-02" },
      { quantity: -6, cost: -80, postingDate: "2026-11-06" }
    ];
    expect(unitCostAtCutover(rows, 5, "FIFO", 0)).toBe(18);
  });

  it("values the quantity no layer covers at the fallback cost", () => {
    // 10 on hand: 80 + 40 + 2 × 15.
    expect(unitCostAtCutover(layers, 10, "FIFO", 15)).toBe(15);
  });
});

describe("cutover constants", () => {
  it("dates the opening journal the day before the cutover", () => {
    expect(dayBeforeCutover("2026-03-01")).toBe("2026-02-28");
  });
});

it("requires advance balances to reconcile even when other differences offset them", () => {
  const rows = [
    { accountId: "prepayments", trialBalance: 100, carbon: 0, difference: 100 },
    { accountId: AP, trialBalance: -100, carbon: 0, difference: -100 },
    {
      accountId: "historical-prepayments",
      trialBalance: 50,
      carbon: 40,
      difference: 10
    }
  ];
  expect(
    migrationReconciliationBlockers(
      rows,
      new Set(["prepayments", "historical-prepayments"])
    )
  ).toEqual([rows[0], rows[2]]);
  expect(
    migrationReconciliationBlockers(
      [
        {
          accountId: "prepayments",
          trialBalance: 100,
          carbon: 100,
          difference: 0
        }
      ],
      new Set(["prepayments"])
    )
  ).toEqual([]);
});

describe("validateBankOpeningTieOut & buildBankOpeningOpenItems", () => {
  const bank = {
    companyId: "company",
    bankAccountId: "bnk-1",
    glAccountId: CASH,
    glAccountClass: "Asset" as const,
    currencyCode: "USD"
  };
  const check = {
    ...bank,
    id: "cbi-1",
    transactionDate: "2026-09-28",
    amount: -60,
    checkNumber: "4001",
    description: "Steel Vendor"
  };
  const opening = {
    ...bank,
    baseCurrencyCode: "USD",
    cutoverDate: "2026-10-01",
    openingStatementDate: "2026-09-30",
    openingStatementBalance: 100,
    glBookBalance: 40,
    unclearedItems: [check]
  };

  it("blocks the opening journal when the bank differs by one cent", () => {
    const input = { ...opening, glBookBalance: 39.99 };
    expect(validateBankOpeningTieOut(input)).toMatchObject({
      variance: 0.01,
      balanced: false
    });
    expect(() => buildBankOpeningOpenItems(input)).toThrow();
  });

  it("ties a full batch of checks to the exact ledger total at activation", () => {
    // 500 checks of $1,000,000.03 clear the entire $500,000,015 statement.
    const input = {
      ...opening,
      openingStatementBalance: 500_000_015,
      glBookBalance: 0,
      unclearedItems: Array.from({ length: 500 }, (_, index) => ({
        ...check,
        id: String(index),
        amount: -1_000_000.03
      }))
    };
    expect(validateBankOpeningTieOut(input)).toMatchObject({
      unclearedTotal: -500_000_015,
      impliedBookBalance: 0,
      variance: 0,
      balanced: true
    });
    const lines = buildOpeningJournalLines(
      buildBankOpeningOpenItems(input),
      [],
      new Set([CASH]),
      CLEARING_ACCOUNT
    );
    expect(lines).toHaveLength(501);
    expect(lines.filter((line) => line.accountId === CLEARING)).toEqual([]);
  });

  // An unrelated or repeated check can still produce the expected balance.
  it.each([
    ["company", { ...check, companyId: "other-company" }],
    ["bank", { ...check, bankAccountId: "bnk-2" }],
    ["GL account", { ...check, glAccountId: AR }],
    ["account class", { ...check, glAccountClass: "Liability" as const }],
    ["currency", { ...check, currencyCode: "EUR" }],
    ["cutover date", { ...check, transactionDate: "2026-10-01" }],
    ["amount", { ...check, amount: NaN }]
  ] as const)("refuses an uncleared item with the wrong %s", (_, item) => {
    const input = { ...opening, unclearedItems: [item] };
    expect(() => validateBankOpeningTieOut(input)).toThrow();
    expect(() => buildBankOpeningOpenItems(input)).toThrow();
  });

  it.each([
    [
      "duplicate check",
      { ...opening, unclearedItems: [check, check], glBookBalance: -20 }
    ],
    ["prior statement", { ...opening, openingStatementDate: "2026-09-29" }],
    ["foreign statement", { ...opening, baseCurrencyCode: "EUR" }],
    [
      "revenue account",
      {
        ...opening,
        glAccountClass: "Revenue",
        unclearedItems: [],
        glBookBalance: 100
      }
    ],
    ["nonfinite statement", { ...opening, openingStatementBalance: Infinity }]
  ] as const)("refuses a %s before calculating the opening", (_, input) => {
    expect(() => validateBankOpeningTieOut(input)).toThrow();
    expect(() => buildBankOpeningOpenItems(input)).toThrow();
  });

  it("ties $100,000 opening statement + 2 checks (-$4,000, -$1,000) + 1 deposit (+$2,000) to $97,000 GL cash", () => {
    const unclearedItems = [
      { ...check, amount: -4000 },
      {
        ...bank,
        id: "cbi-2",
        transactionDate: "2026-09-29",
        amount: -1000,
        checkNumber: "4002",
        description: "Tooling Co"
      },
      {
        ...bank,
        id: "cbi-3",
        transactionDate: "2026-09-30",
        amount: 2000,
        reference: "DEP-99",
        description: "Customer Deposit"
      }
    ];

    const input = {
      ...opening,
      openingStatementBalance: 100000,
      glBookBalance: 97000,
      unclearedItems
    };
    const tieOut = validateBankOpeningTieOut(input);
    expect(tieOut).toEqual({
      bankAccountId: "bnk-1",
      glAccountId: CASH,
      openingStatementBalance: 100000,
      unclearedTotal: -3000,
      impliedBookBalance: 97000,
      glBookBalance: 97000,
      variance: 0,
      balanced: true
    });

    const bankOpenItems = buildBankOpeningOpenItems(input);
    expect(bankOpenItems).toHaveLength(4);
    expect(bankOpenItems[0]).toMatchObject({
      openItemType: "Bank Opening",
      description: OPENING_STATEMENT_BALANCE_DESCRIPTION,
      documentLineReference: "bank-opening-statement:bnk-1",
      amount: 100000
    });
    expect(bankOpenItems.reduce((sum, item) => sum + item.amount, 0)).toBe(
      97000
    );

    const outOfBalance = validateBankOpeningTieOut({
      ...input,
      glBookBalance: 96500
    });
    expect(outOfBalance.balanced).toBe(false);
    expect(outOfBalance.variance).toBe(500);
  });

  it("enforces liability credit card signs and 0/3-decimal currency precision with empty or staged items", () => {
    const cardBank = {
      companyId: "company",
      bankAccountId: "bnk-card",
      glAccountId: "acct-card",
      glAccountClass: "Liability" as const,
      currencyCode: "USD"
    };
    const cardOpening = {
      ...cardBank,
      baseCurrencyCode: "USD",
      cutoverDate: "2026-10-01",
      openingStatementDate: "2026-09-30",
      openingStatementBalance: -400,
      glBookBalance: -500,
      unclearedItems: [
        {
          ...cardBank,
          id: "cbi-charge",
          transactionDate: "2026-09-29",
          amount: -100,
          description: "Pending hotel charge"
        }
      ]
    };
    expect(validateBankOpeningTieOut(cardOpening, 2)).toMatchObject({
      openingStatementBalance: -400,
      unclearedTotal: -100,
      impliedBookBalance: -500,
      glBookBalance: -500,
      variance: 0,
      balanced: true
    });
    expect(
      buildBankOpeningOpenItems(cardOpening, 2).map((item) => item.amount)
    ).toEqual([400, 100]);
    expect(
      validateBankOpeningTieOut(
        { ...cardOpening, openingStatementBalance: 400 },
        2
      )
    ).toMatchObject({ variance: 800, balanced: false });

    // Zero-outstanding register in JPY (0 decimals) and KWD (3 decimals).
    const jpyZeroItems = {
      ...bank,
      currencyCode: "JPY",
      baseCurrencyCode: "JPY",
      cutoverDate: "2026-10-01",
      openingStatementDate: "2026-09-30",
      openingStatementBalance: 10000,
      glBookBalance: 10000,
      unclearedItems: []
    };
    expect(validateBankOpeningTieOut(jpyZeroItems, 0)).toMatchObject({
      variance: 0,
      balanced: true
    });
    expect(buildBankOpeningOpenItems(jpyZeroItems, 0)).toEqual([
      expect.objectContaining({
        amount: 10000,
        documentLineReference: "bank-opening-statement:bnk-1"
      })
    ]);
    expect(
      validateBankOpeningTieOut({ ...jpyZeroItems, glBookBalance: 10001 }, 0)
    ).toMatchObject({ variance: -1, balanced: false });

    const kwdOpening = {
      ...bank,
      currencyCode: "KWD",
      baseCurrencyCode: "KWD",
      cutoverDate: "2026-10-01",
      openingStatementDate: "2026-09-30",
      openingStatementBalance: 100.125,
      glBookBalance: 100.12,
      unclearedItems: [
        {
          ...bank,
          currencyCode: "KWD",
          id: "kwd-1",
          transactionDate: "2026-09-29",
          amount: -0.005,
          description: "Bank fee"
        }
      ]
    };
    expect(
      buildBankOpeningOpenItems(kwdOpening, 3).map((item) => item.amount)
    ).toEqual([100.125, -0.005]);
    expect(() =>
      buildBankOpeningOpenItems({ ...kwdOpening, glBookBalance: 100.121 }, 3)
    ).toThrow(/differs from the ledger by -0.001/);
    // Invalid currency precision is rejected upfront.
    expect(() => validateBankOpeningTieOut(kwdOpening, -1)).toThrow(
      /nonnegative integer/
    );
  });
});

describe("independent per-control-account reconciliation (M1)", () => {
  const INV = "acct-inventory";
  const GRNI = "acct-grni";
  const CUSTOM = "acct-custom-control";

  it("collects control accounts from defaults, classes, items and imported mappings, and formats account-specific blockers", () => {
    const ids = collectControlAccountIds({
      defaultAccountIds: [AR, AP, null, undefined],
      fixedAssetClassAccountIds: ["acct-fa", ACCUMULATED_DEPRECIATION],
      itemAccountIds: [INV, AR],
      importedControlAccountIds: [CUSTOM]
    });
    expect([...ids].sort()).toEqual(
      [AR, AP, "acct-fa", ACCUMULATED_DEPRECIATION, INV, CUSTOM].sort()
    );
    expect(collectControlAccountIds({ defaultAccountIds: [AR] })).toEqual(
      new Set([AR])
    );

    const controlSet = new Set([INV, GRNI]);
    const tb: TrialBalanceLine[] = [
      { accountId: INV, accountClass: "Asset", debit: 100, credit: 0 },
      { accountId: GRNI, accountClass: "Liability", debit: 0, credit: 100 }
    ];
    expect(migrationClearingByAccount([], tb, controlSet).total).toBe(0);
    const evaluated = evaluateControlAccountAssertions(
      [],
      tb,
      controlSet,
      controlSet,
      2
    );
    expect(evaluated.blockers).toEqual([
      {
        accountId: INV,
        trialBalance: 100,
        carbon: 0,
        difference: 100,
        hasSourceAssertion: true,
        assertedSourceBalance: 100,
        settlementDifference: 100,
        status: "mismatch"
      },
      {
        accountId: GRNI,
        trialBalance: -100,
        carbon: 0,
        difference: -100,
        hasSourceAssertion: true,
        assertedSourceBalance: -100,
        settlementDifference: -100,
        status: "mismatch"
      }
    ]);
    expect(
      formatControlReconciliationError(evaluated.blockers, {
        accountLabels: new Map([
          [INV, "1200 Inventory"],
          [GRNI, "2150 GR/IR Clearing"]
        ]),
        unreviewedBridge: true
      })
    ).toBe(
      "Reconcile control accounts on the trial balance before setting up accounting: 1200 Inventory (asserted 100, Carbon 0, difference 100); 2150 GR/IR Clearing (asserted -100, Carbon 0, difference -100). Adopting Carbon balances requires a reviewed bridge or reconciling the source trial balance."
    );
    expect(
      formatControlReconciliationError([evaluated.blockers[0]!], {
        staleBridge: true
      })
    ).toBe(
      `Reconcile control accounts on the trial balance before setting up accounting: ${INV} (asserted 100, Carbon 0, difference 100). The reviewed trial balance bridge is stale because opening balances changed.`
    );
  });

  it("distinguishes missing assertions from explicit zero assertions, enforces negative signs, and blocks one-cent misses at scale", () => {
    const controlSet = new Set([AR, AP]);
    const openItems: OpenItem[] = [
      receivable("inv-1", 50),
      {
        openItemType: "Payable",
        accountId: AP,
        accountClass: "Liability",
        amount: 50,
        originalAmount: 50,
        settledBeforeCutover: 0,
        documentType: "Invoice",
        documentId: "pinv-1",
        documentLineReference: null,
        description: "Accounts Payable"
      }
    ];
    // Explicit zero on AR, missing assertion on AP, plus non-control row ignored.
    const evaluated = evaluateControlAccountAssertions(
      openItems,
      [
        { accountId: AR, accountClass: "Asset", debit: 0, credit: 0 },
        { accountId: CASH, accountClass: "Asset", debit: 99, credit: 0 }
      ],
      controlSet,
      controlSet,
      2
    );
    expect(evaluated.blockers).toEqual([
      expect.objectContaining({
        accountId: AR,
        hasSourceAssertion: true,
        assertedSourceBalance: 0,
        carbon: 50,
        settlementDifference: -50,
        status: "explicit-zero-mismatch"
      }),
      expect.objectContaining({
        accountId: AP,
        hasSourceAssertion: false,
        assertedSourceBalance: null,
        carbon: -50,
        settlementDifference: 50,
        status: "missing-assertion"
      })
    ]);
    expect(formatControlReconciliationError([evaluated.blockers[1]!])).toBe(
      `Reconcile control accounts on the trial balance before setting up accounting: ${AP} (missing assertion, Carbon -50, difference 50).`
    );

    // Negative debit-signed AR (unapplied customer credit) matches only credit side.
    const negativeAr: OpenItem = {
      ...receivable("pay-1", -40),
      openItemType: "Unapplied Credit",
      documentType: "Payment"
    };
    expect(
      evaluateControlAccountAssertions(
        [negativeAr],
        [{ accountId: AR, accountClass: "Asset", debit: 40, credit: 0 }],
        new Set([AR])
      ).blockers
    ).toEqual([
      expect.objectContaining({
        trialBalance: 40,
        carbon: -40,
        settlementDifference: 80
      })
    ]);
    expect(
      evaluateControlAccountAssertions(
        [negativeAr],
        [{ accountId: AR, accountClass: "Asset", debit: 0, credit: 40 }],
        new Set([AR])
      ).blockers
    ).toEqual([]);

    // One-cent miss sits on MIGRATION_CLEARING_TOLERANCE (0.01) yet blocks at settlement scale.
    const oneCentItems = [receivable("inv-1", 100)];
    const oneCentTb: TrialBalanceLine[] = [
      { accountId: AR, accountClass: "Asset", debit: 100.01, credit: 0 },
      { accountId: EQUITY, accountClass: "Equity", debit: 0, credit: 100.01 }
    ];
    const clearing = migrationClearingByAccount(
      oneCentItems,
      oneCentTb,
      new Set([AR])
    );
    expect(clearing.total).toBe(0.01);
    expect(isMigrationClearingZero(clearing.total)).toBe(true);
    expect(
      migrationReconciliationBlockers(clearing.rows, new Set([AR]), 2)
    ).toEqual([expect.objectContaining({ accountId: AR, difference: 0.01 })]);
    expect(controlAccountDifferenceAtScale(1001, 1000, 0)).toBe(1);
    expect(controlAccountDifferenceAtScale(100.001, 100, 3)).toBe(0.001);
    expect(controlAccountDifferenceAtScale(100, 100.004, 2)).toBe(0);
  });
});

describe("derivePreCutoverCostLayers & planPreservedInventoryCutover (M2)", () => {
  const preLayer = (
    overrides: Partial<PreCutoverCostLayerInput> & {
      id: string;
      quantity: number;
      cost: number;
    }
  ): PreCutoverCostLayerInput => ({
    itemId: "part-1",
    projectId: null,
    trackedEntityId: null,
    postingDate: "2026-11-30",
    createdAt: "2026-11-30T10:00:00.000000Z",
    entryNumber: 1,
    ...overrides
  });

  it("derives exact FIFO and LIFO remaining tiers across partial pre-cutover relief and same-day ties", () => {
    const layers = [
      preLayer({
        id: "old",
        quantity: 5,
        cost: 40,
        postingDate: "2026-11-30",
        createdAt: "2026-11-30T10:00:00.000000Z",
        entryNumber: 1
      }),
      preLayer({
        id: "new",
        quantity: 5,
        cost: 60,
        postingDate: "2026-11-30",
        createdAt: "2026-11-30T10:00:05.000000Z",
        entryNumber: 2
      })
    ];
    const reliefs = [
      {
        id: "rel-1",
        itemId: "part-1",
        projectId: null,
        postingDate: "2026-11-30",
        createdAt: "2026-11-30T11:00:00.000000Z",
        entryNumber: 3,
        quantity: 2,
        trackedEntityIds: []
      }
    ];

    const fifo = derivePreCutoverCostLayers({
      itemId: "part-1",
      costingMethod: "FIFO",
      layers,
      children: [],
      reliefs,
      fallbackUnitCost: 10
    });
    expect(fifo.issues).toEqual([]);
    expect(fifo.totalQuantity).toBe(8);
    expect(fifo.totalExtendedCost).toBe(84);
    expect(
      fifo.layers.map((l) => ({
        id: l.sourceLayerId,
        qty: l.quantity,
        cost: l.cost,
        intraDayIndex: l.intraDayIndex
      }))
    ).toEqual([
      { id: "old", qty: 3, cost: 24, intraDayIndex: 0 },
      { id: "new", qty: 5, cost: 60, intraDayIndex: 1 }
    ]);

    const lifo = derivePreCutoverCostLayers({
      itemId: "part-1",
      costingMethod: "LIFO",
      layers,
      children: [],
      reliefs,
      fallbackUnitCost: 10
    });
    expect(lifo.issues).toEqual([]);
    expect(lifo.totalQuantity).toBe(8);
    expect(lifo.totalExtendedCost).toBe(76);
    expect(
      lifo.layers.map((l) => ({
        id: l.sourceLayerId,
        qty: l.quantity,
        cost: l.cost,
        intraDayIndex: l.intraDayIndex
      }))
    ).toEqual([
      { id: "old", qty: 5, cost: 40, intraDayIndex: 0 },
      { id: "new", qty: 3, cost: 36, intraDayIndex: 1 }
    ]);
  });

  it("orders imported same-day ties deterministically by explicit sourceOrder and rejects ambiguous ties", () => {
    const importedOrdered = derivePreCutoverCostLayers({
      itemId: "part-1",
      costingMethod: "FIFO",
      layers: [
        preLayer({
          id: "second",
          quantity: 5,
          cost: 60,
          createdAt: "2026-11-30T10:00:00.000000Z",
          entryNumber: 1,
          sourceOrder: 2,
          isImportedOpeningLayer: true
        }),
        preLayer({
          id: "first",
          quantity: 5,
          cost: 40,
          createdAt: "2026-11-30T10:00:00.000000Z",
          entryNumber: 2,
          sourceOrder: 1,
          isImportedOpeningLayer: true
        })
      ],
      children: [],
      reliefs: [],
      fallbackUnitCost: 10
    });
    expect(importedOrdered.issues).toEqual([]);
    expect(
      importedOrdered.layers.map((l) => [l.sourceLayerId, l.intraDayIndex])
    ).toEqual([
      ["first", 0],
      ["second", 1]
    ]);

    // Same postingDate, identical createdAt, differing costs, no sourceOrder -> ambiguous.
    const ambiguousTimestamp = derivePreCutoverCostLayers({
      itemId: "part-1",
      costingMethod: "FIFO",
      layers: [
        preLayer({
          id: "a",
          quantity: 5,
          cost: 40,
          createdAt: "2026-11-30T10:00:00.000000Z",
          entryNumber: 1
        }),
        preLayer({
          id: "b",
          quantity: 5,
          cost: 60,
          createdAt: "2026-11-30T10:00:00.000000Z",
          entryNumber: 2
        })
      ],
      children: [],
      reliefs: [],
      fallbackUnitCost: 10
    });
    expect(ambiguousTimestamp.issues.map((i) => i.code)).toEqual([
      "AMBIGUOUS_LAYER_ORDERING"
    ]);

    // Duplicate sourceOrder -> ambiguous.
    const duplicateSourceOrder = derivePreCutoverCostLayers({
      itemId: "part-1",
      costingMethod: "FIFO",
      layers: [
        preLayer({ id: "a", quantity: 5, cost: 40, sourceOrder: 1 }),
        preLayer({ id: "b", quantity: 5, cost: 60, sourceOrder: 1 })
      ],
      children: [],
      reliefs: [],
      fallbackUnitCost: 10
    });
    expect(duplicateSourceOrder.issues.map((i) => i.code)).toEqual([
      "AMBIGUOUS_LAYER_ORDERING"
    ]);

    // Distinct serials on the same timestamp are unambiguous via specific identification.
    const distinctSerials = derivePreCutoverCostLayers({
      itemId: "serial-1",
      costingMethod: "FIFO",
      layers: [
        preLayer({
          id: "s1",
          itemId: "serial-1",
          trackedEntityId: "sn-1",
          quantity: 1,
          cost: 100,
          createdAt: "2026-11-30T10:00:00.000000Z",
          entryNumber: 1
        }),
        preLayer({
          id: "s2",
          itemId: "serial-1",
          trackedEntityId: "sn-2",
          quantity: 1,
          cost: 250,
          createdAt: "2026-11-30T10:00:00.000000Z",
          entryNumber: 2
        })
      ],
      children: [],
      reliefs: [],
      fallbackUnitCost: 100
    });
    expect(distinctSerials.issues).toEqual([]);
    expect(distinctSerials.totalExtendedCost).toBe(350);
  });

  it("replays pre-cutover child invoice adjustments chronologically without over-consuming later write-ups", () => {
    // Receive 5 @ $8 ($40), ship 2 (3 left), then invoice adds +$6 on the 3 remaining units (+$2/unit),
    // then ship 1 more before cutover -> 2 units remain: $16 base + $4 child = $20!
    const derived = derivePreCutoverCostLayers({
      itemId: "part-1",
      costingMethod: "FIFO",
      layers: [
        preLayer({
          id: "l1",
          quantity: 5,
          cost: 40,
          postingDate: "2026-11-20",
          createdAt: "2026-11-20T10:00:00.000000Z",
          entryNumber: 1
        })
      ],
      children: [
        {
          id: "c1",
          appliesToCostLedgerId: "l1",
          itemId: "part-1",
          projectId: null,
          postingDate: "2026-11-25",
          createdAt: "2026-11-25T10:00:00.000000Z",
          entryNumber: 3,
          quantity: 3,
          cost: 6
        }
      ],
      reliefs: [
        {
          id: "r1",
          itemId: "part-1",
          projectId: null,
          postingDate: "2026-11-22",
          createdAt: "2026-11-22T10:00:00.000000Z",
          entryNumber: 2,
          quantity: 2,
          trackedEntityIds: []
        },
        {
          id: "r2",
          itemId: "part-1",
          projectId: null,
          postingDate: "2026-11-28",
          createdAt: "2026-11-28T10:00:00.000000Z",
          entryNumber: 4,
          quantity: 1,
          trackedEntityIds: []
        }
      ],
      fallbackUnitCost: 8
    });
    expect(derived.issues).toEqual([]);
    expect(derived.totalQuantity).toBe(2);
    expect(derived.totalExtendedCost).toBe(20);
    expect(derived.layers[0]).toMatchObject({
      sourceLayerId: "l1",
      quantity: 2,
      cost: 16,
      extendedCost: 20
    });
    expect(derived.layers[0]!.children).toEqual([
      expect.objectContaining({
        sourceChildId: "c1",
        quantity: 2,
        cost: 4
      })
    ]);
  });

  it("supports chronological child adjustment attachment during recostOutbound replay", () => {
    const result = recostOutbound(
      [
        {
          layer: {
            id: "open-1",
            itemId: "part-1",
            postingDate: "2026-11-30",
            quantity: 5,
            cost: 40,
            remainingQuantity: 5,
            trackedEntityId: null,
            children: []
          }
        },
        {
          outbound: {
            costLedgerId: "ship-before-inv",
            itemId: "part-1",
            quantity: 2,
            cost: 16,
            trackedEntityIds: []
          }
        },
        {
          child: {
            parentLayerId: "open-1",
            itemId: "part-1",
            child: {
              id: "post-inv-adj",
              quantity: 3,
              cost: 6,
              remainingQuantity: 3
            }
          }
        },
        {
          outbound: {
            costLedgerId: "ship-after-inv",
            itemId: "part-1",
            quantity: 2,
            cost: 16,
            trackedEntityIds: []
          }
        }
      ],
      new Map([["part-1", "FIFO"]]),
      new Map([["part-1", 8]])
    );
    expect(result.movements).toEqual([
      { costLedgerId: "ship-before-inv", newCost: 16, delta: 0 },
      { costLedgerId: "ship-after-inv", newCost: 20, delta: 4 }
    ]);
    expect(result.remainingById.get("open-1")).toBe(1);
    expect(result.remainingById.get("post-inv-adj")).toBe(1);
  });

  it("enforces overrides, imported layer requirements, independent location reconciliation, and confirmation totals", () => {
    const derived = derivePreCutoverCostLayers({
      itemId: "part-1",
      itemLabel: "PART-1",
      costingMethod: "FIFO",
      layers: [
        preLayer({
          id: "l1",
          quantity: 5,
          cost: 40,
          createdAt: "2026-11-29T10:00:00.000000Z"
        }),
        preLayer({
          id: "l2",
          quantity: 5,
          cost: 60,
          createdAt: "2026-11-30T10:00:00.000000Z"
        })
      ],
      children: [],
      reliefs: [],
      fallbackUnitCost: 10
    });
    const baseInput = {
      preservePreCutoverLayers: true,
      inventoryItems: [
        {
          itemId: "part-1",
          readableId: "PART-1",
          name: "Part 1",
          costingMethod: "FIFO",
          itemTrackingType: "Inventory",
          quantity: 10,
          unitCost: 10,
          value: 100,
          costOverridden: false,
          inventoryAccountId: "acct-inv"
        }
      ],
      valuationAccounts: [{ accountId: "acct-inv", value: 100 }],
      stripeOnHand: [{ itemId: "part-1", projectId: null, quantity: 10 }],
      locationOnHand: [
        { itemId: "part-1", locationId: "loc-1", projectId: null, quantity: 6 },
        { itemId: "part-1", locationId: "loc-2", projectId: null, quantity: 4 }
      ],
      trackedEntityOnHand: [],
      derivedByItem: new Map([["part-1", derived]])
    };

    const clean = planPreservedInventoryCutover(baseInput);
    expect(clean.issues).toEqual([]);
    expect(clean.preservedLayers).toHaveLength(2);
    expect(clean.summary.preservedTotalValue).toBe(100);

    // Manual override contradicts preservePreCutoverLayers: true.
    const overridden = planPreservedInventoryCutover({
      ...baseInput,
      inventoryItems: [
        {
          ...baseInput.inventoryItems[0]!,
          unitCost: 7,
          value: 70,
          costOverridden: true
        }
      ],
      valuationAccounts: [{ accountId: "acct-inv", value: 70 }],
      overriddenItemIds: new Set(["part-1"])
    });
    expect(overridden.issues.map((i) => i.code)).toContain(
      "CONTRADICTORY_ITEM_COST_OVERRIDE"
    );
    expect(formatPreservedInventoryIssues(overridden.issues)).toContain(
      "PART-1"
    );

    // Imported historical layers require preservePreCutoverLayers: true.
    const importedWithoutPreserve = planPreservedInventoryCutover({
      ...baseInput,
      preservePreCutoverLayers: false,
      importedOpeningLayerItemIds: new Set(["part-1"])
    });
    expect(importedWithoutPreserve.issues.map((i) => i.code)).toEqual([
      "PRESERVATION_REQUIRED_FOR_IMPORTED_LAYERS"
    ]);

    // Physical locations netting +15 and -5 to +10 must be rejected independently.
    const negativeLocation = planPreservedInventoryCutover({
      ...baseInput,
      locationOnHand: [
        {
          itemId: "part-1",
          locationId: "loc-1",
          projectId: null,
          quantity: 15
        },
        { itemId: "part-1", locationId: "loc-2", projectId: null, quantity: -5 }
      ]
    });
    expect(negativeLocation.issues.map((i) => i.code)).toContain(
      "NEGATIVE_LOCATION_STOCK"
    );

    // Confirmation binding verifies both total and per-account inventory totals.
    expect(
      validateExpectedInventoryConfirmation({
        preservePreCutoverLayers: true,
        actualTotal: 100,
        actualAccounts: [{ accountId: "acct-inv", value: 100 }],
        expectedInventoryTotal: 100,
        expectedInventoryByAccount: { "acct-inv": 100 }
      })
    ).toBeNull();
    expect(
      validateExpectedInventoryConfirmation({
        preservePreCutoverLayers: true,
        actualTotal: 120,
        actualAccounts: [{ accountId: "acct-inv", value: 120 }],
        expectedInventoryTotal: 100
      })
    ).toContain("preservePreCutoverLayers=true");
    expect(
      validateExpectedInventoryConfirmation({
        preservePreCutoverLayers: true,
        actualTotal: 100,
        actualAccounts: [{ accountId: "acct-inv", value: 100 }],
        expectedInventoryByAccount: { "acct-inv": 90, "acct-fg": 10 }
      })
    ).toContain("acct-inv");
  });
});

describe("historical GL zero-net handover planners", () => {
  it("emits zero lines for non-control accounts and zero-net reclass + open items for controls and banks", () => {
    const bankOpenItems = buildBankOpeningOpenItems({
      companyId: "co-1",
      bankAccountId: "bnk-1",
      glAccountId: CASH,
      glAccountClass: "Asset",
      currencyCode: "USD",
      baseCurrencyCode: "USD",
      cutoverDate: "2026-10-01",
      openingStatementDate: "2026-09-30",
      openingStatementBalance: 100000,
      glBookBalance: 97000,
      unclearedItems: [
        {
          id: "cbi-1",
          companyId: "co-1",
          bankAccountId: "bnk-1",
          glAccountId: CASH,
          glAccountClass: "Asset",
          currencyCode: "USD",
          transactionDate: "2026-09-28",
          amount: -4000,
          checkNumber: "4001",
          description: "Steel Vendor"
        },
        {
          id: "cbi-2",
          companyId: "co-1",
          bankAccountId: "bnk-1",
          glAccountId: CASH,
          glAccountClass: "Asset",
          currencyCode: "USD",
          transactionDate: "2026-09-29",
          amount: -1000,
          checkNumber: "4002",
          description: "Tooling Co"
        },
        {
          id: "cbi-3",
          companyId: "co-1",
          bankAccountId: "bnk-1",
          glAccountId: CASH,
          glAccountClass: "Asset",
          currencyCode: "USD",
          transactionDate: "2026-09-30",
          amount: 2000,
          reference: "DEP-99",
          description: "Customer Deposit"
        }
      ]
    });

    const items: OpenItem[] = [receivable("inv-1", 100, 40), ...bankOpenItems];
    const historicalEnding: HistoricalAccountBalance[] = [
      { accountId: AR, accountClass: "Asset", balance: 60 },
      { accountId: CASH, accountClass: "Asset", balance: 97000 },
      { accountId: EQUITY, accountClass: "Equity", balance: 97060 }
    ];
    const controlSet = new Set([AR, CASH]);

    const lines = buildHistoricalHandoverLines({
      items,
      historicalEnding,
      controlAccountIds: controlSet,
      clearing: CLEARING_ACCOUNT
    });

    // Non-control equity emits zero delta (no double-counting).
    expect(lines.filter((line) => line.accountId === EQUITY)).toEqual([]);

    // AR nets to zero on the handover journal (-60 reclass + 100 - 40 open item = 0).
    const arLines = lines.filter((line) => line.accountId === AR);
    expect(arLines.map((line) => [line.description, line.amount])).toEqual([
      [HISTORICAL_RECLASS_DESCRIPTION, -60],
      ["Accounts Receivable", 100],
      ["Accounts Receivable (settled before cutover)", -40]
    ]);
    expect(arLines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);

    // Cash bank account nets to zero on the handover journal (-97k reclass + 100k - 4k - 1k + 2k = 0).
    const cashLines = lines.filter((line) => line.accountId === CASH);
    expect(cashLines).toHaveLength(5);
    expect(cashLines[0]).toMatchObject({
      description: HISTORICAL_RECLASS_DESCRIPTION,
      amount: -97000,
      documentId: null
    });
    expect(cashLines[1]).toMatchObject({
      description: OPENING_STATEMENT_BALANCE_DESCRIPTION,
      amount: 100000,
      documentLineReference: "bank-opening-statement:bnk-1"
    });
    expect(cashLines.reduce((sum, line) => sum + line.amount, 0)).toBe(0);

    // Migration Clearing nets to exactly zero.
    const clearingNet = lines
      .filter((line) => line.accountId === CLEARING)
      .reduce((sum, line) => sum + line.amount, 0);
    expect(clearingNet).toBe(0);
    expect(imbalance(lines)).toBeCloseTo(0, 6);

    const clearing = historicalMigrationClearingByAccount(
      items,
      historicalEnding,
      controlSet
    );
    expect(clearing.total).toBe(0);
    expect(clearing.historicalTrialBalanceImbalance).toBe(0);
    expect(clearing.rows).toEqual([
      { accountId: AR, trialBalance: 60, carbon: 60, difference: 0 },
      { accountId: CASH, trialBalance: 97000, carbon: 97000, difference: 0 }
    ]);
  });

  it("validates expectedTrialBalance assertions at settlement precision and catches one-cent misses", () => {
    const historicalEnding: HistoricalAccountBalance[] = [
      { accountId: AR, accountClass: "Asset", balance: 100.01 },
      { accountId: EQUITY, accountClass: "Equity", balance: 100.01 }
    ];
    const matching = historicalEndingToTrialBalanceLines(historicalEnding);
    expect(
      validateHistoricalTrialBalanceAssertion(historicalEnding, matching, 2)
    ).toEqual([]);

    const offByOneCent: TrialBalanceLine[] = [
      { accountId: AR, accountClass: "Asset", debit: 100.0, credit: 0 },
      { accountId: EQUITY, accountClass: "Equity", debit: 0, credit: 100.0 }
    ];
    expect(
      validateHistoricalTrialBalanceAssertion(historicalEnding, offByOneCent, 2)
    ).toEqual([
      {
        accountId: AR,
        historicalDebit: 100.01,
        expectedDebit: 100,
        difference: 0.01
      },
      {
        accountId: EQUITY,
        historicalDebit: -100.01,
        expectedDebit: -100,
        difference: -0.01
      }
    ]);
  });

  it("detects physical fiscal year-end closing journals for both Jan and Apr fiscal starts without false positives on balance-sheet anchors", () => {
    const incomeBalanceByAccountId = new Map<
      string,
      "Balance Sheet" | "Income Statement" | null
    >([
      [CASH, "Balance Sheet"],
      [EQUITY, "Balance Sheet"],
      ["acct-rev", "Income Statement"],
      ["acct-exp", "Income Statement"]
    ]);

    expect(isFiscalYearEndDate("2024-12-31", 1)).toBe(true);
    expect(isFiscalYearEndDate("2024-11-30", 1)).toBe(false);
    expect(isFiscalYearEndDate("2025-03-31", 4)).toBe(true);
    expect(isFiscalYearEndDate("2024-02-29", 3)).toBe(true);

    const warnings = detectFiscalYearEndCloseWarnings({
      retainedEarningsAccountId: EQUITY,
      fiscalStartMonth: 1,
      incomeBalanceByAccountId,
      journals: [
        // Anchor on Dec 31 touching only Balance Sheet accounts -> NO warning
        {
          externalId: "anchor-2023",
          postingDate: "2023-12-31",
          lines: [
            { accountId: CASH, debit: 50000, credit: 0 },
            { accountId: EQUITY, debit: 0, credit: 50000 }
          ]
        },
        // Physical year-end closing journal hitting Retained Earnings + Revenue -> WARN
        {
          externalId: "ye-close-2024",
          postingDate: "2024-12-31",
          lines: [
            { accountId: "acct-rev", debit: 120000, credit: 0 },
            { accountId: "acct-exp", debit: 0, credit: 90000 },
            { accountId: EQUITY, debit: 0, credit: 30000 }
          ]
        },
        // Mid-year retained earnings adjustment -> NO warning
        {
          externalId: "midyear-adj",
          postingDate: "2024-06-30",
          lines: [
            { accountId: "acct-exp", debit: 1000, credit: 0 },
            { accountId: EQUITY, debit: 0, credit: 1000 }
          ]
        }
      ]
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      code: "FiscalYearEndClosingJournalDetected",
      externalId: "ye-close-2024",
      postingDate: "2024-12-31"
    });

    expect(countMonthlyPeriodsBetween("2023-12-31", "2026-09-30")).toBe(34);
    expect(countMonthlyPeriodsBetween("2024-01-31", "2026-09-30")).toBe(33);
    expect(countMonthlyPeriodsBetween("2026-10-01", "2026-09-30")).toBe(0);
  });
});
