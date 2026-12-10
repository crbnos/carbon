// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import { applyChanges } from "./apply-changes";
import { buildOutline, dropChange, duplicateStepChanges } from "./outline";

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
    revision: 1,
    status: "Draft",
    itemId: "ASSY",
    readableId: "ASSY",
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      row("op20", { order: 2, description: "Join", makeMethodId: "mm" }),
      row("op10", { order: 1, description: "Cut", makeMethodId: "mm" })
    ],
    step: [
      row("s2", { operationId: "op10", sortOrder: 2, name: "Deburr" }),
      row("s1", { operationId: "op10", sortOrder: 1, name: "Saw" }),
      row("s3", { operationId: "op20", sortOrder: 1, name: "Weld" })
    ],
    slide: [],
    parameter: [],
    tool: [],
    material: [
      row("p1", {
        makeMethodId: "mm",
        methodOperationId: "op20",
        itemId: "BOLT",
        quantity: 4,
        order: 1
      }),
      row("p2", {
        makeMethodId: "mm",
        methodOperationId: null,
        itemId: "GLUE",
        quantity: 1,
        order: 2
      })
    ]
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

const outlineOf = (changes: Parameters<typeof applyChanges>[1] = []) =>
  buildOutline(applyChanges(head, changes), "methodOperationId");

const names = (outline: ReturnType<typeof outlineOf>) =>
  outline.operations.map((op) => [
    op.row.description,
    op.steps.map((s) => s.row.name),
    op.parts.map((p) => p.row.itemId)
  ]);

describe("buildOutline", () => {
  it("orders operations and steps, and puts each part on its operation or none", () => {
    const outline = outlineOf();
    expect(names(outline)).toEqual([
      ["Cut", ["Saw", "Deburr"], []],
      ["Join", ["Weld"], ["BOLT"]]
    ]);
    expect(outline.unassignedParts.map((p) => p.row.itemId)).toEqual(["GLUE"]);
  });

  // A row the editor creates carries its own lineage, so later changes and the server name it the same way.
  it("nests a step under an operation created with its lineage, and edits it by that lineage", () => {
    const outline = outlineOf([
      {
        op: "create",
        entity: "operation",
        ref: "a",
        lineageId: "lin_new",
        fields: { description: "Paint", processId: "PAINT" }
      },
      {
        op: "create",
        entity: "step",
        ref: "b",
        lineageId: "lin_step",
        parent: { lineageId: "lin_new" },
        fields: { name: "Mask", type: "Task" }
      },
      {
        op: "update",
        entity: "step",
        lineageId: "lin_step",
        fields: { name: "Mask edges" }
      }
    ]);
    expect(names(outline).at(-1)).toEqual(["Paint", ["Mask edges"], []]);
    expect(outline.operations.at(-1)!.steps[0]!.mark).toBe("added");
  });
});

describe("dropChange", () => {
  const outline = outlineOf();

  it("moves an operation dropped below another after it, and one dropped above before it", () => {
    expect(dropChange(outline, "operation:L-op10", "operation:L-op20")).toEqual(
      {
        op: "move",
        entity: "operation",
        lineageId: "L-op10",
        to: {},
        position: { after: { lineageId: "L-op20" } }
      }
    );
    expect(
      dropChange(outline, "operation:L-op20", "operation:L-op10")?.position
    ).toEqual({
      after: null
    });
  });

  it("moves a step dropped on another operation's step after it, and on an operation to its end", () => {
    expect(dropChange(outline, "step:L-s1", "step:L-s3")).toEqual({
      op: "move",
      entity: "step",
      lineageId: "L-s1",
      to: { operation: { lineageId: "L-op20" } },
      position: { after: { lineageId: "L-s3" } }
    });
    expect(
      dropChange(outline, "step:L-s3", "operation:L-op10")?.position
    ).toEqual({
      after: { lineageId: "L-s2" }
    });
  });

  it("moves a step dropped on the step above it to before that step", () => {
    const change = dropChange(outline, "step:L-s2", "step:L-s1");
    expect(change?.position).toEqual({ after: null });
    expect(names(outlineOf([change!]))[0]![1]).toEqual(["Deburr", "Saw"]);
  });

  it("changes nothing for a step dropped on itself", () => {
    expect(dropChange(outline, "step:L-s1", "step:L-s1")).toBeNull();
  });
});

describe("duplicateStepChanges", () => {
  it("copies a step after itself with its part links, and the copy commits as one change set", () => {
    const linked = {
      ...head,
      rows: {
        ...head.rows,
        step: head.rows.step.map((s) => ({ ...s, type: "Task" }))
      },
      materialSteps: [{ materialId: "p1", stepId: "s3", quantity: 2 }]
    };
    let n = 0;
    const changes = duplicateStepChanges(
      applyChanges(linked, []),
      "L-s3",
      (name) => `${name} (copy)`,
      () => `lin_${++n}`
    );
    const working = applyChanges(linked, changes);
    expect(working.refusals).toEqual([]);
    expect(names(buildOutline(working, "methodOperationId"))).toEqual([
      ["Cut", ["Saw", "Deburr"], []],
      ["Join", ["Weld", "Weld (copy)"], ["BOLT"]]
    ]);
    const copy = working.doc.rows.step.find((s) => s.lineageId === "lin_1")!;
    expect(working.doc.materialSteps).toContainEqual({
      materialId: "p1",
      stepId: copy.id,
      quantity: 2
    });
  });

  it("returns no change for a step the method does not hold", () => {
    expect(
      duplicateStepChanges(applyChanges(head, []), "L-none", String, () => "x")
    ).toEqual([]);
  });
});
