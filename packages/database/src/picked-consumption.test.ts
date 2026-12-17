// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  allocateAcrossBudgets,
  type BinStock,
  chooseHeldStockBin,
  chooseSourceBin,
  keepInspectionHeldStock,
  linesideCredit,
  orderOldFirst,
  type PickedBudget,
  pickFactor,
  planHeldStockDraw,
  planReturnToDrawnBins,
  planStripedUntrackedDraw,
  recordSharedTakes,
  type SharedTakes,
  sharedTakeKey,
  splitTakeByBin
} from "./picked-consumption.ts";

// A draw of common stock only: every bin's stock counts, whatever its stripe.
const drawCommonStock = (args: {
  bins: readonly BinStock[];
  preferredStorageUnitId: string | null;
  quantity: number;
}) =>
  planStripedUntrackedDraw({
    bins: args.bins.map((bin) => ({ ...bin, projectId: null })),
    stripes: [null],
    preferredStorageUnitId: args.preferredStorageUnitId,
    quantity: args.quantity
  }).map(({ storageUnitId, quantity }) => ({ storageUnitId, quantity }));

const budget = (overrides: Partial<PickedBudget>): PickedBudget => {
  const own = overrides.own ?? overrides.available ?? 0;
  const unclaimed = overrides.unclaimed ?? 0;
  return {
    itemId: "OLD",
    projectId: null,
    factor: 1,
    storageUnitId: "shelf",
    sharedStorageUnitId: "shelf",
    isInventory: true,
    isPredecessor: false,
    ...overrides,
    own,
    unclaimed,
    available: own + unclaimed
  };
};

it("orderOldFirst puts predecessors before the line item, then the rest", () => {
  const ordered = orderOldFirst(
    [
      budget({ itemId: "NEW" }),
      budget({ itemId: "LINE" }),
      budget({ itemId: "OLD", isPredecessor: true })
    ],
    "LINE"
  );
  expect(ordered.map((b) => b.itemId)).toEqual(["OLD", "LINE", "NEW"]);
});

it("orderOldFirst puts an item's project stock before its common stock", () => {
  const ordered = orderOldFirst(
    [
      budget({ itemId: "LINE", projectId: null }),
      budget({ itemId: "LINE", projectId: "prj_1" }),
      budget({ itemId: "OLD", isPredecessor: true, projectId: null })
    ],
    "LINE"
  );
  expect(ordered.map((b) => [b.itemId, b.projectId])).toEqual([
    ["OLD", null],
    ["LINE", "prj_1"],
    ["LINE", null]
  ]);
});

it("allocateAcrossBudgets consumes the predecessor first, then the successor", () => {
  const { takes, remaining } = allocateAcrossBudgets(4, [
    budget({ itemId: "OLD", available: 3 }),
    budget({ itemId: "NEW", available: 1 })
  ]);
  expect(takes.map((t) => [t.budget.itemId, t.quantity])).toEqual([
    ["OLD", 3],
    ["NEW", 1]
  ]);
  expect(remaining).toEqual(0);
});

it("allocateAcrossBudgets converts by the factor and reports the shortfall", () => {
  const { takes, remaining } = allocateAcrossBudgets(4, [
    budget({ itemId: "OLD", available: 2 }),
    budget({ itemId: "NEW", factor: 2, available: 2 })
  ]);
  expect(takes.map((t) => [t.budget.itemId, t.quantity])).toEqual([
    ["OLD", 2],
    ["NEW", 2]
  ]);
  expect(remaining).toEqual(1);
});

it("pickFactor follows the rule in either direction", () => {
  const rules = new Map([
    ["OLD", { itemId: "OLD", successorItemId: "NEW", conversionFactor: 2 }]
  ]);
  expect(pickFactor({ itemId: "OLD" }, "OLD", rules)).toEqual(1);
  expect(pickFactor({ itemId: "OLD" }, "NEW", rules)).toEqual(2);
  expect(pickFactor({ itemId: "NEW" }, "OLD", rules)).toEqual(0.5);
  expect(
    pickFactor(
      { itemId: "NEW", substitutedFromItemId: "X", substitutionFactor: 4 },
      "X",
      rules
    )
  ).toEqual(0.25);
  expect(pickFactor({ itemId: "NEW" }, "Z", rules)).toEqual(1);
});

it("linesideCredit: own live picks plus what no job's live pick claims", () => {
  const consumedByJob = new Map([["j-old", 3]]);
  const credit = linesideCredit({
    onHand: 4,
    claims: [
      { jobId: "j-old", jobMaterialId: "m-old", staged: 3 },
      { jobId: "j-me", jobMaterialId: "m-me", staged: 2 }
    ],
    consumedByJob,
    jobId: "j-me",
    jobMaterialId: "m-me"
  });
  expect(credit).toEqual({ own: 2, unclaimed: 2 });
});

it("linesideCredit: a cancelled pick leaves its material unclaimed, and the job's consumption reduces its own claim", () => {
  expect(
    linesideCredit({
      onHand: 5,
      claims: [{ jobId: "j-me", jobMaterialId: "m-me", staged: 4 }],
      consumedByJob: new Map([["j-me", 1]]),
      jobId: "j-me",
      jobMaterialId: "m-me"
    })
  ).toEqual({ own: 3, unclaimed: 2 });
  expect(
    linesideCredit({
      onHand: 2,
      claims: [],
      consumedByJob: new Map(),
      jobId: "j",
      jobMaterialId: "m"
    })
  ).toEqual({ own: 0, unclaimed: 2 });
});

it("allocateAcrossBudgets takes a predecessor only in whole assemblies", () => {
  const budgets = [
    budget({
      itemId: "old",
      storageUnitId: "ws",
      available: 3,
      isPredecessor: true
    }),
    budget({ itemId: "new", storageUnitId: "ws", available: 4 })
  ];
  const { takes, remaining } = allocateAcrossBudgets(4, budgets, 2);
  expect(takes.map((t) => [t.budget.itemId, t.quantity])).toEqual([
    ["old", 2],
    ["new", 2]
  ]);
  expect(remaining).toEqual(0);
});

it("recordSharedTakes ignores what came from a material's own pick", () => {
  const takenShared: SharedTakes = new Map();
  const { takes } = allocateAcrossBudgets(10, [
    budget({
      itemId: "X",
      own: 10,
      unclaimed: 0,
      sharedStorageUnitId: "lineside"
    })
  ]);
  recordSharedTakes(takenShared, takes);
  expect(takenShared.size).toEqual(0);
});

it("recordSharedTakes accumulates the shared portion per item and bin", () => {
  const takenShared: SharedTakes = new Map();
  const first = allocateAcrossBudgets(6, [
    budget({
      itemId: "X",
      own: 4,
      unclaimed: 5,
      sharedStorageUnitId: "lineside"
    })
  ]);
  recordSharedTakes(takenShared, first.takes);
  const second = allocateAcrossBudgets(1, [
    budget({
      itemId: "X",
      own: 0,
      unclaimed: 3,
      sharedStorageUnitId: "lineside"
    }),
    budget({ itemId: "X", own: 0, unclaimed: 3, sharedStorageUnitId: "other" })
  ]);
  recordSharedTakes(takenShared, second.takes);
  expect(takenShared.get(sharedTakeKey("X", "lineside"))).toEqual(3);
  expect(takenShared.get(sharedTakeKey("X", "other"))).toEqual(undefined);
});

it("splitTakeByBin charges each pool's own bin when they differ", () => {
  const { takes } = allocateAcrossBudgets(7, [
    budget({
      itemId: "X",
      own: 4,
      unclaimed: 5,
      storageUnitId: "cart",
      sharedStorageUnitId: "ws"
    })
  ]);
  expect(splitTakeByBin(takes[0]!)).toEqual([
    { storageUnitId: "cart", quantity: 4 },
    { storageUnitId: "ws", quantity: 3 }
  ]);
  const shared = allocateAcrossBudgets(2, [
    budget({
      itemId: "X",
      own: 0,
      unclaimed: 5,
      storageUnitId: "cart",
      sharedStorageUnitId: "ws"
    })
  ]);
  expect(splitTakeByBin(shared.takes[0]!)).toEqual([
    { storageUnitId: "ws", quantity: 2 }
  ]);
});

const bin = (
  storageUnitId: string | null,
  quantity: number,
  nettable = true
) => ({ storageUnitId, quantity, nettable });

it("planStripedUntrackedDraw of common stock takes from no storage unit when the named bin is empty", () => {
  expect(
    drawCommonStock({
      bins: [bin("A", 0), bin(null, 61)],
      preferredStorageUnitId: "A",
      quantity: 1
    })
  ).toEqual([{ storageUnitId: null, quantity: 1 }]);
});

it("planStripedUntrackedDraw of common stock never guesses a non-nettable bin", () => {
  expect(
    drawCommonStock({
      bins: [bin("QUARANTINE", 49, false), bin("B", 1)],
      preferredStorageUnitId: null,
      quantity: 2
    })
  ).toEqual([{ storageUnitId: "B", quantity: 2 }]);
});

it("chooseSourceBin keeps the preferred bin when it holds the quantity", () => {
  expect(
    chooseSourceBin({
      bins: [bin("A", 5), bin("B", 50)],
      preferredStorageUnitId: "A",
      quantity: 5
    })
  ).toBe("A");
});

it("chooseSourceBin skips quarantine and falls back to the fullest short bin", () => {
  expect(
    chooseSourceBin({
      bins: [bin("QUARANTINE", 49, false), bin("A", 2)],
      preferredStorageUnitId: null,
      quantity: 5
    })
  ).toBe("A");
});

it("chooseSourceBin keeps the preferred bin when nothing holds stock", () => {
  expect(
    chooseSourceBin({
      bins: [],
      preferredStorageUnitId: "A",
      quantity: 5
    })
  ).toBe("A");
});

const projectBin = (
  storageUnitId: string | null,
  projectId: string | null,
  quantity: number
) => ({ storageUnitId, projectId, quantity, nettable: true });

it("planStripedUntrackedDraw leaves a shortfall on the common stripe of the named bin", () => {
  expect(
    planStripedUntrackedDraw({
      bins: [projectBin("B", "P1", 2)],
      stripes: ["P1", null],
      preferredStorageUnitId: "A",
      quantity: 5
    })
  ).toEqual([
    { storageUnitId: "B", projectId: "P1", quantity: 2 },
    { storageUnitId: "A", projectId: null, quantity: 3 }
  ]);
});

it("chooseSourceBin picks no storage unit over a short preferred bin", () => {
  expect(
    chooseSourceBin({
      bins: [bin("A", 1), bin(null, 5)],
      preferredStorageUnitId: "A",
      quantity: 3
    })
  ).toBeNull();
});

// A quarantine, MRB or rejected unit: active, not lineside, not nettable.
const heldBin = (storageUnitId: string, quantity: number) => ({
  storageUnitId,
  quantity,
  nettable: false,
  held: true
});
// Lineside or inactive: neither nettable nor held.

it("planHeldStockDraw puts a shortfall on the first bin drawn", () => {
  expect(
    planHeldStockDraw({
      bins: [bin("A", 2)],
      preferredStorageUnitId: null,
      quantity: 5
    })
  ).toEqual([{ storageUnitId: "A", quantity: 5 }]);
});

it("planHeldStockDraw puts a shortfall on the preferred bin", () => {
  expect(
    planHeldStockDraw({
      bins: [bin("A", 2)],
      preferredStorageUnitId: "R",
      quantity: 5
    })
  ).toEqual([
    { storageUnitId: "A", quantity: 2 },
    { storageUnitId: "R", quantity: 3 }
  ]);
});

it("planHeldStockDraw books no storage unit when nothing holds stock", () => {
  expect(
    planHeldStockDraw({ bins: [], preferredStorageUnitId: null, quantity: 1 })
  ).toEqual([{ storageUnitId: null, quantity: 1 }]);
});

it("chooseHeldStockBin falls back to nettable stock", () => {
  expect(
    chooseHeldStockBin({
      bins: [bin("A", 50), heldBin("Q", 1)],
      preferredStorageUnitId: null,
      quantity: 3
    })
  ).toBe("A");
});

it("chooseHeldStockBin keeps the preferred bin when nothing holds stock", () => {
  expect(
    chooseHeldStockBin({
      bins: [bin("A", 0)],
      preferredStorageUnitId: "R",
      quantity: 3
    })
  ).toBe("R");
});

it("keepInspectionHeldStock moves a shortfall off a unit a lot holds stock in", () => {
  const bins = [
    {
      storageUnitId: "Q",
      quantity: 4,
      nettable: false,
      held: true,
      inspectionHeld: true
    }
  ];
  expect(
    keepInspectionHeldStock(
      [{ storageUnitId: "Q", projectId: null, quantity: 10 }],
      bins
    )
  ).toEqual([
    { storageUnitId: "Q", projectId: null, quantity: 4 },
    { storageUnitId: null, projectId: null, quantity: 6 }
  ]);
});

it("keepInspectionHeldStock leaves a shortfall on a bin no lot holds", () => {
  expect(
    keepInspectionHeldStock(
      [{ storageUnitId: "A", projectId: null, quantity: 10 }],
      [bin("A", 4)]
    )
  ).toEqual([{ storageUnitId: "A", projectId: null, quantity: 10 }]);
});

it("planReturnToDrawnBins returns to the newest draw first, up to what it has out", () => {
  expect(
    planReturnToDrawnBins({
      rows: [
        { storageUnitId: "A", quantity: -3, order: 1 },
        { storageUnitId: "B", quantity: -2, order: 2 },
        { storageUnitId: "B", quantity: 1, order: 3 }
      ],
      quantity: 3,
      fallback: { storageUnitId: null, projectId: null }
    })
  ).toEqual([
    { storageUnitId: "B", projectId: null, quantity: 1 },
    { storageUnitId: "A", projectId: null, quantity: 2 }
  ]);
});

it("planReturnToDrawnBins puts what no bin has out on the fallback", () => {
  expect(
    planReturnToDrawnBins({
      rows: [{ storageUnitId: "A", quantity: -1, order: 1 }],
      quantity: 3,
      fallback: { storageUnitId: "F", projectId: null }
    })
  ).toEqual([
    { storageUnitId: "A", projectId: null, quantity: 1 },
    { storageUnitId: "F", projectId: null, quantity: 2 }
  ]);
});

it("planReturnToDrawnBins books one stripe when given one", () => {
  expect(
    planReturnToDrawnBins({
      rows: [
        { storageUnitId: "A", projectId: "P", quantity: -1, order: 1 },
        { storageUnitId: "A", projectId: null, quantity: -1, order: 2 }
      ],
      quantity: 2,
      fallback: { storageUnitId: null, projectId: null },
      stripe: "P"
    })
  ).toEqual([{ storageUnitId: "A", projectId: "P", quantity: 2 }]);
});
