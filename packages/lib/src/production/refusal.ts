// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// How a shared shop-floor write (a completion, a material issue, a step
// record) refuses. The MES words it as a toast; the ERP's operations return it
// as an error whose `code`, the same name, an API caller can act on.

import { abilityBlockRefusal } from "./ability";
import {
  OPERATION_NOT_FOUND,
  SELECT_UNIT_FIRST,
  UNIT_CHECK_FAILED,
  type WorkUnit
} from "./work-unit-resolve";

export type FloorRefusalCode =
  /** A serial part, and the write names no open unit: name one. */
  | "UnitRequired"
  /** The named unit can't be worked here (done, on hold, another job). */
  | "UnitNotOpen"
  /** The operator lacks the process's ability, and its policy blocks. */
  | "AbilityRequired"
  /** A work-center rule blocks the write until it is acknowledged. */
  | "RuleBlocked"
  /** The material's requirement is already issued: confirm to issue more. */
  | "OverIssue"
  /** The company requires tracked materials scanned in before completion. */
  | "ScansRequired";

export type FloorRefusal = {
  ok: false;
  category:
    | "validation"
    | "forbidden"
    | "notFound"
    | "rule"
    | "conflict"
    | "internal";
  code?: FloorRefusalCode;
  /** Written for the operator. */
  message: string;
  cause?: unknown;
  /**
   * Set on every unit refusal (`unitRefusal`): true when the MES screen
   * answers it by asking for the unit.
   */
  pickUnit?: boolean;
  /** `RuleBlocked`: the rules that block, for a screen that asks to acknowledge them. */
  ruleBlock?: RuleBlock;
};

/** The work-center rules a write breaks (`workCenterMaterialBlock` in `@carbon/ee`). */
export type RuleBlock = {
  violations: { message?: string }[];
  ruleNames: Record<string, string>;
};

export const floorRefusal = (
  category: FloorRefusal["category"],
  message: string,
  extra: Pick<FloorRefusal, "code" | "cause" | "ruleBlock" | "pickUnit"> = {}
): FloorRefusal => ({ ok: false, category, message, ...extra });

/** A `resolveWorkUnit` refusal. */
export function unitRefusal(
  work: Extract<WorkUnit, { kind: "refuse" }>
): FloorRefusal {
  const { pickUnit } = work;
  if (work.message === OPERATION_NOT_FOUND) {
    return floorRefusal("notFound", work.message, { pickUnit });
  }
  if (work.message === UNIT_CHECK_FAILED) {
    return floorRefusal("internal", work.message, { pickUnit });
  }
  return floorRefusal("rule", work.message, {
    code: work.message === SELECT_UNIT_FIRST ? "UnitRequired" : "UnitNotOpen",
    pickUnit
  });
}

/** The ability gate every write at an operation runs; null when it may go ahead. */
export async function abilityRefusal(
  ...args: Parameters<typeof abilityBlockRefusal>
): Promise<FloorRefusal | null> {
  const message = await abilityBlockRefusal(...args);
  return message
    ? floorRefusal("forbidden", message, { code: "AbilityRequired" })
    : null;
}

/**
 * The ERP's `issue` posting: the MES calls it over HTTP, the ERP in process.
 * Declared here, not imported: `@carbon/api` reaches this package through
 * `@carbon/auth`. Each app's adapter only compiles while this fits the real
 * contract: the ERP's `floorWriteDeps` passes it to `issueMaterial`, and the
 * MES's `issuePosting` to `erpPosting("issue", …)`.
 */
export type IssuePosting =
  | {
      type: "partToOperation";
      id: string;
      itemId: string;
      quantity: number;
      adjustmentType: "Set Quantity" | "Positive Adjmt." | "Negative Adjmt.";
      materialId?: string;
      jobOperationStepId?: string;
      refuseOverIssue?: boolean;
      /** A step backflush: the material's quantityIssued once this unit is issued. */
      maxQuantityIssued?: number;
    }
  | {
      type: "trackedEntitiesToOperation";
      materialId?: string;
      jobOperationId?: string;
      itemId?: string;
      parentTrackedEntityId: string;
      children: { trackedEntityId: string; quantity: number }[];
      jobOperationStepId?: string;
      unitNumber?: number;
      overrideExpired?: boolean;
      overrideReason?: string;
      allowOverIssue?: boolean;
    }
  | {
      type: "jobOperationBatchComplete" | "jobOperationSerialComplete";
      jobOperationId: string;
      trackedEntityId: string;
      quantity: number;
      notes?: string;
      setupProductionEventId?: string;
      laborProductionEventId?: string;
      machineProductionEventId?: string;
    };

/**
 * A refused posting, as `@carbon/api`'s `ServiceError` gives it in either
 * app. Declared here, not imported (see `IssuePosting`).
 */
export type PostingError = {
  message: string;
  category: string;
  /** The issue posting's `OverIssue` refusal: the requirement is filled. */
  overIssue?: unknown;
};

export type PostIssue = (input: IssuePosting) => Promise<{
  data: { [key: string]: unknown } | null;
  error: PostingError | null;
}>;

const PASSED_ON = new Set<string>([
  "validation",
  "forbidden",
  "notFound",
  "rule",
  "conflict"
] satisfies FloorRefusal["category"][]);

/**
 * A refused posting, with the posting's own message (`fallback` when it has
 * none). A refusal the caller can act on keeps its category; anything else is
 * a failure.
 */
export function postingRefusal(
  error: PostingError,
  fallback: string
): FloorRefusal {
  if (error.overIssue === true) {
    return floorRefusal("conflict", error.message, {
      code: "OverIssue",
      cause: error
    });
  }
  if (PASSED_ON.has(error.category)) {
    return floorRefusal(
      error.category as FloorRefusal["category"],
      error.message || fallback,
      { cause: error }
    );
  }
  return floorRefusal("internal", error.message || fallback, { cause: error });
}
