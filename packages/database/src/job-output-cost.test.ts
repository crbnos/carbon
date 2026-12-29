// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { replayReliefs } from "./cost-relief.ts";
import {
  allocateStandardCostVariance,
  planJobOutputCost,
  resolveJobCompletionMode,
  splitOutputCostByStripes
} from "./job-output-cost.ts";
import { sumAtScale } from "./precision.ts";

describe("planJobOutputCost", () => {
  it("splits $100 processing across 5 partial and 5 final identical units, leaving $50 then $0 in WIP", () => {
    const first = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 5,
      openingWip: 0,
      wipAdditions: 100
    });
    expect(first).toEqual({
      effectiveMode: "partial",
      incrementQuantity: 5,
      eligibleWipPool: 100,
      wipRelieved: 50,
      closingWip: 50,
      outputValue: 50,
      variance: 0,
      layerUnitCost: 10,
      layerRequired: true,
      journalRequired: true,
      stripeCosts: [50]
    });

    const second = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 5,
      cumulativeQuantity: 10,
      openingWip: first.closingWip,
      wipAdditions: 0
    });
    expect(second).toEqual({
      effectiveMode: "final",
      incrementQuantity: 5,
      eligibleWipPool: 50,
      wipRelieved: 50,
      closingWip: 0,
      outputValue: 50,
      variance: 0,
      layerUnitCost: 10,
      layerRequired: true,
      journalRequired: true,
      stripeCosts: [50]
    });

    // Replay the two FIFO layers through a complete sale of all 10 units.
    const { costByKey, remainingById } = replayReliefs({
      events: [
        {
          kind: "layer",
          itemId: "assy",
          layer: {
            id: "receipt-1",
            quantity: first.incrementQuantity,
            cost: first.outputValue,
            remainingQuantity: first.incrementQuantity,
            trackedEntityId: null,
            children: []
          }
        },
        {
          kind: "layer",
          itemId: "assy",
          layer: {
            id: "receipt-2",
            quantity: second.incrementQuantity,
            cost: second.outputValue,
            remainingQuantity: second.incrementQuantity,
            trackedEntityId: null,
            children: []
          }
        },
        {
          kind: "relief",
          key: "sale-all-10",
          itemId: "assy",
          quantity: 10,
          trackedEntityIds: []
        }
      ],
      methodByItem: new Map([["assy", "FIFO"]]),
      fallbackUnitCostByItem: new Map([["assy", 999]])
    });
    expect(costByKey.get("sale-all-10")).toBe(100);
    expect(remainingById.get("receipt-1")).toBe(0);
    expect(remainingById.get("receipt-2")).toBe(0);
  });

  it("handles final short yield of 5 good units without leaving phantom WIP", () => {
    // Normal yield policy: all eligible normal WIP absorbed into the 5 final good units.
    const normalYield = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 5,
      openingWip: 100,
      completionMode: "final"
    });
    expect(normalYield.effectiveMode).toBe("final");
    expect(normalYield.wipRelieved).toBe(100);
    expect(normalYield.outputValue).toBe(100);
    expect(normalYield.layerUnitCost).toBe(20);
    expect(normalYield.closingWip).toBe(0);

    // Explicit abnormal loss policy: 5 lost units' $50 removed from WIP before good absorption.
    const withAbnormalLoss = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 5,
      openingWip: 100,
      explicitLossWip: 50,
      completionMode: "final"
    });
    expect(withAbnormalLoss.eligibleWipPool).toBe(50);
    expect(withAbnormalLoss.wipRelieved).toBe(50);
    expect(withAbnormalLoss.outputValue).toBe(50);
    expect(withAbnormalLoss.layerUnitCost).toBe(10);
    expect(withAbnormalLoss.closingWip).toBe(0);
  });

  it.each([
    { actual: 80, expectedVariance: -20, label: "favorable" },
    { actual: 100, expectedVariance: 0, label: "exact" },
    { actual: 120, expectedVariance: 20, label: "unfavorable" }
  ])(
    "values 10 standard-cost units @ $10 with $label actual $$actual ($expectedVariance variance)",
    ({ actual, expectedVariance }) => {
      const plan = planJobOutputCost({
        costingMethod: "Standard",
        plannedQuantity: 10,
        priorReceivedQuantity: 0,
        cumulativeQuantity: 10,
        openingWip: actual,
        standardUnitCost: 10
      });
      expect(plan.outputValue).toBe(100);
      expect(plan.wipRelieved).toBe(actual);
      expect(plan.variance).toBe(expectedVariance);
      expect(plan.closingWip).toBe(0);
      expect(plan.layerUnitCost).toBe(10);
      expect(plan.layerRequired).toBe(true);
    }
  );

  it("carries repeating-decimal rounding remainder cleanly to the final receipt", () => {
    const first = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 3,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 1,
      openingWip: 100
    });
    const second = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 3,
      priorReceivedQuantity: 1,
      cumulativeQuantity: 2,
      openingWip: first.closingWip
    });
    const third = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 3,
      priorReceivedQuantity: 2,
      cumulativeQuantity: 3,
      openingWip: second.closingWip
    });
    expect(first.outputValue).toBe(33.33333);
    expect(second.outputValue).toBe(33.33334);
    expect(third.outputValue).toBe(33.33333);
    expect(
      sumAtScale([first.outputValue, second.outputValue, third.outputValue], 5)
    ).toBe(100);
    expect(third.closingWip).toBe(0);
  });

  it("keeps legitimate zero-cost and negative-WIP return receipts explicitly covered by layers", () => {
    // Legitimate zero-cost output still requires a 0-cost layer.
    const zeroCost = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 5,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 5,
      openingWip: 0
    });
    expect(zeroCost.outputValue).toBe(0);
    expect(zeroCost.wipRelieved).toBe(0);
    expect(zeroCost.layerRequired).toBe(true);
    expect(zeroCost.journalRequired).toBe(false);
    expect(zeroCost.stripeCosts).toEqual([0]);

    // Returned supplier receipt leaving -$5 in WIP: negative WIP stays in WIP for close,
    // while the final 5 physical units still receive an explicit 0-cost layer.
    const partial = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 5,
      openingWip: 30
    });
    expect(partial.outputValue).toBe(15);
    expect(partial.closingWip).toBe(15);

    const afterReturn = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 5,
      cumulativeQuantity: 10,
      openingWip: partial.closingWip,
      wipAdditions: -20
    });
    expect(afterReturn.eligibleWipPool).toBe(-5);
    expect(afterReturn.wipRelieved).toBe(0);
    expect(afterReturn.outputValue).toBe(0);
    expect(afterReturn.closingWip).toBe(-5);
    expect(afterReturn.layerRequired).toBe(true);
    expect(afterReturn.journalRequired).toBe(false);
  });

  it("handles standard-cost receipt when WIP is negative from a return without distorting FG", () => {
    const plan = planJobOutputCost({
      costingMethod: "Standard",
      plannedQuantity: 10,
      priorReceivedQuantity: 5,
      cumulativeQuantity: 10,
      openingWip: -5,
      standardUnitCost: 10
    });
    // Finished goods enters at standard $50; negative WIP (-$5) stays in WIP for close;
    // favorable receipt variance is -$50.
    expect(plan.wipRelieved).toBe(0);
    expect(plan.closingWip).toBe(-5);
    expect(plan.outputValue).toBe(50);
    expect(plan.variance).toBe(-50);
    expect(plan.journalRequired).toBe(true);
  });

  it("treats unchanged cumulative quantity as a no-op that preserves WIP", () => {
    const noop = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 5,
      cumulativeQuantity: 5,
      openingWip: 50
    });
    expect(noop.incrementQuantity).toBe(0);
    expect(noop.wipRelieved).toBe(0);
    expect(noop.closingWip).toBe(50);
    expect(noop.layerRequired).toBe(false);
    expect(noop.journalRequired).toBe(false);
  });

  it("allocates operation-specific supported weights and refuses unsupported completion estimates", () => {
    // 5 received, 3 still in process, 2 abnormal loss -> 5/10 of $100 = $50 relieved, $50 left in WIP.
    const weighted = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 10,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 5,
      openingWip: 100,
      supportedWeights: {
        receivedUnits: 5,
        remainingInProcessUnits: 3,
        abnormalLossUnits: 2
      }
    });
    expect(weighted.outputValue).toBe(50);
    expect(weighted.closingWip).toBe(50);

    // Unsupported weight mismatches are refused.
    expect(() =>
      planJobOutputCost({
        costingMethod: "FIFO",
        plannedQuantity: 10,
        priorReceivedQuantity: 0,
        cumulativeQuantity: 5,
        openingWip: 100,
        supportedWeights: {
          receivedUnits: 4,
          remainingInProcessUnits: 6
        }
      })
    ).toThrow(/must match increment quantity/);

    expect(() =>
      planJobOutputCost({
        costingMethod: "FIFO",
        plannedQuantity: 10,
        priorReceivedQuantity: 0,
        cumulativeQuantity: 5,
        openingWip: 100,
        completionMode: "partial",
        supportedWeights: {
          receivedUnits: 5,
          remainingInProcessUnits: 0
        }
      })
    ).toThrow(/positive remaining in-process units/);

    // Lowering cumulative quantity is refused.
    expect(() =>
      planJobOutputCost({
        costingMethod: "FIFO",
        plannedQuantity: 10,
        priorReceivedQuantity: 5,
        cumulativeQuantity: 4,
        openingWip: 50
      })
    ).toThrow(/cannot be lower than prior received/);

    // Partial intent at or above planned quantity is refused.
    expect(() =>
      resolveJobCompletionMode({
        plannedQuantity: 10,
        cumulativeQuantity: 10,
        completionMode: "partial"
      })
    ).toThrow(/Partial receipt requires cumulative quantity/);

    // Standard costing without a valid standard unit cost is refused.
    expect(() =>
      planJobOutputCost({
        costingMethod: "Standard",
        plannedQuantity: 10,
        priorReceivedQuantity: 0,
        cumulativeQuantity: 10,
        openingWip: 100
      })
    ).toThrow(/non-negative standardUnitCost/);

    // NaN / invalid numbers are refused.
    expect(() =>
      planJobOutputCost({
        costingMethod: "FIFO",
        plannedQuantity: Number.NaN,
        priorReceivedQuantity: 0,
        cumulativeQuantity: 5,
        openingWip: 100
      })
    ).toThrow(/must be a finite number/);
  });

  it("splits output cost across project stripes carrying the rounding remainder to the final stripe", () => {
    const plan = planJobOutputCost({
      costingMethod: "FIFO",
      plannedQuantity: 3,
      priorReceivedQuantity: 0,
      cumulativeQuantity: 3,
      openingWip: 98,
      stripeQuantities: [2, 1]
    });
    expect(plan.stripeCosts).toEqual([65.33333, 32.66667]);
    expect(sumAtScale(plan.stripeCosts, 5)).toBe(98);

    expect(() => splitOutputCostByStripes(100, [0, 1])).toThrow(
      /must be greater than 0/
    );
  });
});

describe("allocateStandardCostVariance", () => {
  it("allocates $20 unfavorable normal variance on 10 units @ $10 standard when 4 are sold ($8 COGS, $12 inventory)", () => {
    const partialSale = allocateStandardCostVariance({
      totalUnitsProduced: 10,
      unitsSold: 4,
      standardUnitCost: 10,
      actualCost: 120
    });
    expect(partialSale).toEqual({
      unitsRemaining: 6,
      baseOutputValue: 100,
      baseCogs: 40,
      baseEndingInventory: 60,
      totalVariance: 20,
      allocatedVarianceToCogs: 8,
      allocatedVarianceToInventory: 12,
      adjustedCogs: 48,
      adjustedEndingInventory: 72
    });
  });

  it("leaves zero base and adjusted finished goods when all 10 units are sold (favorable, exact, unfavorable)", () => {
    for (const actualCost of [80, 100, 120]) {
      const allSold = allocateStandardCostVariance({
        totalUnitsProduced: 10,
        unitsSold: 10,
        standardUnitCost: 10,
        actualCost
      });
      expect(allSold.unitsRemaining).toBe(0);
      expect(allSold.baseEndingInventory).toBe(0);
      expect(allSold.adjustedEndingInventory).toBe(0);
      expect(allSold.baseCogs).toBe(100);
      expect(allSold.allocatedVarianceToCogs).toBe(actualCost - 100);
      expect(allSold.allocatedVarianceToInventory).toBe(0);
      expect(allSold.adjustedCogs).toBe(actualCost);
    }
  });

  it("handles favorable variance on partial sales and carries rounding remainder to inventory", () => {
    const favorable = allocateStandardCostVariance({
      totalUnitsProduced: 3,
      unitsSold: 1,
      standardUnitCost: 10,
      actualCost: 20
    });
    expect(favorable.totalVariance).toBe(-10);
    expect(favorable.allocatedVarianceToCogs).toBe(-3.33333);
    expect(favorable.allocatedVarianceToInventory).toBe(-6.66667);
    expect(
      sumAtScale(
        [
          favorable.allocatedVarianceToCogs,
          favorable.allocatedVarianceToInventory
        ],
        5
      )
    ).toBe(-10);
    expect(
      sumAtScale([favorable.adjustedCogs, favorable.adjustedEndingInventory], 5)
    ).toBe(20);
  });

  it("refuses zero production or out-of-range sales", () => {
    expect(() =>
      allocateStandardCostVariance({
        totalUnitsProduced: 0,
        unitsSold: 0,
        standardUnitCost: 10,
        actualCost: 0
      })
    ).toThrow(/must be greater than 0/);
    expect(() =>
      allocateStandardCostVariance({
        totalUnitsProduced: 10,
        unitsSold: 11,
        standardUnitCost: 10,
        actualCost: 100
      })
    ).toThrow(/between 0 and total units produced/);
  });
});
