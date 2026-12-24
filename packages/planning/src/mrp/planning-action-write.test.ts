// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { PlanningActionCandidate } from "./planning-action-types";
import {
  diffPlanningActions,
  type ExistingPlanningAction,
  groupPatchUpdates,
  planningActionChanges
} from "./planning-action-write";

describe("groupPatchUpdates", () => {
  // One UPDATE per row was thousands of round trips on the weekly roll.
  it("writes trigger values as JSON and a cleared value as null", () => {
    expect(
      groupPatchUpdates([
        {
          id: "a1",
          patch: { triggerValues: { reorderPoint: 5 }, reason: null }
        },
        {
          id: "a2",
          patch: { triggerValues: null, reason: "Below reorder point" }
        }
      ])
    ).toEqual([
      {
        columns: ["reason", "triggerValues"],
        rows: [
          ["a1", null, '{"reorderPoint":5}'],
          ["a2", "Below reorder point", null]
        ]
      }
    ]);
  });

  it("refuses a patch column it has no type for", () => {
    expect(() =>
      groupPatchUpdates([
        { id: "a1", patch: { periodId: "p2" } },
        { id: "a2", patch: { bogus: 1 } }
      ])
    ).toThrow(/bogus/);
  });
});

describe("diffPlanningActions on a re-run", () => {
  // A run writes the actions it computes; the next run with the same inputs
  // reads them back and must change nothing. The common rows written before
  // the segment existed read back with segment '' and no owners.
  it("changes nothing on a second run with the same segmented and Transfer inputs", () => {
    const base: PlanningActionCandidate = {
      itemId: "i1",
      locationId: "l1",
      periodId: "p1",
      type: "Order",
      suggestedQuantity: 7,
      suggestedDate: "2026-10-05",
      horizonDate: "2026-10-05",
      latestOrderDate: "2026-10-05",
      isASAP: false,
      purchaseOrderLineId: null,
      jobId: null,
      plannedOrderId: null,
      requiresManualAction: false,
      supplierId: null,
      policyName: "Lot-for-Lot",
      reason: null,
      triggerValues: null,
      assignee: null
    };
    const candidates: PlanningActionCandidate[] = [
      { ...base, planningSegmentId: "", policyName: "Fixed Reorder Quantity" },
      { ...base, planningSegmentId: "prj_1" },
      {
        ...base,
        type: "Transfer",
        planningSegmentId: "prj_1",
        suggestedQuantity: 8,
        latestOrderDate: null,
        policyName: null,
        reason: "Common stock not needed within the horizon",
        fromProjectId: null,
        toProjectId: "prj_1"
      }
    ];
    const stored: ExistingPlanningAction[] = candidates.map((c, i) => ({
      ...c,
      id: `a${i}`,
      type: c.type,
      status: "Open",
      assigneeOverridden: false,
      planningSegmentId: c.planningSegmentId ?? "",
      fromProjectId: c.fromProjectId ?? null,
      toProjectId: c.toProjectId ?? null
    }));

    const diff = diffPlanningActions({
      existing: stored,
      candidates,
      toleranceDays: 7,
      periods: [{ id: "p1" }]
    });
    expect(diff).toEqual({ inserts: [], updates: [], deleteIds: [] });
  });
});

describe("planningActionChanges", () => {
  const candidate: PlanningActionCandidate = {
    itemId: "i1",
    locationId: "l1",
    periodId: "p1",
    type: "Order",
    suggestedQuantity: 10,
    suggestedDate: "2027-01-08",
    horizonDate: "2027-01-08",
    latestOrderDate: "2027-01-01",
    isASAP: false,
    purchaseOrderLineId: null,
    jobId: null,
    plannedOrderId: null,
    requiresManualAction: false,
    supplierId: "s1",
    policyName: "Fixed Reorder Quantity",
    reason: "Below reorder point",
    triggerValues: null,
    assignee: null
  };
  const stored = (
    id: string,
    over: Partial<ExistingPlanningAction> = {}
  ): ExistingPlanningAction => ({
    ...candidate,
    id,
    status: "Open",
    assigneeOverridden: false,
    planningSegmentId: "",
    fromProjectId: null,
    toProjectId: null,
    ...over
  });

  it("logs a created action with the id its insert returned, and a deleted one as it was", () => {
    const changes = planningActionChanges({
      existing: [stored("gone", { type: "Cancel", status: "Dismissed" })],
      diff: { inserts: [candidate], updates: [], deleteIds: ["gone"] },
      insertedIds: ["new"]
    });
    expect(changes).toMatchObject([
      {
        change: "Created",
        planningActionId: "new",
        status: "Open",
        suggestedQuantity: 10,
        reason: "Below reorder point",
        fieldChanges: null
      },
      {
        change: "Deleted",
        planningActionId: "gone",
        type: "Cancel",
        status: "Dismissed",
        fieldChanges: null
      }
    ]);
  });

  // The audit trail: what each column was, and what the run made it.
  it("logs every column an update changed, from and to, and the action as the run left it", () => {
    const [change] = planningActionChanges({
      existing: [stored("a", { status: "Dismissed" })],
      diff: {
        inserts: [],
        updates: [
          { id: "a", patch: { status: "Open", suggestedQuantity: 14 } }
        ],
        deleteIds: []
      },
      insertedIds: []
    });
    expect(change).toMatchObject({
      change: "Updated",
      status: "Open",
      suggestedQuantity: 14,
      routine: false,
      fieldChanges: {
        status: { from: "Dismissed", to: "Open" },
        suggestedQuantity: { from: 10, to: 14 }
      }
    });
  });

  // A week roll moves every action's week and dates: kept, but marked, and
  // last, so a run past the log's limit loses those first.
  it("marks an update of only the week, horizon, order-by date or owner as routine, and puts it last", () => {
    const changes = planningActionChanges({
      existing: [stored("roll"), stored("real"), stored("gone")],
      diff: {
        inserts: [],
        updates: [
          {
            id: "roll",
            patch: { periodId: "p2", latestOrderDate: "2027-01-02" }
          },
          { id: "real", patch: { periodId: "p2", suggestedQuantity: 3 } }
        ],
        deleteIds: ["gone"]
      },
      insertedIds: []
    });
    expect(
      changes.map((change) => [change.planningActionId, change.routine])
    ).toEqual([
      ["real", false],
      ["gone", false],
      ["roll", true]
    ]);
  });
});
