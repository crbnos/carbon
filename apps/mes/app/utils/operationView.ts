// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { jobOperationBatchStatus } from "@carbon/database/lifecycle";

/**
 * The view resolver (Workstream C). A pure mapping from an operation's classification
 * (`operationType`) to the execution view the operator should land on. The MES operation
 * route calls this and renders the matching component, so a single route + deep link
 * survives a type change. See .ai/specs/implemented/2026-07-20-operation-type-consolidation.md
 * and .ai/specs/implemented/2026-07-14-mes-execution-views.md §5.1. A Process operation
 * with steps opens the guided view.
 *
 * Tracking type is orthogonal — it decides per-unit vs. batch cadence *inside* a view,
 * never which view.
 */
export type OperationType =
  | "Process"
  | "Assembly"
  | "Inspection"
  | "Outside Processing";

export type OperationView = "operation" | "assembly" | "inspection" | "guided";

/** What decides the view besides the type. The routes read it with the ownership check. */
export type OperationViewFacts = {
  /** The operation has a step an engineer wrote. Containment steps do not count. */
  hasSteps?: boolean;
  /** The operation belongs to a batch on the floor: Active or Completing. */
  batchReleased?: boolean;
};

/**
 * Resolve the view for an operation type. Anything unrecognized — including
 * `null`/`undefined` — falls back to the Operation view, so the route is always safe
 * to open (ADR-0001). A Process operation opens the guided view when it has steps and
 * no batch on the floor; batch mode lives on the Operation view. `Outside Processing`
 * maps to the Operation view, but subcontracted work runs at the supplier: the
 * operation and start routes refuse it before any view renders.
 */
export function resolveOperationView(
  type: OperationType | null | undefined,
  facts: OperationViewFacts = {}
): OperationView {
  switch (type) {
    case "Assembly":
      return "assembly";
    case "Inspection":
      return "inspection";
    case "Process":
      return facts.hasSteps && !facts.batchReleased ? "guided" : "operation";
    default:
      return "operation";
  }
}

/**
 * The view facts from the ownership read. A batch whose status did not load
 * counts as on the floor, so the operation stays on the Operation route, which
 * refuses it with a message.
 */
export function operationViewFacts(input: {
  batchId: string | null;
  batchStatus: string | null;
  authoredStepCount: number;
}): Required<OperationViewFacts> {
  const batchReleased = input.batchId
    ? input.batchStatus === null ||
      jobOperationBatchStatus.is("released", input.batchStatus)
    : false;
  return { hasSteps: input.authoredStepCount > 0, batchReleased };
}

/**
 * Subcontracted work runs at the supplier, never on the shop floor. The boards
 * hide it (get_active_job_operations_by_location); the operation view, the start
 * route and the timer Start (`startOperationTimer`) refuse it with this message.
 */
export { OUTSIDE_PROCESSING_REFUSAL } from "@carbon/lib/production/shop-floor";
