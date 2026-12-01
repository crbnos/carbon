// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyCarbonToTrialBalance,
  buildOpeningJournalLines,
  dayBeforeCutover,
  isIgnorableOpenItem,
  isMigrationClearingZero,
  MIGRATION_CLEARING_DESCRIPTION,
  type MigrationClearingAccount,
  migrationClearingByAccount,
  migrationReconciliationBlockers,
  type OpenItem,
  type OpeningJournalLine,
  planInventoryReset,
  type RecostEvent,
  type RecostLayer,
  recostOutbound,
  splitOpeningLayersByStripe,
  type LayerBeforeCutover,
  type TrialBalanceLine,
  unitCostAtCutover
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
  it("balances, and ties Migration Clearing to zero, when the trial balance matches the open invoices", () => {
    const items = [receivable("inv-1", 100), receivable("inv-2", 50)];
    const trialBalance: TrialBalanceLine[] = [
      { accountId: AR, accountClass: "Asset", debit: 150, credit: 0 },
      { accountId: CASH, accountClass: "Asset", debit: 25, credit: 0 },
      { accountId: EQUITY, accountClass: "Equity", debit: 0, credit: 175 }
    ];

    const lines = buildOpeningJournalLines(
      items,
      trialBalance,
      controls,
      CLEARING_ACCOUNT
    );

    expect(imbalance(lines)).toBeCloseTo(0, 6);
    expect(migrationClearingByAccount(items, trialBalance, controls)).toEqual({
      rows: [{ accountId: AR, trialBalance: 150, carbon: 150, difference: 0 }],
      total: 0
    });
  });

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

  it("shows a 5.00 difference on the receivables row when the trial balance says 5.00 more", () => {
    const items = [receivable("inv-1", 100)];
    const trialBalance: TrialBalanceLine[] = [
      { accountId: AR, accountClass: "Asset", debit: 105, credit: 0 },
      { accountId: EQUITY, accountClass: "Equity", debit: 0, credit: 105 }
    ];

    const clearing = migrationClearingByAccount(items, trialBalance, controls);

    expect(clearing.rows).toEqual([
      { accountId: AR, trialBalance: 105, carbon: 100, difference: 5 }
    ]);
    expect(clearing.total).toBe(5);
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

  it("signs a payable, accumulated depreciation and their clearing lines by each account's class", () => {
    const items: OpenItem[] = [
      receivable("inv-1", 100),
      {
        openItemType: "Payable",
        accountId: AP,
        accountClass: "Liability",
        amount: 70,
        originalAmount: 70,
        settledBeforeCutover: 0,
        documentType: "Invoice",
        documentId: "pinv-1",
        documentLineReference: null,
        description: "Accounts Payable"
      },
      {
        // A credit balance on an asset-class contra account.
        openItemType: "Accumulated Depreciation",
        accountId: ACCUMULATED_DEPRECIATION,
        accountClass: "Asset",
        amount: -30,
        originalAmount: -30,
        settledBeforeCutover: 0,
        documentType: null,
        documentId: null,
        documentLineReference: null,
        description: "Accumulated Depreciation"
      }
    ];
    const lines = buildOpeningJournalLines(
      items,
      [],
      new Set([AR, AP, ACCUMULATED_DEPRECIATION]),
      CLEARING_ACCOUNT
    );

    const clearing = (accountId: string) =>
      lines.find(
        (line) =>
          line.accountId === CLEARING &&
          line.documentLineReference === accountId
      )?.amount;
    // Receivables debit 100: Migration Clearing credit 100 (+100 on equity).
    expect(clearing(AR)).toBe(100);
    // Payables credit 70: Migration Clearing debit 70 (−70 on equity).
    expect(clearing(AP)).toBe(-70);
    // Accumulated depreciation credit 30: Migration Clearing debit 30.
    expect(clearing(ACCUMULATED_DEPRECIATION)).toBe(-30);
    expect(imbalance(lines)).toBeCloseTo(0, 6);
    expect(migrationClearingByAccount(items, [], new Set([AR, AP])).total).toBe(
      0
    );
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

  it("keeps an invoice Carbon settles on or after the cutover", () => {
    expect(
      isIgnorableOpenItem(receivable("inv-1", 100), new Set(["inv-1"]))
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
  const ship = (id: string, quantity: number, cost: number): RecostEvent => ({
    outbound: {
      costLedgerId: id,
      itemId: "item-a",
      quantity,
      cost,
      trackedEntityIds: []
    }
  });
  const fifo = new Map([["item-a", "FIFO" as const]]);

  it("relieves the opening layer first, then the next inbound layer", () => {
    const result = recostOutbound(
      [layer("opening", 2, 20), layer("receipt", 5, 75), ship("ship-1", 3, 33)],
      fifo,
      new Map([["item-a", 0]])
    );

    // 2 × 10 from the opening layer + 1 × 15 from the receipt.
    expect(result.movements).toEqual([
      { costLedgerId: "ship-1", newCost: 35, delta: 2 }
    ]);
    expect(result.remainingById.get("opening")).toBe(0);
    expect(result.remainingById.get("receipt")).toBe(4);
  });

  it("never takes a layer posted after the movement", () => {
    const result = recostOutbound(
      [layer("opening", 2, 20), ship("ship-1", 3, 30), layer("receipt", 5, 75)],
      fifo,
      new Map([["item-a", 11]])
    );

    // 2 × 10 from the opening layer + 1 × 11 at the fallback: the receipt
    // posted after the shipment was not in stock for it.
    expect(result.movements).toEqual([
      { costLedgerId: "ship-1", newCost: 31, delta: 1 }
    ]);
    expect(result.remainingById.get("receipt")).toBe(5);
  });

  it("relieves stock put back on an earlier date before a newer layer", () => {
    const dated = (event: RecostEvent, postingDate: string): RecostEvent => ({
      ...event,
      postingDate
    });
    const result = recostOutbound(
      [
        dated(layer("receipt-8", 5, 40), "2026-11-02"),
        ship("return", 5, 40),
        dated(layer("receipt-12", 5, 60), "2026-11-05"),
        // The return's void, posted now on the return's date.
        dated(layer("return-void", 5, 40), "2026-11-02"),
        ship("ship-1", 5, 60)
      ],
      fifo,
      new Map([["item-a", 0]])
    );

    // calculateCOGS orders layers by posting date: the five at 8 go first.
    expect(result.movements).toEqual([
      { costLedgerId: "return", newCost: 40, delta: 0 },
      { costLedgerId: "ship-1", newCost: 40, delta: -20 }
    ]);
    expect(result.remainingById.get("receipt-12")).toBe(5);
    expect(result.remainingById.get("return-void")).toBe(0);
  });

  it("takes the newest layer first for a LIFO item", () => {
    const result = recostOutbound(
      [layer("opening", 2, 20), layer("receipt", 5, 75), ship("ship-1", 3, 30)],
      new Map([["item-a", "LIFO" as const]]),
      new Map([["item-a", 0]])
    );

    expect(result.movements).toEqual([
      { costLedgerId: "ship-1", newCost: 45, delta: 15 }
    ]);
    expect(result.remainingById.get("opening")).toBe(2);
    expect(result.remainingById.get("receipt")).toBe(2);
  });

  it("costs a layer's units with its invoice write-up, replayed from its full quantity", () => {
    // 5 at 15 after the cutover, written up by 1 on each of its 5 units.
    const result = recostOutbound(
      [
        layer("receipt", 5, 75, [
          { id: "write-up", quantity: 5, cost: 5, remainingQuantity: 5 }
        ]),
        ship("ship-1", 2, 30),
        ship("ship-2", 2, 30)
      ],
      fifo,
      new Map([["item-a", 0]])
    );

    expect(result.movements).toEqual([
      { costLedgerId: "ship-1", newCost: 32, delta: 2 },
      { costLedgerId: "ship-2", newCost: 32, delta: 2 }
    ]);
    expect(result.remainingById.get("receipt")).toBe(1);
    expect(result.remainingById.get("write-up")).toBe(1);
  });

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

  it("moves a re-costed transfer's new cost onto the layer it opened in the other stripe", () => {
    // Pool "item-a" is common stock, "item-a:p1" a project stripe.
    const result = recostOutbound(
      [
        layer("opening", 2, 20),
        layer("receipt", 5, 75),
        ship("transfer-out", 3, 30),
        {
          layer: {
            id: "transfer-in",
            itemId: "item-a:p1",
            quantity: 3,
            cost: 30,
            remainingQuantity: 3,
            trackedEntityId: null,
            children: []
          },
          costOf: "transfer-out"
        },
        {
          outbound: {
            costLedgerId: "issue",
            itemId: "item-a:p1",
            quantity: 1,
            cost: 10,
            trackedEntityIds: []
          }
        }
      ],
      new Map([
        ["item-a", "FIFO" as const],
        ["item-a:p1", "FIFO" as const]
      ]),
      new Map([
        ["item-a", 0],
        ["item-a:p1", 0]
      ])
    );

    // 2 × 10 + 1 × 15 leaves common stock; the stripe's layer holds 35 for
    // 3 units, and an issue from the stripe takes one of them.
    expect(result.movements).toEqual([
      { costLedgerId: "transfer-out", newCost: 35, delta: 5 },
      { costLedgerId: "issue", newCost: 11.66667, delta: 1.66667 }
    ]);
    expect(result.layerCostById).toEqual(new Map([["transfer-in", 35]]));
    expect(result.remainingById.get("transfer-in")).toBe(2);
    expect(result.remainingById.get("receipt")).toBe(4);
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

  it("keeps an item with no project stock as one common layer", () => {
    expect(
      splitOpeningLayersByStripe(
        [{ itemId: "item-a", quantity: 4, cost: 10 }],
        [{ itemId: "item-b", projectId: "p1", quantity: 2 }]
      )
    ).toEqual([{ itemId: "item-a", projectId: null, quantity: 4, cost: 10 }]);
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
  const row = (
    quantity: number,
    cost: number,
    postingDate: string
  ): LayerBeforeCutover => ({
    quantity,
    cost,
    postingDate,
    projectId: null,
    trackedEntityId: null
  });
  // Oldest first: 4 at 10, then 4 at 20.
  const layers = [row(4, 40, "2026-10-01"), row(4, 80, "2026-10-02")];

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

  it("values FIFO stock put back on an earlier date after the newer layer was sold", () => {
    // 5 at 8 returned to the supplier, 5 at 12 received and sold, then the
    // return voided on its own date: the 5 on hand are the 8s it put back.
    const rows = [
      row(5, 40, "2026-10-01"),
      row(-5, -40, "2026-10-05"),
      row(5, 60, "2026-10-10"),
      row(-5, -60, "2026-10-15"),
      row(5, 40, "2026-10-05")
    ];
    expect(unitCostAtCutover(rows, 5, "FIFO", 0)).toBe(8);
  });

  it("values stock that came back with no layer at the units relieved last", () => {
    // 4 at 10 and 4 at 20, 6 relieved (4 × 10, 2 × 20), 2 back from a job:
    // 4 on hand, the 2 held at 20 and the 2 relieved last, at 20.
    const rows = [...layers, row(-6, -80, "2026-10-03")];
    expect(unitCostAtCutover(rows, 4, "FIFO", 0)).toBe(20);
  });
});

describe("cutover constants", () => {
  it("treats Migration Clearing within 0.01 of zero as zero", () => {
    expect(isMigrationClearingZero(0.01)).toBe(true);
    expect(isMigrationClearingZero(-0.01)).toBe(true);
    expect(isMigrationClearingZero(0.02)).toBe(false);
  });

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
