// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import { expect, test } from "vitest";
import {
  buildAdjustmentJournalLines,
  buildCostLedgerRow,
  buildItemLedgerRow,
  buildJournalLineDimensions,
  planIncreaseUnitCosts,
  planStockRows,
  toJournalLineDocumentType,
  type AdjustmentItemCost,
  type computeCurrentUnitCost
} from "~/modules/shared/shared.service";
const accountDefaults = {
  rawMaterialsAccount: "raw",
  finishedGoodsAccount: "fg",
  inventoryAdjustmentVarianceAccount: "variance"
};

const plannedCosts = (
  itemCost: Parameters<typeof computeCurrentUnitCost>[0],
  openLayers: Parameters<typeof computeCurrentUnitCost>[1],
  quantities: number[]
) =>
  planIncreaseUnitCosts(itemCost, openLayers, quantities).map((increase) =>
    round(increase.cost)
  );

test("Standard: every row of an item costs the same, layers ignored", () => {
  const itemCost = {
    costingMethod: "Standard" as const,
    unitCost: 3,
    standardCost: 5
  };
  const increases = planIncreaseUnitCosts(itemCost, [], [2, 10, 1]);
  expect(increases.map((i) => i.unitCost)).toEqual([5, 5, 5]);
  expect(increases.map((i) => i.cost)).toEqual([10, 50, 5]);
});

test("Average: every row of an item costs the same, layers ignored", () => {
  const itemCost = {
    costingMethod: "Average" as const,
    unitCost: 7.25,
    standardCost: 0
  };
  const increases = planIncreaseUnitCosts(
    itemCost,
    [{ quantity: 100, remainingQuantity: 100, cost: 1, appliedChildCost: 0 }],
    [4, 4]
  );
  expect(increases.map((i) => i.unitCost)).toEqual([7.25, 7.25]);
});

test("FIFO: a layer added at the current average leaves it unchanged", () => {
  // 100 @ $10 open. Every row books at $10 and the average stays $10, because
  // a layer of q units carrying q × $10 contributes exactly the average back.
  const itemCost = {
    costingMethod: "FIFO" as const,
    unitCost: 1,
    standardCost: 0
  };
  const increases = planIncreaseUnitCosts(
    itemCost,
    [
      { quantity: 100, remainingQuantity: 100, cost: 1000, appliedChildCost: 0 }
    ],
    [5, 5, 5]
  );
  expect(increases.map((i) => i.unitCost)).toEqual([10, 10, 10]);
});

test("FIFO: the first row seeds the fallback cost and later rows average over it", () => {
  const itemCost = {
    costingMethod: "FIFO" as const,
    unitCost: 4.5,
    standardCost: 0
  };
  const increases = planIncreaseUnitCosts(itemCost, [], [2, 8]);
  expect(increases.map((i) => i.unitCost)).toEqual([4.5, 4.5]);
  expect(increases.map((i) => i.cost)).toEqual([9, 36]);
});

test("FIFO: a rounded layer cost carries into the next row, exactly as the per-row path does", () => {
  // The equivalence is only exact in real arithmetic: the layer is STORED at
  // round(q × u, 5), so a 1-unit row at 1/3 stores 0.33333 and the next row
  // averages over 0.33333, not over 1/3. A hoisted unit cost would book
  // 333.33333 for the 1000-unit row; the per-row path books 333.33.
  const itemCost = {
    costingMethod: "FIFO" as const,
    unitCost: 1 / 3,
    standardCost: 0
  };
  const planned = plannedCosts(itemCost, [], [1, 1000]);
  expect(planned).toEqual([0.33333, 333.33]);
});

test("A zero-quantity row opens no layer for the next row to see", () => {
  const itemCost = {
    costingMethod: "FIFO" as const,
    unitCost: 4,
    standardCost: 0
  };
  // The middle row rounds to a zero quantity, so its layer has
  // remainingQuantity 0 and the open-layer query would not return it.
  const increases = planIncreaseUnitCosts(itemCost, [], [0, 0, 6]);
  expect(increases.map((i) => i.unitCost)).toEqual([4, 4, 4]);
});

test("buildCostLedgerRow opens a layer on an increase and none on a decrease", () => {
  const increase = buildCostLedgerRow({
    entryType: "Positive Adjmt.",
    documentType: null,
    documentId: "il1",
    itemId: "item",
    quantity: 5,
    cost: 12.345678,
    postingDate: "2026-09-22",
    companyId: "c"
  });
  expect(increase.quantity).toEqual(5);
  expect(increase.cost).toEqual(12.34568);
  expect(increase.remainingQuantity).toEqual(5);
  expect(increase.adjustment).toEqual(false);
  expect(increase.costLedgerType).toEqual("Direct Cost");

  const decrease = buildCostLedgerRow({
    entryType: "Negative Adjmt.",
    documentType: null,
    documentId: "il2",
    itemId: "item",
    quantity: -5,
    cost: -50,
    postingDate: "2026-09-22",
    companyId: "c"
  });
  expect(decrease.quantity).toEqual(-5);
  expect(decrease.remainingQuantity).toEqual(0);
});

test("buildAdjustmentJournalLines balances a gain against the variance account", () => {
  const [inventory, offset] = buildAdjustmentJournalLines({
    journalId: "j1",
    documentId: "il1",
    documentType: null,
    journalLineReference: "ref",
    isGain: true,
    cost: 250,
    quantity: 10,
    replenishmentSystem: "Buy",
    accountDefaults,
    companyId: "c"
  });
  expect(inventory.accountId).toEqual("raw");
  expect(inventory.description).toEqual("Raw Materials Account");
  expect(inventory.amount).toEqual(250);
  expect(inventory.documentType).toEqual("Inventory Adjustment");
  expect(offset.accountId).toEqual("variance");
  expect(offset.amount).toEqual(-250);
  expect(inventory.amount + offset.amount).toEqual(0);
  expect(inventory.journalLineReference).toEqual(offset.journalLineReference);
});

test("buildAdjustmentJournalLines sends a Make item to finished goods", () => {
  const [inventory] = buildAdjustmentJournalLines({
    journalId: "j1",
    documentId: "il1",
    journalLineReference: "ref",
    isGain: true,
    cost: 1,
    quantity: 1,
    replenishmentSystem: "Make",
    accountDefaults,
    companyId: "c"
  });
  expect(inventory.accountId).toEqual("fg");
});

test("toJournalLineDocumentType falls back for types the journal enum lacks", () => {
  expect(toJournalLineDocumentType(null)).toEqual("Inventory Adjustment");
  expect(toJournalLineDocumentType("Sales Invoice")).toEqual(
    "Inventory Adjustment"
  );
  expect(toJournalLineDocumentType("Inventory Count")).toEqual(
    "Inventory Count"
  );
  expect(toJournalLineDocumentType("Project Issue")).toEqual("Project Issue");
});

test("buildJournalLineDimensions tags every line with the active dimensions", () => {
  const rows = buildJournalLineDimensions({
    journalLineIds: ["l1", "l2"],
    dimensions: { Item: "d-item", Location: "d-loc" },
    itemId: "item",
    itemPostingGroupId: "ipg",
    locationId: "loc",
    companyId: "c"
  });
  // ItemPostingGroup has a value but no active dimension, so it is not tagged.
  expect(rows.length).toEqual(4);
  expect(
    rows.map((r) => `${r.journalLineId}:${r.dimensionId}:${r.valueId}`)
  ).toEqual([
    "l1:d-item:item",
    "l1:d-loc:loc",
    "l2:d-item:item",
    "l2:d-loc:loc"
  ]);
});

test("buildJournalLineDimensions skips a dimension whose value is null", () => {
  const rows = buildJournalLineDimensions({
    journalLineIds: ["l1"],
    dimensions: {
      Item: "d-item",
      ItemPostingGroup: "d-ipg",
      Location: "d-loc"
    },
    itemId: "item",
    itemPostingGroupId: null,
    locationId: null,
    companyId: "c"
  });
  expect(rows.length).toEqual(1);
  expect(rows[0]!.dimensionId).toEqual("d-item");
});

test("buildItemLedgerRow rounds the quantity and defaults the optional columns", () => {
  const row = buildItemLedgerRow({
    postingDate: "2026-09-22",
    entryType: "Positive Adjmt.",
    itemId: "item",
    locationId: "loc",
    storageUnitId: null,
    trackedEntityId: "te1",
    quantity: 2.1234567,
    companyId: "c",
    createdBy: "u"
  });
  expect(row.quantity).toEqual(2.12346);
  expect(row.entryType).toEqual("Positive Adjmt.");
  expect(row.documentType).toEqual(null);
  expect(row.documentId).toEqual(null);
  expect(row.correctionOfItemLedgerId).toEqual(null);
  expect(row.comment).toEqual(null);
  expect(row.scrapReasonId).toEqual(null);
  expect(row.trackedEntityId).toEqual("te1");
});

test("buildItemLedgerRow keeps a decrease signed and carries the passed columns", () => {
  const row = buildItemLedgerRow({
    postingDate: "2026-09-22",
    entryType: "Negative Adjmt.",
    documentType: "Scrap",
    documentId: "doc1",
    correctionOfItemLedgerId: "il0",
    itemId: "item",
    locationId: null,
    storageUnitId: "su1",
    trackedEntityId: null,
    quantity: -5,
    comment: "note",
    scrapReasonId: "sr1",
    companyId: "c",
    createdBy: "u"
  });
  expect(row.quantity).toEqual(-5);
  expect(row.documentType).toEqual("Scrap");
  expect(row.documentId).toEqual("doc1");
  expect(row.correctionOfItemLedgerId).toEqual("il0");
  expect(row.storageUnitId).toEqual("su1");
  expect(row.comment).toEqual("note");
  expect(row.scrapReasonId).toEqual("sr1");
});

// --- planStockRows: the batching decision the importer writes from ---------

const itemCosts = (
  entries: Record<string, AdjustmentItemCost>
): Map<string, AdjustmentItemCost> => new Map(Object.entries(entries));

const fifo = (unitCost: number): AdjustmentItemCost => ({
  costingMethod: "FIFO",
  unitCost,
  standardCost: 0
});

// Open stock: 3 of a layer of 7 that cost 21.55 plus 1.30 of child cost, and
// 12 that cost 149.99. A layer item's row takes the running average of what is
// open, 159.78286 / 15 = 10.65219 first, and its rounded cost joins it.
test.each([
  ["Standard", [2.5, 8.75, 0.3125, 2500, 42.5]],
  ["Average", [0.14286, 0.5, 0.01786, 142.85714, 2.42857]],
  ["FIFO", [10.65219, 37.28267, 1.33152, 10652.19043, 181.08724]],
  ["LIFO", [10.65219, 37.28267, 1.33152, 10652.19043, 181.08724]]
] as const)(
  "planIncreaseUnitCosts replays a file's rows: %s",
  (costingMethod, costs) => {
    expect(
      plannedCosts(
        { costingMethod, unitCost: 1 / 7, standardCost: 2.5 },
        [
          {
            quantity: 7,
            remainingQuantity: 3,
            cost: 21.55,
            appliedChildCost: 1.3
          },
          {
            quantity: 12,
            remainingQuantity: 12,
            cost: 149.99,
            appliedChildCost: 0
          }
        ],
        [1, 3.5, 0.125, 1000, 17]
      )
    ).toEqual(costs);
  }
);

test("planStockRows scatters each item's replayed costs back onto its own rows", () => {
  // A mixed file with one item's rows NOT adjacent. Item A's two rows differ
  // (the rounded-layer case), so a scatter that dropped or swapped an index
  // would put B's cost — or A's other row's cost — on the wrong row.
  const rows = [
    { itemId: "A", quantity: 1, itemTrackingType: "Inventory" },
    { itemId: "B", quantity: 2, itemTrackingType: "Inventory" },
    { itemId: "A", quantity: 1000, itemTrackingType: "Inventory" }
  ];
  const plans = planStockRows({
    rows,
    itemCosts: itemCosts({
      A: fifo(1 / 3),
      B: { costingMethod: "Standard", unitCost: 0, standardCost: 5 }
    }),
    openLayersByItem: new Map()
  });

  expect(plans.map((p) => round(p.cost))).toEqual([0.33333, 10, 333.33]);
  expect(plans.map((p) => p.carriesValue)).toEqual([true, true, true]);
  expect(plans.map((p) => p.postsJournal)).toEqual([true, true, true]);
});

test("planStockRows replays several rows of ONE item in file order", () => {
  const quantities = [1, 1000, 3];
  const rows = quantities.map((quantity) => ({
    itemId: "A",
    quantity,
    itemTrackingType: "Inventory"
  }));
  const plans = planStockRows({
    rows,
    itemCosts: itemCosts({ A: fifo(1 / 3) }),
    openLayersByItem: new Map()
  });
  // 1 at 0.33333; 1000 at that; 3 at the running 333.33333 / 1001 = 0.333.
  expect(plans.map((p) => round(p.cost))).toEqual([0.33333, 333.33, 0.99999]);
});

test("planStockRows values against the item's open layers", () => {
  const plans = planStockRows({
    rows: [{ itemId: "A", quantity: 5, itemTrackingType: "Inventory" }],
    itemCosts: itemCosts({ A: fifo(1) }),
    openLayersByItem: new Map([
      [
        "A",
        [
          {
            quantity: 100,
            remainingQuantity: 100,
            cost: 1000,
            appliedChildCost: 0
          }
        ]
      ]
    ])
  });
  // $10 average from the open layer, not the $1 itemCost fallback.
  expect(plans[0]!.cost).toEqual(50);
});

test("planStockRows: a zero-cost item plans a cost layer but no journal", () => {
  const plans = planStockRows({
    rows: [
      { itemId: "A", quantity: 5, itemTrackingType: "Inventory" },
      { itemId: "A", quantity: 9, itemTrackingType: "Inventory" }
    ],
    itemCosts: itemCosts({
      A: { costingMethod: "Average", unitCost: 0, standardCost: 0 }
    }),
    openLayersByItem: new Map()
  });
  expect(plans.map((p) => p.cost)).toEqual([0, 0]);
  // The layer is still written — only the journal pair is suppressed.
  expect(plans.map((p) => p.carriesValue)).toEqual([true, true]);
  expect(plans.map((p) => p.postsJournal)).toEqual([false, false]);
  const row = buildCostLedgerRow({
    entryType: "Positive Adjmt.",
    documentType: null,
    documentId: "il1",
    itemId: "A",
    quantity: 5,
    cost: plans[0]!.cost,
    postingDate: "2026-09-22",
    companyId: "c"
  });
  expect(row.cost).toEqual(0);
  expect(row.remainingQuantity).toEqual(5);
});

test("planStockRows: a Non-Inventory or zero-quantity row carries no value", () => {
  const plans = planStockRows({
    rows: [
      { itemId: "A", quantity: 5, itemTrackingType: "Non-Inventory" },
      { itemId: "A", quantity: 0, itemTrackingType: "Inventory" },
      { itemId: "A", quantity: 2, itemTrackingType: "Inventory" }
    ],
    itemCosts: itemCosts({ A: fifo(3) }),
    openLayersByItem: new Map()
  });
  expect(plans.map((p) => p.carriesValue)).toEqual([false, false, true]);
  expect(plans.map((p) => p.cost)).toEqual([0, 0, 6]);
  expect(plans.map((p) => p.postsJournal)).toEqual([false, false, true]);
});
