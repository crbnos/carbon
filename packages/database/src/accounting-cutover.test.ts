// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyCarbonToTrialBalance,
  buildBankOpeningOpenItems,
  buildHistoricalHandoverLines,
  buildOpeningJournalLines,
  dayBeforeCutover,
  HISTORICAL_RECLASS_DESCRIPTION,
  type HistoricalAccountBalance,
  historicalMigrationClearingByAccount,
  isIgnorableOpenItem,
  MIGRATION_CLEARING_DESCRIPTION,
  type MigrationClearingAccount,
  migrationClearingByAccount,
  migrationReconciliationBlockers,
  OPENING_STATEMENT_BALANCE_DESCRIPTION,
  type OpenItem,
  type OpeningJournalLine,
  planInventoryReset,
  planPreservedInventoryCutover,
  type RecostEvent,
  type RecostLayer,
  recostOutbound,
  splitOpeningLayersByStripe,
  type TrialBalanceLine,
  unitCostAtCutover,
  validateBankOpeningTieOut,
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

describe("buildHistoricalHandoverLines & historicalMigrationClearingByAccount", () => {
  const historicalEnding: HistoricalAccountBalance[] = [
    { accountId: CASH, accountClass: "Asset", balance: 500 },
    { accountId: AR, accountClass: "Asset", balance: 1000 },
    { accountId: AP, accountClass: "Liability", balance: 600 },
    { accountId: EQUITY, accountClass: "Equity", balance: 900 }
  ];

  const openItems: OpenItem[] = [
    receivable("inv-1", 1200, 200),
    {
      openItemType: "Payable",
      accountId: AP,
      accountClass: "Liability",
      amount: 600,
      originalAmount: 600,
      settledBeforeCutover: 0,
      documentType: "Invoice",
      documentId: "pi-1",
      documentLineReference: null,
      description: "Accounts Payable"
    }
  ];

  it("emits zero lines for non-control accounts and a zero-net handover for control accounts", () => {
    const controlIds = new Set([AR, AP]);
    const clearing = historicalMigrationClearingByAccount(
      openItems,
      historicalEnding,
      controlIds
    );
    expect(clearing.total).toBe(0);
    expect(clearing.historicalTrialBalanceImbalance).toBe(0);
    expect(clearing.rows).toEqual([
      { accountId: AR, trialBalance: 1000, carbon: 1000, difference: 0 },
      { accountId: AP, trialBalance: -600, carbon: -600, difference: 0 }
    ]);

    const lines = buildHistoricalHandoverLines({
      items: openItems,
      historicalEnding,
      controlAccountIds: controlIds,
      clearing: CLEARING_ACCOUNT
    });

    // Non-control accounts (Cash, Equity) already carry exact D-1 balances in Historical GL
    expect(
      lines.some((l) => l.accountId === CASH || l.accountId === EQUITY)
    ).toBe(false);
    // Journal balances to $0.00
    expect(imbalance(lines)).toBe(0);
    // AR & AP net to zero in the handover JE while carrying the document-keyed items
    expect(
      lines.filter((l) => l.accountId === AR).reduce((s, l) => s + l.amount, 0)
    ).toBe(0);
    expect(
      lines.filter((l) => l.accountId === AP).reduce((s, l) => s + l.amount, 0)
    ).toBe(0);
    // Migration Clearing nets to zero
    expect(
      lines
        .filter((l) => l.accountId === CLEARING)
        .reduce((s, l) => s + l.amount, 0)
    ).toBe(0);
    expect(
      lines.filter((l) => l.description === HISTORICAL_RECLASS_DESCRIPTION)
    ).toHaveLength(2);
  });

  // Understated receivables and payables can cancel on Migration Clearing.
  const understated = (amount: number) =>
    openItems.map((item) => ({
      ...item,
      amount: item.amount - amount,
      originalAmount: item.originalAmount - amount
    }));

  it.each([
    [
      "history does not balance",
      historicalEnding.filter((row) => row.accountId !== CASH),
      openItems
    ],
    [
      "history carries a balance in Migration Clearing",
      [
        ...historicalEnding,
        { accountId: CASH, accountClass: "Asset", balance: 1 },
        { accountId: CLEARING, accountClass: "Equity", balance: 1 }
      ],
      openItems
    ],
    ["control differences offset", historicalEnding, understated(10)],
    [
      "control differences offset by one cent",
      historicalEnding,
      understated(0.01)
    ]
  ] as const)("refuses handover when %s", (_, history, items) => {
    expect(() =>
      buildHistoricalHandoverLines({
        items,
        historicalEnding: history,
        controlAccountIds: new Set([AR, AP]),
        clearing: CLEARING_ACCOUNT
      })
    ).toThrow();
  });

  it("reports a one-cent difference from the expected trial balance", () => {
    expect(
      validateHistoricalTrialBalanceAssertion(
        [{ accountId: CASH, accountClass: "Asset", balance: 500 }],
        [{ accountId: CASH, accountClass: "Asset", debit: 500.01, credit: 0 }]
      )
    ).toEqual([
      {
        accountId: CASH,
        historicalDebit: 500,
        expectedDebit: 500.01,
        difference: -0.01
      }
    ]);
  });

  it("detects mismatches against an optional expected trial balance assertion", () => {
    const mismatches = validateHistoricalTrialBalanceAssertion(
      historicalEnding,
      [
        { accountId: CASH, accountClass: "Asset", debit: 500, credit: 0 },
        { accountId: AR, accountClass: "Asset", debit: 1050, credit: 0 },
        { accountId: AP, accountClass: "Liability", debit: 0, credit: 600 },
        { accountId: EQUITY, accountClass: "Equity", debit: 0, credit: 950 }
      ]
    );
    expect(mismatches).toEqual([
      {
        accountId: AR,
        historicalDebit: 1000,
        expectedDebit: 1050,
        difference: -50
      },
      {
        accountId: EQUITY,
        historicalDebit: -900,
        expectedDebit: -950,
        difference: 50
      }
    ]);
  });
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
});

describe("planPreservedInventoryCutover", () => {
  const sameDayLayers = ["z", "a"].map((id, index) => ({
    id,
    itemId: "part",
    projectId: null,
    trackedEntityId: null,
    postingDate: "2026-05-01",
    quantity: 1,
    cost: index === 0 ? 10 : 50
  }));

  it.each([
    { onHandAtCutover: [] },
    { onHandAtCutover: [{ itemId: "part", quantity: 0 }] }
  ])(
    "flags open layers with no stock in $onHandAtCutover",
    ({ onHandAtCutover }) => {
      const plan = planPreservedInventoryCutover({
        onHandAtCutover,
        existingLayersBeforeCutover: sameDayLayers,
        overrideUnitCostByItem: new Map(),
        fallbackUnitCostByItem: new Map()
      });
      expect(plan.mismatches).toEqual([
        {
          itemId: "part",
          preservedQuantity: 2,
          onHandQuantity: 0,
          quantityDifference: 2
        }
      ]);
    }
  );

  it.each([
    ["FIFO", 2, 17],
    ["LIFO", 1, 50]
  ] as const)(
    "relieves same-day layers in ledger order for %s",
    (method, quantity, expected) => {
      // An older $7 receipt precedes the two $10 and $50 receipts posted in that order.
      const plan = planPreservedInventoryCutover({
        onHandAtCutover: [{ itemId: "part", quantity: 3 }],
        existingLayersBeforeCutover: [
          ...sameDayLayers,
          {
            ...sameDayLayers[0]!,
            id: "previous",
            postingDate: "2026-04-30",
            cost: 7
          }
        ],
        overrideUnitCostByItem: new Map(),
        fallbackUnitCostByItem: new Map()
      });
      const recosted = recostOutbound(
        [
          ...plan.preservedLayers.map((layer) => ({
            layer: { ...layer, remainingQuantity: layer.quantity, children: [] }
          })),
          {
            outbound: {
              costLedgerId: "out",
              itemId: "part",
              quantity,
              cost: 0,
              trackedEntityIds: []
            }
          }
        ],
        new Map([["part", method]]),
        new Map([["part", 0]])
      );
      expect(recosted.movements).toEqual([
        { costLedgerId: "out", newCost: expected, delta: expected }
      ]);
    }
  );

  it("preserves FIFO and serial layers for recostOutbound while collapsing items with explicit cost overrides", () => {
    const plan = planPreservedInventoryCutover({
      onHandAtCutover: [
        { itemId: "item-fifo", quantity: 30 },
        { itemId: "item-serial", quantity: 2 },
        { itemId: "item-override", quantity: 10 }
      ],
      existingLayersBeforeCutover: [
        {
          id: "l-may",
          itemId: "item-fifo",
          projectId: null,
          trackedEntityId: null,
          postingDate: "2026-05-01",
          quantity: 10,
          cost: 100
        },
        {
          id: "l-jul",
          itemId: "item-fifo",
          projectId: null,
          trackedEntityId: null,
          postingDate: "2026-07-01",
          quantity: 10,
          cost: 120
        },
        {
          id: "l-sep",
          itemId: "item-fifo",
          projectId: null,
          trackedEntityId: null,
          postingDate: "2026-09-01",
          quantity: 10,
          cost: 150
        },
        {
          id: "l-sn1",
          itemId: "item-serial",
          projectId: null,
          trackedEntityId: "sn-1",
          postingDate: "2026-08-01",
          quantity: 1,
          cost: 410
        },
        {
          id: "l-sn2",
          itemId: "item-serial",
          projectId: null,
          trackedEntityId: "sn-2",
          postingDate: "2026-08-15",
          quantity: 1,
          cost: 490
        },
        {
          id: "l-old",
          itemId: "item-override",
          projectId: null,
          trackedEntityId: null,
          postingDate: "2026-06-01",
          quantity: 10,
          cost: 200
        }
      ],
      overrideUnitCostByItem: new Map([["item-override", 25]]),
      fallbackUnitCostByItem: new Map()
    });

    expect(plan.mismatches).toEqual([]);
    expect(plan.preservedLayers.map((l) => l.id)).toEqual([
      "l-may",
      "l-jul",
      "l-sep",
      "l-sn1",
      "l-sn2"
    ]);
    expect(plan.resetLayers).toEqual([
      { itemId: "item-override", quantity: 10, cost: 250 }
    ]);
    expect(plan.valuationByItem.get("item-fifo")).toBe(370);
    expect(plan.valuationByItem.get("item-serial")).toBe(900);
    expect(plan.valuationByItem.get("item-override")).toBe(250);

    // Feed preserved layers directly into recostOutbound:
    // Shipping 12 FIFO units consumes 10 @ $10 + 2 @ $12 = $124 (not blended $148)
    // Shipping serial sn-2 relieves its exact $490 unit cost
    const recostEvents: RecostEvent[] = [
      ...plan.preservedLayers.map((layer): RecostEvent => ({
        layer: {
          id: layer.id,
          itemId: layer.itemId,
          quantity: layer.quantity,
          remainingQuantity: layer.quantity,
          cost: layer.cost,
          trackedEntityId: layer.trackedEntityId,
          children: []
        } satisfies RecostLayer
      })),
      {
        outbound: {
          costLedgerId: "out-fifo",
          itemId: "item-fifo",
          quantity: 12,
          cost: 0,
          trackedEntityIds: []
        }
      },
      {
        outbound: {
          costLedgerId: "out-sn2",
          itemId: "item-serial",
          quantity: 1,
          cost: 0,
          trackedEntityIds: ["sn-2"]
        }
      }
    ];

    const recosted = recostOutbound(
      recostEvents,
      new Map([
        ["item-fifo", "FIFO"],
        ["item-serial", "FIFO"]
      ]),
      new Map([
        ["item-fifo", 0],
        ["item-serial", 0]
      ])
    );
    expect(recosted.movements).toEqual([
      { costLedgerId: "out-fifo", newCost: 124, delta: 124 },
      { costLedgerId: "out-sn2", newCost: 490, delta: 490 }
    ]);
    expect(recosted.remainingById.get("l-may")).toBe(0);
    expect(recosted.remainingById.get("l-jul")).toBe(8);
    expect(recosted.remainingById.get("l-sn1")).toBe(1);
    expect(recosted.remainingById.get("l-sn2")).toBe(0);
  });

  it("reports quantity mismatches when preserved pre-cutover layers disagree with on-hand stock", () => {
    const plan = planPreservedInventoryCutover({
      onHandAtCutover: [{ itemId: "item-a", quantity: 10 }],
      existingLayersBeforeCutover: [
        {
          id: "l-1",
          itemId: "item-a",
          projectId: null,
          trackedEntityId: null,
          postingDate: "2026-08-01",
          quantity: 7,
          cost: 70
        }
      ],
      overrideUnitCostByItem: new Map(),
      fallbackUnitCostByItem: new Map()
    });
    expect(plan.mismatches).toEqual([
      {
        itemId: "item-a",
        preservedQuantity: 7,
        onHandQuantity: 10,
        quantityDifference: -3
      }
    ]);
  });
});
