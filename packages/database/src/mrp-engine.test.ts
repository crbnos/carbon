// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  type BomChild,
  type BomExplosionInput,
  explodeBom,
  makeActualKey,
  makeKey,
  makeLocationItemKey,
  netConsumeFirstContributors,
  type PlannedSupplyResult,
  splitActualKey,
  splitKey
} from "./mrp-engine.ts";

// Ids are caller-supplied TEXT: bulk imports mint UUIDs, so every id position
// must survive hyphens. The old "-"-joined keys truncated a UUID itemId to its
// first segment on parse, collapsing distinct (item, period) pairs into
// duplicate upsert rows (Postgres 21000) — MRP failed outright for those
// tenants.
const UUID_ITEM = "0107b4c3-a1ce-5c84-ae99-6d3c505f4a48";
// same first segments
const UUID_LOCATION = "b81f0b70-9d05-4c1e-8339-000000000001";

/** An explosion over one period with no stock, supply, lead time or
 *  contributors. */
const explode = (
  overrides: Pick<
    BomExplosionInput,
    "grossDemand" | "bomByItem" | "replenishmentSystemByItem"
  > &
    Partial<BomExplosionInput>
) =>
  explodeBom({
    periods: [{ id: "p1" }],
    leadTimeByItem: new Map(),
    onHandByLocationItem: new Map(),
    jobSupplyByLocationPeriodItem: new Map(),
    topLevelContributors: new Map(),
    ...overrides
  });

it("makeKey/splitKey round-trip hyphenated ids in every position", () => {
  const key = makeKey(UUID_LOCATION, "period-1", UUID_ITEM);
  expect(splitKey(key)).toEqual([UUID_LOCATION, "period-1", UUID_ITEM, ""]);
});

it("makeActualKey/splitActualKey round-trip with source types containing spaces", () => {
  const key = makeActualKey(UUID_ITEM, UUID_LOCATION, "p1", "Sales Order");
  expect(splitActualKey(key)).toEqual([
    UUID_ITEM,
    UUID_LOCATION,
    "p1",
    "Sales Order",
    ""
  ]);
});

// The child's own order sizing already subtracts the child's lead time from
// this date, so the child's demand sits where the parent's job starts.
it("explodeBom scales a group segment's contributors to the net requirement", () => {
  // Projects Phase 3: a grouped Make parent needs 30 (members P-101 20 and
  // P-102 10) and the group holds 6. The child carries the net 24 split
  // 16 / 8 by member, with each member's element and need date.
  const periods = [{ id: "p1" }, { id: "p2" }];
  const parentKey = makeKey("loc", "p2", "parent", "plg_1");
  const { demandContributors } = explode({
    grossDemand: new Map([[parentKey, 30]]),
    bomByItem: new Map<string, BomChild[]>([
      [
        "parent",
        [{ itemId: "child", quantity: 1, methodType: "Pull from Inventory" }]
      ]
    ]),
    replenishmentSystemByItem: new Map([
      ["parent", "Make"],
      ["child", "Buy"]
    ]),
    leadTimeByItem: new Map([["child", 7]]),
    periods,
    onHandByLocationItem: new Map([
      [makeLocationItemKey("loc", "parent", "plg_1"), 6]
    ]),
    topLevelContributors: new Map([
      [
        parentKey,
        [
          {
            sourceType: "Project Material",
            projectElementMaterialId: "pem_1",
            parentItemId: "parent",
            quantity: 20,
            segmentId: "plg_1",
            projectId: "P-101",
            projectElementId: "el_1",
            needDate: "2026-10-20"
          },
          {
            sourceType: "Project Material",
            projectElementMaterialId: "pem_2",
            parentItemId: "parent",
            quantity: 10,
            segmentId: "plg_1",
            projectId: "P-102",
            projectElementId: "el_2",
            needDate: "2026-10-21"
          }
        ]
      ]
    ]),
    commonSurplusBlocked: new Set([makeLocationItemKey("loc", "parent")]),
    groupSegments: new Set(["plg_1"])
  });

  const children = demandContributors.get(
    makeKey("loc", "p1", "child", "plg_1")
  );
  expect(
    children?.map((c) => [
      c.projectId,
      c.projectElementId,
      c.needDate,
      c.quantity
    ])
  ).toEqual([
    ["P-101", "el_1", "2026-10-20", 16],
    ["P-102", "el_2", "2026-10-21", 8]
  ]);
});

it("a clean parent still explodes onto a cycle item, but nothing explodes onward", () => {
  const loc = "loc";
  // clean -> cyc1; cyc1 <-> cyc2 form a cycle. The corrupt loop must not cost
  // the clean part of the graph its planning.
  const bomByItem = new Map<string, BomChild[]>([
    [
      "clean",
      [{ itemId: "cyc1", quantity: 1, methodType: "Pull from Inventory" }]
    ],
    ["cyc1", [{ itemId: "cyc2", quantity: 1, methodType: "Make to Order" }]],
    ["cyc2", [{ itemId: "cyc1", quantity: 1, methodType: "Make to Order" }]]
  ]);

  const { bomDerivedDemand, cycleItemIds } = explode({
    grossDemand: new Map([[makeKey(loc, "p1", "clean"), 10]]),
    bomByItem,
    replenishmentSystemByItem: new Map([
      ["clean", "Make"],
      ["cyc1", "Make"],
      ["cyc2", "Make"]
    ])
  });

  expect([...cycleItemIds].sort()).toEqual(["cyc1", "cyc2"]);
  // The clean parent plans normally: its demand reaches cyc1.
  expect(bomDerivedDemand.get(makeKey(loc, "p1", "cyc1"))).toEqual(10);
  // cyc1 is a leaf, so no phantom demand is manufactured around the loop.
  expect(bomDerivedDemand.get(makeKey(loc, "p1", "cyc2"))).toEqual(undefined);
});

it("Consume First made predecessor: stock covers first, only the successor's BOM explodes for the shortfall", () => {
  const top = "top",
    oldPart = "old-bracket",
    newPart = "new-bracket";
  const plateA = "plate-a",
    plateB = "plate-b";
  const location = "loc";
  const periods = [{ id: "p1" }];
  const noLead = new Map([
    [oldPart, 0],
    [newPart, 0],
    [plateA, 0],
    [plateB, 0]
  ]);

  const bomByItem = new Map<string, BomChild[]>([
    [
      top,
      [{ itemId: oldPart, quantity: 1, methodType: "Pull from Inventory" }]
    ],
    [
      oldPart,
      [{ itemId: plateA, quantity: 1, methodType: "Purchase to Order" }]
    ],
    [
      newPart,
      [{ itemId: plateB, quantity: 1, methodType: "Purchase to Order" }]
    ]
  ]);

  const { bomDerivedDemand, demandContributors } = explode({
    grossDemand: new Map([[makeKey(location, "p1", top), 10]]),
    bomByItem,
    replenishmentSystemByItem: new Map([
      [top, "Make"],
      [oldPart, "Make"],
      [newPart, "Make"],
      [plateA, "Buy"],
      [plateB, "Buy"]
    ]),
    leadTimeByItem: noLead,
    periods,
    onHandByLocationItem: new Map([
      [makeLocationItemKey(location, oldPart), 3]
    ]),
    topLevelContributors: new Map([
      [
        makeKey(location, "p1", top),
        [
          {
            sourceType: "Sales Order" as const,
            salesOrderLineId: "so-1",
            parentItemId: top,
            quantity: 10
          }
        ]
      ]
    ]),
    consumeFirstRedirect: new Map([[oldPart, { to: newPart, factor: 1 }]])
  });

  expect(bomDerivedDemand.get(makeKey(location, "p1", oldPart))).toEqual(3);
  expect(bomDerivedDemand.get(makeKey(location, "p1", newPart))).toEqual(7);
  expect(bomDerivedDemand.get(makeKey(location, "p1", plateB))).toEqual(7);
  expect(bomDerivedDemand.get(makeKey(location, "p1", plateA))).toEqual(
    undefined
  );
  const moved = demandContributors.get(makeKey(location, "p1", newPart)) ?? [];
  expect(moved.length).toEqual(1);
  expect(moved[0]!.quantity).toEqual(7);
  expect(moved[0]!.redirectedFromItemId).toEqual(oldPart);
  const plateBContributors =
    demandContributors.get(makeKey(location, "p1", plateB)) ?? [];
  expect(plateBContributors[0]!.redirectedFromItemId).toEqual(oldPart);
});

it("Consume First nets in whole assemblies per contributor and converts the shortfall by the factor", () => {
  const top = "top",
    oldPart = "old",
    newPart = "new";
  const location = "loc";
  const periods = [{ id: "p1" }];

  const bomByItem = new Map<string, BomChild[]>([
    [top, [{ itemId: oldPart, quantity: 2, methodType: "Pull from Inventory" }]]
  ]);

  const { bomDerivedDemand, demandContributors } = explode({
    grossDemand: new Map([[makeKey(location, "p1", top), 5]]),
    bomByItem,
    replenishmentSystemByItem: new Map([
      [top, "Make"],
      [oldPart, "Buy"],
      [newPart, "Buy"]
    ]),
    leadTimeByItem: new Map([[oldPart, 0]]),
    periods,
    onHandByLocationItem: new Map([
      [makeLocationItemKey(location, oldPart), 3]
    ]),
    topLevelContributors: new Map([
      [
        makeKey(location, "p1", top),
        [
          {
            sourceType: "Job Material" as const,
            jobId: "job-1",
            parentItemId: top,
            quantity: 5
          }
        ]
      ]
    ]),
    consumeFirstRedirect: new Map([[oldPart, { to: newPart, factor: 2 }]])
  });

  expect(bomDerivedDemand.get(makeKey(location, "p1", oldPart))).toEqual(2);
  expect(bomDerivedDemand.get(makeKey(location, "p1", newPart))).toEqual(16);
  const kept = demandContributors.get(makeKey(location, "p1", oldPart)) ?? [];
  expect(kept.map((c) => c.quantity)).toEqual([2]);
  const moved = demandContributors.get(makeKey(location, "p1", newPart)) ?? [];
  expect(moved.map((c) => c.quantity)).toEqual([16]);
});

it("Consume First: a bought successor of inline made demand is planned as forecast", () => {
  const top = "top",
    oldPart = "old",
    newPart = "new";
  const location = "loc";
  const periods = [{ id: "p1" }];

  const bomByItem = new Map<string, BomChild[]>([
    [top, [{ itemId: oldPart, quantity: 1, methodType: "Make to Order" }]]
  ]);

  const { bomDerivedDemand } = explode({
    grossDemand: new Map([[makeKey(location, "p1", top), 6]]),
    bomByItem,
    replenishmentSystemByItem: new Map([
      [top, "Make"],
      [oldPart, "Make"],
      [newPart, "Buy"]
    ]),
    leadTimeByItem: new Map([[oldPart, 0]]),
    periods,
    onHandByLocationItem: new Map([
      [makeLocationItemKey(location, oldPart), 2]
    ]),
    consumeFirstRedirect: new Map([[oldPart, { to: newPart, factor: 1 }]])
  });

  expect(bomDerivedDemand.get(makeKey(location, "p1", oldPart))).toEqual(
    undefined
  );
  expect(bomDerivedDemand.get(makeKey(location, "p1", newPart))).toEqual(4);
});

function trialBom() {
  return new Map<string, BomChild[]>([
    [
      "top",
      [{ itemId: "old", quantity: 1, methodType: "Pull from Inventory" }]
    ],
    [
      "old",
      [{ itemId: "plate-a", quantity: 1, methodType: "Purchase to Order" }]
    ],
    [
      "new",
      [{ itemId: "plate-b", quantity: 1, methodType: "Purchase to Order" }]
    ]
  ]);
}
const trialReplenishment = () =>
  new Map<string, "Make" | "Buy">([
    ["top", "Make"],
    ["old", "Make"],
    ["new", "Make"],
    ["plate-a", "Buy"],
    ["plate-b", "Buy"]
  ]);

// The successor's own order sizing subtracts its lead time from this date,
// so neither part's lead time moves the week it is needed in.
it("a Consume First successor is needed in the week the parent's job starts, whatever either part's lead time", () => {
  const location = "loc";
  const key = (item: string, p: string) => makeKey(location, p, item);
  const run = (leads: Record<string, number>) =>
    explode({
      grossDemand: new Map([[key("top", "p3"), 4]]),
      bomByItem: trialBom(),
      replenishmentSystemByItem: trialReplenishment(),
      leadTimeByItem: new Map(
        Object.entries({ top: 7, "plate-a": 0, "plate-b": 0, ...leads })
      ),
      periods: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p3" }],
      consumeFirstRedirect: new Map([["old", { to: "new", factor: 1 }]])
    }).bomDerivedDemand;

  // Top is needed in p3 and takes one week, so its job starts in p2.
  const slower = run({ old: 7, new: 14 });
  expect(slower.get(key("new", "p2"))).toEqual(4);
  expect(slower.get(key("new", "p1"))).toEqual(undefined);

  const faster = run({ old: 14, new: 7 });
  expect(faster.get(key("new", "p2"))).toEqual(4);
  expect(faster.get(key("new", "p1"))).toEqual(undefined);
});

it("netConsumeFirstContributors nets each job line in whole assemblies and the rest by the unit", () => {
  const job = (
    jobId: string,
    quantity: number,
    perAssemblyQuantity?: number
  ) => ({
    sourceType: "Job Material" as const,
    jobId,
    parentItemId: "asm",
    quantity,
    perAssemblyQuantity
  });
  const out = netConsumeFirstContributors({
    itemId: "old",
    contributors: [job("j1", 4, 2), job("j2", 3)],
    grossQty: 7,
    running: 3,
    factor: 1,
    perAssemblyOf: (c) => c.perAssemblyQuantity ?? 0
  });
  expect(out.consumed).toEqual(3);
  expect(out.running).toEqual(0);
  expect(out.kept.map((c) => c.quantity)).toEqual([2, 1]);
  expect(out.moved.map((c) => [c.quantity, c.redirectedFromItemId])).toEqual([
    [2, "old"],
    [2, "old"]
  ]);
});

// A lot split gives a week's contributors to its first release only: here
// the first release needs 5 but carries a contributor of 10. It may take
// only 5 of the 8 in stock, so 3 stay for the second release, and only 2 of
// the 10 go to the successor in all.
it("netConsumeFirstContributors takes no more stock than the period's own demand", () => {
  const out = netConsumeFirstContributors({
    itemId: "old",
    contributors: [
      {
        sourceType: "Sales Order",
        salesOrderLineId: "s1",
        parentItemId: "asm",
        quantity: 10
      }
    ],
    grossQty: 5,
    running: 8,
    factor: 1,
    perAssemblyOf: (c) => c.perAssemblyQuantity ?? 0
  });
  expect(out.consumed).toEqual(5);
  expect(out.running).toEqual(3);
  expect(out.kept.map((c) => c.quantity)).toEqual([5]);
  expect(out.moved).toEqual([]);
});

it("netConsumeFirstContributors keeps the origin and converts the per-assembly quantity when moving", () => {
  const out = netConsumeFirstContributors({
    itemId: "mid",
    contributors: [
      {
        sourceType: "Job Material",
        jobId: "j1",
        parentItemId: "asm",
        quantity: 4,
        perAssemblyQuantity: 2,
        redirectedFromItemId: "old"
      }
    ],
    grossQty: 4,
    running: 0,
    factor: 3,
    perAssemblyOf: (c) => c.perAssemblyQuantity ?? 0
  });
  expect(out.moved).toEqual([
    {
      sourceType: "Job Material",
      jobId: "j1",
      parentItemId: "asm",
      quantity: 12,
      perAssemblyQuantity: 6,
      redirectedFromItemId: "old"
    }
  ]);
});

// Projects Phase 2b, the netting sequence: a project segment nets its own
// on-hand first, then draws the common segment's true surplus, then plans new
// supply for the remainder. A 1:1 child shows the parent's net requirement.
function projectCase(args: {
  commonOnHand: number;
  commonDemand?: [string, number][];
  childQuantity?: number;
  blocked?: boolean;
  horizonPeriods?: number;
}) {
  const periods = [{ id: "w1" }, { id: "w2" }, { id: "w3" }];
  return explode({
    grossDemand: new Map([
      [makeKey("loc", "w2", "part", "P-101"), 20],
      ...(args.commonDemand ?? []).map(
        ([period, qty]) => [makeKey("loc", period, "part"), qty] as const
      )
    ]),
    bomByItem: new Map<string, BomChild[]>([
      [
        "part",
        [
          {
            itemId: "child",
            quantity: args.childQuantity ?? 1,
            methodType: "Pull from Inventory"
          }
        ]
      ]
    ]),
    replenishmentSystemByItem: new Map([
      ["part", "Make"],
      ["child", "Buy"]
    ]),
    leadTimeByItem: new Map([
      ["part", 0],
      ["child", 0]
    ]),
    periods,
    onHandByLocationItem: new Map([
      [makeLocationItemKey("loc", "part"), args.commonOnHand],
      [makeLocationItemKey("loc", "part", "P-101"), 5]
    ]),
    commonSurplusBlocked: args.blocked
      ? new Set([makeLocationItemKey("loc", "part")])
      : undefined,
    horizonPeriods: args.horizonPeriods
  });
}

it("with allowCommonSupplyForProjects off there is no draw", () => {
  const { commonSurplusDraws, bomDerivedDemand } = projectCase({
    commonOnHand: 8,
    blocked: true
  });
  expect(commonSurplusDraws.size).toBe(0);
  expect(bomDerivedDemand.get(makeKey("loc", "w2", "child", "P-101"))).toBe(15);
});

it("a Make item in a project segment explodes only its remainder after the draw", () => {
  // Common: stock 8, demand 3 in week 3, so 5 is surplus. P-101 needs 15
  // after its own stock, draws 5 and makes 10, at 2 children each.
  const { commonSurplusDraws, bomDerivedDemand } = projectCase({
    commonOnHand: 8,
    commonDemand: [["w3", 3]],
    childQuantity: 2
  });
  expect(commonSurplusDraws.get(makeKey("loc", "w2", "part", "P-101"))).toBe(5);
  expect(bomDerivedDemand.get(makeKey("loc", "w2", "child", "P-101"))).toBe(20);
  // Common demand is covered by common stock and explodes nothing.
  expect(bomDerivedDemand.has(makeKey("loc", "w3", "child"))).toBe(false);
});

// MRP v2, the planned-supply hook: a common key's planned orders explode at
// their release period instead of the raw net requirement.
function plannedCase(overrides: Partial<BomExplosionInput> = {}) {
  return explode({
    grossDemand: new Map([[makeKey("loc", "w3", "asm"), 3]]),
    bomByItem: new Map<string, BomChild[]>([
      [
        "asm",
        [{ itemId: "part", quantity: 2, methodType: "Pull from Inventory" }]
      ]
    ]),
    replenishmentSystemByItem: new Map([
      ["asm", "Make"],
      ["part", "Buy"],
      ["sub", "Make"]
    ]),
    leadTimeByItem: new Map([["part", 7]]),
    periods: [{ id: "w1" }, { id: "w2" }, { id: "w3" }],
    topLevelContributors: new Map([
      [
        makeKey("loc", "w3", "asm"),
        [
          {
            sourceType: "Sales Order",
            salesOrderLineId: "sol1",
            parentItemId: "asm",
            quantity: 3
          }
        ]
      ]
    ]),
    ...overrides
  });
}

// Plans `asm` with the given orders and leaves every other key to Phase 1.
function hookFor(explosions: PlannedSupplyResult["explosions"] | null) {
  const calls: Parameters<NonNullable<BomExplosionInput["planSupply"]>>[0][] =
    [];
  const planSupply: BomExplosionInput["planSupply"] = (args) => {
    calls.push(args);
    return args.itemId === "asm" && explosions ? { explosions } : null;
  };
  return { calls, planSupply };
}

it("explodes a planned order of 5 for a need of 3 at the order's release period", () => {
  const { planSupply } = hookFor([
    { releasePeriodIndex: 1, quantity: 5, contributorPeriodIndex: 2 }
  ]);
  const { bomDerivedDemand, demandContributors } = plannedCase({
    planSupply
  });
  // 5 × 2 per assembly, in w2 (the release), not w3 less the lead time.
  expect([...bomDerivedDemand]).toEqual([[makeKey("loc", "w2", "part"), 10]]);
  expect([...demandContributors]).toEqual([
    [
      makeKey("loc", "w2", "part"),
      [
        {
          sourceType: "Sales Order",
          salesOrderLineId: "sol1",
          parentItemId: "asm",
          quantity: 6,
          perAssemblyQuantity: 2
        }
      ]
    ]
  ]);
});

it("passes a period's contributors to the child once when two orders cover it", () => {
  const { planSupply } = hookFor([
    { releasePeriodIndex: 1, quantity: 5, contributorPeriodIndex: 2 },
    { releasePeriodIndex: 2, quantity: 5, contributorPeriodIndex: 2 }
  ]);
  const { bomDerivedDemand, demandContributors } = plannedCase({
    planSupply
  });
  expect([...bomDerivedDemand]).toEqual([
    [makeKey("loc", "w2", "part"), 10],
    [makeKey("loc", "w3", "part"), 10]
  ]);
  expect([...demandContributors.keys()]).toEqual([
    makeKey("loc", "w2", "part")
  ]);
});

it("visits a key with a buffer policy and no demand, and explodes its order", () => {
  const { calls, planSupply } = hookFor([
    { releasePeriodIndex: 0, quantity: 4, contributorPeriodIndex: 0 }
  ]);
  const { bomDerivedDemand } = plannedCase({
    grossDemand: new Map(),
    planSupply,
    extraPlanningKeys: [makeLocationItemKey("loc", "asm")]
  });
  expect([...bomDerivedDemand]).toEqual([[makeKey("loc", "w1", "part"), 8]]);
  // The child is planned at its own level with its demand complete.
  expect(calls).toEqual([
    {
      locationId: "loc",
      itemId: "asm",
      segmentId: "",
      grossByPeriod: [0, 0, 0],
      supplyByPeriod: [0, 0, 0],
      onHand: 0,
      lowLevelCode: 0
    },
    {
      locationId: "loc",
      itemId: "part",
      segmentId: "",
      grossByPeriod: [8, 0, 0],
      supplyByPeriod: [0, 0, 0],
      onHand: 0,
      lowLevelCode: 1
    }
  ]);
});

it("adds a child's scrap to a planned explosion, except for a made Make to Order child", () => {
  const { planSupply } = hookFor([
    { releasePeriodIndex: 1, quantity: 5, contributorPeriodIndex: 2 }
  ]);
  const { grossDemand, bomDerivedDemand } = plannedCase({
    bomByItem: new Map<string, BomChild[]>([
      [
        "asm",
        [
          { itemId: "part", quantity: 2, methodType: "Pull from Inventory" },
          { itemId: "sub", quantity: 2, methodType: "Make to Order" }
        ]
      ]
    ]),
    scrapRateByItem: new Map([
      ["part", 0.1],
      ["sub", 0.1]
    ]),
    planSupply
  });
  // Target 10 each: the part adds 10 × 0.1 = 1; the sub's own job adds its scrap.
  expect([...bomDerivedDemand]).toEqual([[makeKey("loc", "w2", "part"), 11]]);
  expect(grossDemand.get(makeKey("loc", "w2", "sub"))).toBe(10);
});

it("runs the Phase 1 path for a key the hook returns null for", () => {
  const stocked = {
    onHandByLocationItem: new Map([[makeLocationItemKey("loc", "asm"), 1]]),
    jobSupplyByLocationPeriodItem: new Map([[makeKey("loc", "w2", "asm"), 1]])
  };
  const { calls, planSupply } = hookFor(null);
  const withHook = plannedCase({ ...stocked, planSupply });
  expect(withHook).toEqual(plannedCase(stocked));
  // 3 − 1 on hand − 1 from the job = 1, × 2, one week early for the lead time.
  expect([...withHook.bomDerivedDemand]).toEqual([
    [makeKey("loc", "w2", "part"), 2]
  ]);
  expect(calls[0]).toEqual({
    locationId: "loc",
    itemId: "asm",
    segmentId: "",
    grossByPeriod: [0, 0, 3],
    supplyByPeriod: [0, 1, 0],
    onHand: 1,
    lowLevelCode: 0
  });
});

// A need of 10 for the parent (scrap 10%) is made as a job of 10 + 1 = 11:
// the bought child (2 per, scrap 15%) needs 22 + ceil(3.3) = 26; the made
// Make to Order child gets 11 with no scrap, and its own subjob adds
// ceil(2.2) = 3, so its leaf needs 14. Without rates nothing adds scrap.
it.each([
  ["with scrap rates", true, { bought: 26, made: 11, leaf: 14 }],
  ["without scrap rates (getMethod)", false, { bought: 20, made: 10, leaf: 10 }]
] as const)(
  "explodeBom sizes a raw need's children as job creation does, %s",
  (_name, withRates, expected) => {
    const { grossDemand } = explode({
      grossDemand: new Map([[makeKey("loc", "p1", "parent"), 10]]),
      bomByItem: new Map<string, BomChild[]>([
        [
          "parent",
          [
            {
              itemId: "bought",
              quantity: 2,
              methodType: "Pull from Inventory"
            },
            { itemId: "made", quantity: 1, methodType: "Make to Order" }
          ]
        ],
        [
          "made",
          [{ itemId: "leaf", quantity: 1, methodType: "Pull from Inventory" }]
        ]
      ]),
      replenishmentSystemByItem: new Map([
        ["parent", "Make"],
        ["bought", "Buy"],
        ["made", "Make"],
        ["leaf", "Buy"]
      ]),
      leadTimeByItem: new Map([
        ["bought", 0],
        ["made", 0],
        ["leaf", 0]
      ]),
      scrapRateByItem: withRates
        ? new Map([
            ["parent", 0.1],
            ["bought", 0.15],
            ["made", 0.2]
          ])
        : undefined
    });
    expect({
      bought: grossDemand.get(makeKey("loc", "p1", "bought")),
      made: grossDemand.get(makeKey("loc", "p1", "made")),
      leaf: grossDemand.get(makeKey("loc", "p1", "leaf"))
    }).toEqual(expected);
  }
);
