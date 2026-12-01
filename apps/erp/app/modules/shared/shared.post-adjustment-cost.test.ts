// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, test } from "vitest";
import { computeCurrentUnitCost } from "~/modules/shared/shared.service";

const layer = (
  quantity: number,
  remainingQuantity: number,
  cost: number,
  appliedChildCost = 0
) => ({ quantity, remainingQuantity, cost, appliedChildCost });

test("Standard items use standardCost", () => {
  expect(
    computeCurrentUnitCost(
      { costingMethod: "Standard", unitCost: 3, standardCost: 5 },
      [layer(100, 100, 1000)]
    )
  ).toEqual(5);
});

test("FIFO uses the weighted average of open layers", () => {
  // 60 remaining @ $10 and 50 remaining @ $12 → (600 + 600) / 110
  expect(
    computeCurrentUnitCost(
      { costingMethod: "FIFO", unitCost: 1, standardCost: 0 },
      [layer(100, 60, 1000), layer(50, 50, 600)]
    )
  ).toEqual(1200 / 110);
});

test("FIFO includes applied adjustment children in the layer cost", () => {
  // base layer qty 100 cost $1000 + $55 applied child → effective $10.55/unit
  expect(
    computeCurrentUnitCost(
      { costingMethod: "FIFO", unitCost: 1, standardCost: 0 },
      [layer(100, 60, 1000, 55)]
    )
  ).toEqual(10.55);
});

test("zero-quantity and fully-consumed layers are skipped", () => {
  expect(
    computeCurrentUnitCost(
      { costingMethod: "LIFO", unitCost: 9, standardCost: 0 },
      [layer(0, 0, 500), layer(10, 0, 100), layer(10, 10, 100)]
    )
  ).toEqual(10);
});
