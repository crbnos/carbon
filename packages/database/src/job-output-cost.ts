// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure reference calculation for manufacturing job output costing, WIP relief,
// signed standard-cost variance capture, project-stripe allocation, and
// period-end normal variance reconciliation. Mirrors the SQL rules in
// `util.receive_job_output` so unit tests and previews share one exact contract.

import { assertBalanced, EPSILON, round, SCALE } from "./precision";

export type JobCostingMethod = "FIFO" | "LIFO" | "Average" | "Standard";

export type JobCompletionMode = "partial" | "final";

export type SupportedUnitWeights = {
  /** Good units completed in this receipt. Must match the cumulative increment. */
  receivedUnits: number;
  /** Identical units still productively in process on the job. */
  remainingInProcessUnits: number;
  /** Optional abnormal loss units excluded from good-unit absorption. */
  abnormalLossUnits?: number;
};

export type JobOutputCostInput = {
  costingMethod: JobCostingMethod;
  plannedQuantity: number;
  priorReceivedQuantity: number;
  cumulativeQuantity: number;
  openingWip: number;
  wipAdditions?: number;
  /** Explicit abnormal loss / scrap cost removed from WIP before absorption. */
  explicitLossWip?: number;
  /** Effective standard unit cost; required when `costingMethod === "Standard"`. */
  standardUnitCost?: number;
  /** Explicit receipt intent; inferred from `cumulativeQuantity >= plannedQuantity` when omitted. */
  completionMode?: JobCompletionMode;
  /** Optional supported unit/operation weights for uneven or partial-yield allocation. */
  supportedWeights?: SupportedUnitWeights;
  /** Optional project stock stripe quantities summing to the increment. */
  stripeQuantities?: readonly number[];
  scale?: number;
};

export type JobOutputCostPlan = {
  effectiveMode: JobCompletionMode;
  incrementQuantity: number;
  eligibleWipPool: number;
  wipRelieved: number;
  closingWip: number;
  outputValue: number;
  /** Signed standard-cost variance (`wipRelieved - outputValue`): positive = unfavorable, negative = favorable. */
  variance: number;
  layerUnitCost: number;
  layerRequired: boolean;
  journalRequired: boolean;
  stripeCosts: number[];
};

export type StandardVarianceAllocationInput = {
  totalUnitsProduced: number;
  unitsSold: number;
  standardUnitCost: number;
  actualCost: number;
  scale?: number;
};

export type StandardVarianceAllocation = {
  unitsRemaining: number;
  baseOutputValue: number;
  baseCogs: number;
  baseEndingInventory: number;
  /** Signed total variance (`actualCost - baseOutputValue`): positive = unfavorable, negative = favorable. */
  totalVariance: number;
  allocatedVarianceToCogs: number;
  allocatedVarianceToInventory: number;
  adjustedCogs: number;
  adjustedEndingInventory: number;
};

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
}

/** Resolves explicit or inferred completion intent for a cumulative receipt. */
export function resolveJobCompletionMode({
  plannedQuantity,
  cumulativeQuantity,
  completionMode
}: {
  plannedQuantity: number;
  cumulativeQuantity: number;
  completionMode?: JobCompletionMode;
}): JobCompletionMode {
  assertFinite(plannedQuantity, "Planned quantity");
  assertFinite(cumulativeQuantity, "Cumulative quantity");
  if (completionMode === "partial") {
    if (cumulativeQuantity >= plannedQuantity - EPSILON) {
      throw new Error(
        `Partial receipt requires cumulative quantity (${cumulativeQuantity}) to be less than planned quantity (${plannedQuantity})`
      );
    }
    return "partial";
  }
  if (completionMode === "final") {
    return "final";
  }
  return cumulativeQuantity >= plannedQuantity - EPSILON ? "final" : "partial";
}

/**
 * Splits `totalValue` across `stripeQuantities` proportionally to each stripe's
 * share of `totalQuantity`, carrying the final rounding remainder to the last
 * stripe so `sum(stripeCosts) === totalValue` at `scale`.
 */
export function splitOutputCostByStripes(
  totalValue: number,
  stripeQuantities: readonly number[],
  scale: number = SCALE
): number[] {
  assertFinite(totalValue, "Output value");
  if (stripeQuantities.length === 0) return [];
  let totalQuantity = 0;
  for (const qty of stripeQuantities) {
    assertFinite(qty, "Stripe quantity");
    if (qty <= 0) {
      throw new Error("Stripe quantities must be greater than 0");
    }
    totalQuantity += qty;
  }
  const result: number[] = [];
  let remaining = round(totalValue, scale);
  for (let i = 0; i < stripeQuantities.length; i++) {
    const cost =
      i === stripeQuantities.length - 1
        ? round(remaining, scale)
        : round((totalValue * stripeQuantities[i]!) / totalQuantity, scale);
    result.push(cost);
    remaining = round(remaining - cost, scale);
  }
  return result;
}

/**
 * Plans WIP relief, finished-goods valuation, signed standard-cost variance,
 * and layer costs for a single cumulative job receipt.
 */
export function planJobOutputCost(
  input: JobOutputCostInput
): JobOutputCostPlan {
  const scale = input.scale ?? SCALE;
  const wipAdditions = input.wipAdditions ?? 0;
  const explicitLossWip = input.explicitLossWip ?? 0;

  assertFinite(input.plannedQuantity, "Planned quantity");
  assertFinite(input.priorReceivedQuantity, "Prior received quantity");
  assertFinite(input.cumulativeQuantity, "Cumulative quantity");
  assertFinite(input.openingWip, "Opening WIP");
  assertFinite(wipAdditions, "WIP additions");
  assertFinite(explicitLossWip, "Explicit loss WIP");

  if (input.plannedQuantity < 0) {
    throw new Error("Planned quantity cannot be negative");
  }
  if (input.priorReceivedQuantity < 0) {
    throw new Error("Prior received quantity cannot be negative");
  }
  if (input.cumulativeQuantity < 0) {
    throw new Error("Cumulative quantity cannot be negative");
  }
  if (input.cumulativeQuantity < input.priorReceivedQuantity - EPSILON) {
    throw new Error(
      `Cumulative quantity (${input.cumulativeQuantity}) cannot be lower than prior received (${input.priorReceivedQuantity})`
    );
  }
  if (explicitLossWip < 0) {
    throw new Error("Explicit loss WIP cannot be negative");
  }

  const availableWip = round(input.openingWip + wipAdditions, scale);
  if (explicitLossWip > Math.max(availableWip, 0) + EPSILON) {
    throw new Error(
      `Explicit loss WIP (${explicitLossWip}) exceeds available WIP (${availableWip})`
    );
  }

  const eligibleWipPool = round(availableWip - explicitLossWip, scale);
  const incrementQuantity = round(
    input.cumulativeQuantity - input.priorReceivedQuantity,
    scale
  );

  // Unchanged cumulative quantity: no physical movement, no layer, WIP stays intact.
  if (incrementQuantity <= EPSILON) {
    const effectiveMode =
      input.completionMode ??
      (input.cumulativeQuantity >= input.plannedQuantity - EPSILON
        ? "final"
        : "partial");
    return {
      effectiveMode,
      incrementQuantity: 0,
      eligibleWipPool,
      wipRelieved: 0,
      closingWip: eligibleWipPool,
      outputValue: 0,
      variance: 0,
      layerUnitCost: 0,
      layerRequired: false,
      journalRequired: false,
      stripeCosts: []
    };
  }

  if (input.costingMethod === "Standard") {
    if (
      input.standardUnitCost === undefined ||
      !Number.isFinite(input.standardUnitCost) ||
      input.standardUnitCost < 0
    ) {
      throw new Error(
        "Standard costing requires a finite non-negative standardUnitCost"
      );
    }
  }

  const effectiveMode = input.supportedWeights
    ? (input.completionMode ??
      (input.supportedWeights.remainingInProcessUnits > EPSILON
        ? "partial"
        : "final"))
    : resolveJobCompletionMode({
        plannedQuantity: input.plannedQuantity,
        cumulativeQuantity: input.cumulativeQuantity,
        completionMode: input.completionMode
      });

  // Determine denominator for partial allocation, refusing unsupported estimates.
  let wipRelieved: number;
  if (eligibleWipPool <= 0) {
    // Zero or negative WIP (e.g. returned outside processing receipt): never
    // transfer negative WIP onto finished goods; keep it in WIP for close.
    wipRelieved = 0;
  } else if (input.supportedWeights) {
    const {
      receivedUnits,
      remainingInProcessUnits,
      abnormalLossUnits = 0
    } = input.supportedWeights;
    assertFinite(receivedUnits, "Supported received units");
    assertFinite(remainingInProcessUnits, "Supported remaining units");
    assertFinite(abnormalLossUnits, "Supported abnormal loss units");
    if (
      receivedUnits <= 0 ||
      remainingInProcessUnits < 0 ||
      abnormalLossUnits < 0
    ) {
      throw new Error(
        "Unsupported completion weights: unit counts must be non-negative with positive received units"
      );
    }
    if (Math.abs(receivedUnits - incrementQuantity) > EPSILON) {
      throw new Error(
        `Supported received units (${receivedUnits}) must match increment quantity (${incrementQuantity})`
      );
    }
    if (effectiveMode === "partial" && remainingInProcessUnits <= EPSILON) {
      throw new Error(
        "Partial allocation requires positive remaining in-process units"
      );
    }
    const supportedDenominator = round(
      receivedUnits + remainingInProcessUnits + abnormalLossUnits,
      scale
    );
    wipRelieved =
      effectiveMode === "final" && abnormalLossUnits <= EPSILON
        ? eligibleWipPool
        : round(
            (eligibleWipPool * receivedUnits) / supportedDenominator,
            scale
          );
  } else if (effectiveMode === "final") {
    // Final receipt sweeps all remaining eligible WIP, carrying any earlier rounding remainder.
    wipRelieved = eligibleWipPool;
  } else {
    const remainingPlanned = round(
      input.plannedQuantity - input.priorReceivedQuantity,
      scale
    );
    if (remainingPlanned <= incrementQuantity + EPSILON) {
      wipRelieved = eligibleWipPool;
    } else {
      wipRelieved = round(
        (eligibleWipPool * incrementQuantity) / remainingPlanned,
        scale
      );
    }
  }

  const closingWip = round(eligibleWipPool - wipRelieved, scale);

  let outputValue: number;
  let variance: number;
  if (input.costingMethod === "Standard") {
    outputValue = round(incrementQuantity * input.standardUnitCost!, scale);
    // Signed variance = eligible actual WIP relieved - standard output value.
    // Positive = unfavorable (debit variance); negative = favorable (credit variance).
    variance = round(wipRelieved - outputValue, scale);
  } else {
    outputValue = wipRelieved;
    variance = 0;
  }

  // Verify the double-entry balance invariant:
  // DR Inventory (+outputValue), CR WIP (-wipRelieved), DR/CR Variance (+variance).
  const debits =
    (outputValue > 0 ? outputValue : 0) + (variance > 0 ? variance : 0);
  const credits =
    (wipRelieved > 0 ? wipRelieved : 0) + (variance < 0 ? -variance : 0);
  assertBalanced(debits, credits, EPSILON, "Job output receipt");

  const stripeQuantities = input.stripeQuantities ?? [incrementQuantity];
  const stripeSum = stripeQuantities.reduce((sum, q) => sum + q, 0);
  if (Math.abs(stripeSum - incrementQuantity) > EPSILON) {
    throw new Error(
      `Stripe quantities (${stripeSum}) must equal increment quantity (${incrementQuantity})`
    );
  }
  const stripeCosts = splitOutputCostByStripes(
    outputValue,
    stripeQuantities,
    scale
  );

  const layerUnitCost =
    input.costingMethod === "Standard"
      ? round(input.standardUnitCost!, scale)
      : round(outputValue / incrementQuantity, scale);

  return {
    effectiveMode,
    incrementQuantity,
    eligibleWipPool,
    wipRelieved,
    closingWip,
    outputValue,
    variance,
    layerUnitCost,
    layerRequired: true,
    journalRequired:
      Math.abs(outputValue) > EPSILON ||
      Math.abs(wipRelieved) > EPSILON ||
      Math.abs(variance) > EPSILON,
    stripeCosts
  };
}

/**
 * Reconciles a normal production variance between ending inventory and COGS at
 * a reporting date, separate from initial variance capture at job receipt.
 */
export function allocateStandardCostVariance(
  input: StandardVarianceAllocationInput
): StandardVarianceAllocation {
  const scale = input.scale ?? SCALE;
  assertFinite(input.totalUnitsProduced, "Total units produced");
  assertFinite(input.unitsSold, "Units sold");
  assertFinite(input.standardUnitCost, "Standard unit cost");
  assertFinite(input.actualCost, "Actual cost");

  if (input.totalUnitsProduced <= 0) {
    throw new Error("Total units produced must be greater than 0");
  }
  if (
    input.unitsSold < 0 ||
    input.unitsSold > input.totalUnitsProduced + EPSILON
  ) {
    throw new Error("Units sold must be between 0 and total units produced");
  }
  if (input.standardUnitCost < 0) {
    throw new Error("Standard unit cost cannot be negative");
  }

  const unitsRemaining = round(
    input.totalUnitsProduced - input.unitsSold,
    scale
  );
  const baseOutputValue = round(
    input.totalUnitsProduced * input.standardUnitCost,
    scale
  );
  const baseCogs = round(input.unitsSold * input.standardUnitCost, scale);
  const baseEndingInventory = round(
    unitsRemaining * input.standardUnitCost,
    scale
  );
  const totalVariance = round(input.actualCost - baseOutputValue, scale);
  const allocatedVarianceToCogs = round(
    (totalVariance * input.unitsSold) / input.totalUnitsProduced,
    scale
  );
  const allocatedVarianceToInventory = round(
    totalVariance - allocatedVarianceToCogs,
    scale
  );

  return {
    unitsRemaining,
    baseOutputValue,
    baseCogs,
    baseEndingInventory,
    totalVariance,
    allocatedVarianceToCogs,
    allocatedVarianceToInventory,
    adjustedCogs: round(baseCogs + allocatedVarianceToCogs, scale),
    adjustedEndingInventory: round(
      baseEndingInventory + allocatedVarianceToInventory,
      scale
    )
  };
}
