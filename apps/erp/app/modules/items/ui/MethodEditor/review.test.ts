// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import { applyChanges } from "./apply-changes";
import { reviewDiff } from "./review";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

const head: MethodDocument = {
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 3,
    status: "Draft",
    itemId: "ASSY",
    readableId: "ASSY",
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      row("op10", { order: 1, description: "Cut", processId: "SAW" })
    ],
    step: [
      row("s1", { operationId: "op10", sortOrder: 1, name: "Saw" }),
      row("s2", { operationId: "op10", sortOrder: 2, name: "Deburr" })
    ],
    slide: [],
    parameter: [],
    tool: [],
    material: []
  },
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  kitContents: new Map(),
  labels: {
    items: {},
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {}
  }
};

const stepStatuses = (diff: ReturnType<typeof reviewDiff>) =>
  diff.operations.flatMap((op) =>
    (op.children?.steps ?? []).map((step) => ({
      status: step.status,
      name: (step.after ?? step.before)?.name
    }))
  );

describe("reviewDiff", () => {
  // The review must read as what the user did: a rename is an edit of the
  // same step, not a step removed and another added.
  it("shows a renamed step as modified and a deleted one as removed", () => {
    const working = applyChanges(head, [
      {
        op: "update",
        entity: "step",
        lineageId: "L-s1",
        fields: { name: "Cut to length" }
      },
      { op: "delete", entity: "step", lineageId: "L-s2" }
    ]);
    expect(stepStatuses(reviewDiff(head, working))).toEqual([
      { status: "modified", name: "Cut to length" },
      { status: "removed", name: "Deburr" }
    ]);
  });

  it("shows nothing changed when the changes are taken back", () => {
    const diff = reviewDiff(head, applyChanges(head, []));
    expect(diff.operations.map((op) => op.status)).toEqual(["unchanged"]);
    expect(stepStatuses(diff).map((s) => s.status)).toEqual([
      "unchanged",
      "unchanged"
    ]);
  });

  // The review names a process as the picker does; the saved method keeps its id.
  it("shows a changed process by name, and a labelled one that stayed as unchanged", () => {
    const labels = {
      processId: new Map([
        ["SAW", "Saw"],
        ["LASER", "Laser"]
      ])
    };
    const op = (diff: ReturnType<typeof reviewDiff>) => diff.operations[0];
    const changed = op(
      reviewDiff(
        head,
        applyChanges(head, [
          {
            op: "update",
            entity: "operation",
            lineageId: "L-op10",
            fields: { processId: "LASER" }
          }
        ]),
        labels
      )
    );
    expect(changed?.status).toBe("modified");
    expect(changed?.before?.processId).toBe("Saw");
    expect(changed?.after?.processId).toBe("Laser");
    expect(op(reviewDiff(head, applyChanges(head, []), labels))?.status).toBe(
      "unchanged"
    );
  });
});
