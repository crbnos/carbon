// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../../items.utils";
import {
  afterForDrop,
  buildModel,
  countChanges,
  createRow,
  deleteRows,
  groupKey,
  loadModel,
  type MethodModel,
  moveRows,
  operationNumbers,
  placeRow,
  redoCommand,
  rowChange,
  rowsListedUnder,
  linkStep,
  setFields,
  toChangeset,
  undoCommand,
  unlinkStep
} from "./model";

const doc = (type: "make" | "job" = "make"): MethodDocument => ({
  root: {
    type,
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
      { id: "op20", lineageId: "o20", order: 2, description: "Weld" },
      { id: "op10", lineageId: "o10", order: 1, description: "Cut" }
    ],
    step: [
      {
        id: "s2",
        lineageId: "s2",
        operationId: "op10",
        sortOrder: 2,
        name: "Inspect"
      },
      {
        id: "s1",
        lineageId: "s1",
        operationId: "op10",
        sortOrder: 1,
        name: "Deburr"
      }
    ],
    slide: [],
    parameter: [],
    tool: [{ id: "t1", lineageId: "t1", operationId: "op10", quantity: 1 }],
    material: [
      {
        id: "m1",
        lineageId: "m1",
        order: 1,
        methodOperationId: "op10",
        jobOperationId: "op10",
        quantity: 4
      },
      {
        id: "m2",
        lineageId: "m2",
        order: 2,
        methodOperationId: null,
        jobOperationId: null,
        quantity: 1
      }
    ]
  },
  toolSteps: [],
  materialSteps: [{ materialId: "m1", stepId: "s2", quantity: 2 }],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: {},
  labels: {
    items: {},
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {}
  }
});

let n = 0;
const lineage = () => `new${++n}`;
const fresh = (type?: "make" | "job") => {
  n = 0;
  return buildModel(doc(type));
};
const run = <T>(command: T | null): T => {
  if (!command) throw new Error("no command");
  return command;
};
const changes = (m: MethodModel) => toChangeset(m).changes;

describe("buildModel", () => {
  it("orders each parent's children by their saved order", () => {
    const m = fresh();
    expect(m.children.get(groupKey(null, "operation"))).toEqual([
      "operation:o10",
      "operation:o20"
    ]);
    expect(m.children.get(groupKey("operation:o10", "step"))).toEqual([
      "step:s1",
      "step:s2"
    ]);
    expect(m.children.get(groupKey("operation:o10", "material"))).toEqual([
      "material:m1"
    ]);
    expect(m.children.get(groupKey(null, "material"))).toEqual(["material:m2"]);
  });
});

describe("field edits", () => {
  it("an edit replaces only its own row's overlay", () => {
    const m = fresh();
    run(setFields(m, "operation:o20", { description: "Braze" }));
    const other = m.edits.get("operation:o20");
    const children = m.children.get(groupKey(null, "operation"));
    const row = m.rows.get("operation:o20");

    run(setFields(m, "operation:o10", { description: "Laser" }));
    expect(m.edits.get("operation:o20")).toBe(other);
    expect(m.children.get(groupKey(null, "operation"))).toBe(children);
    expect(m.rows.get("operation:o20")).toBe(row);
  });

  it("undo takes back one field commit, redo puts it back", () => {
    const m = fresh();
    run(setFields(m, "operation:o10", { description: "Laser" }));
    const second = run(setFields(m, "operation:o10", { setupTime: 2 }));
    undoCommand(second);
    expect(Object.fromEntries(m.edits.get("operation:o10")!)).toEqual({
      description: "Laser"
    });
    redoCommand(second);
    expect(Object.fromEntries(m.edits.get("operation:o10")!)).toEqual({
      description: "Laser",
      setupTime: 2
    });
  });

  it("a value set back to the saved one drops out of the changeset", () => {
    const m = fresh();
    run(setFields(m, "operation:o10", { description: "Laser" }));
    run(setFields(m, "operation:o10", { description: "Cut" }));
    expect(m.edits.has("operation:o10")).toBe(false);
    expect(toChangeset(m)).toEqual({ changes: [], baseValues: {} });
  });

  it("setting the value a field already has is no command", () => {
    expect(
      setFields(fresh(), "operation:o10", { description: "Cut" })
    ).toBeNull();
  });
});

describe("toChangeset", () => {
  it("sends an edit with the saved value it replaces", () => {
    const m = fresh();
    run(setFields(m, "operation:o10", { description: "Laser" }));
    expect(toChangeset(m)).toEqual({
      changes: [
        {
          op: "update",
          entity: "operation",
          lineageId: "o10",
          fields: { description: "Laser" }
        }
      ],
      baseValues: { "operation:o10:description": "Cut" }
    });
  });

  it("creates parents before children, each after the sibling before it, with its edits", () => {
    const m = fresh();
    run(
      createRow(
        m,
        {
          entity: "operation",
          parent: null,
          after: "operation:o10",
          fields: { description: "Paint" }
        },
        "op-new"
      )
    );
    run(
      createRow(
        m,
        {
          entity: "step",
          parent: "operation:op-new",
          fields: { name: "Mask" }
        },
        "step-new"
      )
    );
    run(setFields(m, "step:step-new", { name: "Tape" }));
    expect(changes(m)).toEqual([
      {
        op: "create",
        entity: "operation",
        ref: "op-new",
        lineageId: "op-new",
        position: { after: { lineageId: "o10" } },
        fields: { description: "Paint" }
      },
      {
        op: "create",
        entity: "step",
        ref: "step-new",
        lineageId: "step-new",
        parent: { lineageId: "op-new" },
        position: { after: null },
        fields: { name: "Tape" }
      }
    ]);
  });

  it("sends a move to another operation after its new sibling", () => {
    const m = fresh();
    run(moveRows(m, ["step:s1"], { to: "operation:o20" }));
    run(moveRows(m, ["step:s2"], { to: "operation:o20", after: "step:s1" }));
    expect(changes(m)).toEqual([
      {
        op: "move",
        entity: "step",
        lineageId: "s1",
        to: { operation: { lineageId: "o20" } },
        position: { after: null }
      },
      {
        op: "move",
        entity: "step",
        lineageId: "s2",
        to: { operation: { lineageId: "o20" } },
        position: { after: { lineageId: "s1" } }
      }
    ]);
  });

  it("a row moved back where it was is no change", () => {
    const m = fresh();
    run(moveRows(m, ["step:s1"], { after: "step:s2" }));
    run(moveRows(m, ["step:s1"], { after: null }));
    expect(changes(m)).toEqual([]);
    expect(rowChange(m, "step:s1").moved).toBe(false);
  });

  it("a delete names the row and not the children the server deletes with it", () => {
    const m = fresh("job");
    run(setFields(m, "step:s1", { name: "Sand" }));
    run(deleteRows(m, ["operation:o10"]));
    expect(changes(m)).toEqual([
      { op: "delete", entity: "operation", lineageId: "o10" }
    ]);
  });

  it("an item method keeps a deleted operation's parts, on no operation", () => {
    const m = fresh("make");
    run(deleteRows(m, ["operation:o10"]));
    expect(changes(m)).toEqual([
      {
        op: "move",
        entity: "material",
        lineageId: "m1",
        to: { operation: null },
        position: { after: { lineageId: "m2" } }
      },
      { op: "delete", entity: "operation", lineageId: "o10" }
    ]);
  });

  it("a created row that is deleted, with its children, sends nothing", () => {
    const m = fresh();
    run(createRow(m, { entity: "operation", parent: null, fields: {} }, "x"));
    run(
      createRow(m, { entity: "step", parent: "operation:x", fields: {} }, "y")
    );
    run(deleteRows(m, ["operation:x"]));
    expect(changes(m)).toEqual([]);
  });

  it("a saved row moved under a deleted new operation is deleted by name", () => {
    const m = fresh();
    run(createRow(m, { entity: "operation", parent: null, fields: {} }, "x"));
    run(moveRows(m, ["step:s1"], { to: "operation:x" }));
    run(deleteRows(m, ["operation:x"]));
    expect(changes(m)).toEqual([
      { op: "delete", entity: "step", lineageId: "s1" }
    ]);
  });

  it("one bulk command moves several rows and undoes as one", () => {
    const m = fresh();
    const command = run(
      moveRows(m, ["step:s1", "step:s2", "tool:t1"], { to: "operation:o20" })
    );
    expect(m.children.get(groupKey("operation:o20", "step"))).toEqual([
      "step:s1",
      "step:s2"
    ]);
    undoCommand(command);
    expect(changes(m)).toEqual([]);
    expect(m.children.get(groupKey("operation:o10", "step"))).toEqual([
      "step:s1",
      "step:s2"
    ]);
  });
});

describe("afterForDrop", () => {
  const steps = ["step:a", "step:b", "step:c"] as const;

  it("places a row before or after another, first or last, among its siblings", () => {
    expect(
      afterForDrop(steps, "step:c", { side: "before", of: "step:a" })
    ).toBe(null);
    expect(afterForDrop(steps, "step:a", { side: "after", of: "step:b" })).toBe(
      "step:b"
    );
    expect(afterForDrop(steps, "step:c", "first")).toBe(null);
    expect(afterForDrop(steps, "step:a", "last")).toBe("step:c");
  });

  it("is false for a drop that leaves the row where it is", () => {
    expect(afterForDrop(steps, "step:b", { side: "after", of: "step:a" })).toBe(
      false
    );
    expect(
      afterForDrop(steps, "step:b", { side: "before", of: "step:c" })
    ).toBe(false);
    expect(afterForDrop(steps, "step:a", "first")).toBe(false);
    expect(afterForDrop(steps, "step:c", "last")).toBe(false);
    expect(afterForDrop(steps, "step:b", { side: "after", of: "step:b" })).toBe(
      false
    );
  });

  it("places a row from another parent anywhere in the new list", () => {
    expect(afterForDrop(steps, "step:x", "first")).toBe(null);
    expect(afterForDrop(steps, "step:x", "last")).toBe("step:c");
    expect(afterForDrop([], "step:x", "last")).toBe(null);
    expect(
      afterForDrop(steps, "step:x", { side: "before", of: "step:b" })
    ).toBe("step:a");
  });

  it("a drop applied with moveRows is one command that undo takes back", () => {
    const m = fresh();
    const list = m.children.get(groupKey("operation:o10", "step"))!;
    const after = afterForDrop(list, "step:s1", {
      side: "after",
      of: "step:s2"
    });
    expect(after).toBe("step:s2");
    const command = run(moveRows(m, ["step:s1"], { after: after as never }));
    expect(m.children.get(groupKey("operation:o10", "step"))).toEqual([
      "step:s2",
      "step:s1"
    ]);
    undoCommand(command);
    expect(changes(m)).toEqual([]);
  });
});

describe("loadModel", () => {
  it("a saved draft restores to the same changeset and counts", () => {
    const m = fresh();
    run(setFields(m, "operation:o10", { description: "Laser" }));
    run(
      createRow(
        m,
        {
          entity: "operation",
          parent: null,
          after: null,
          fields: { description: "Prep" }
        },
        "x"
      )
    );
    run(
      createRow(
        m,
        {
          entity: "material",
          parent: "operation:x",
          fields: { itemId: "BOLT" }
        },
        "y"
      )
    );
    run(moveRows(m, ["step:s2"], { to: "operation:x" }));
    run(deleteRows(m, ["material:m2"]));
    const saved = toChangeset(m);

    const restored = loadModel(
      doc(),
      { ...saved, baseValues: { "operation:o10:description": "Saw" } },
      lineage
    );
    expect(toChangeset(restored)).toEqual({
      ...saved,
      baseValues: { "operation:o10:description": "Saw" }
    });
    expect(countChanges(restored)).toEqual(countChanges(m));
  });

  it("keeps a change it cannot place, to send as it is", () => {
    const use = {
      op: "create",
      entity: "materialUse",
      ref: "u",
      parent: { lineageId: "s1" },
      fields: { kitMaterial: { lineageId: "m1" }, itemId: "BOLT" }
    } as const;
    const gone = {
      op: "update",
      entity: "step",
      lineageId: "missing",
      fields: { name: "x" }
    } as const;
    const m = loadModel(
      doc(),
      { changes: [use, gone], baseValues: {} },
      lineage
    );
    expect(changes(m)).toEqual([use, gone]);
  });
});

describe("countChanges", () => {
  it("counts edited, new, moved and deleted rows", () => {
    const m = fresh();
    run(setFields(m, "operation:o10", { description: "Laser" }));
    run(setFields(m, "operation:o10", { setupTime: 1 }));
    run(
      createRow(m, { entity: "step", parent: "operation:o20", fields: {} }, "x")
    );
    run(setFields(m, "step:x", { name: "New" }));
    run(moveRows(m, ["tool:t1"], { to: "operation:o20" }));
    run(deleteRows(m, ["material:m2"]));
    expect(countChanges(m)).toEqual({
      edited: 1,
      created: 1,
      moved: 1,
      deleted: 1
    });
  });
});

describe("step links", () => {
  it("links, re-quantifies and unlinks as changes, each one undo step", () => {
    const m = fresh();
    const tool = run(
      linkStep(m, "step:s1", {
        entity: "toolStep",
        target: "tool:t1",
        quantity: 5
      })
    );
    run(
      linkStep(m, "step:s2", {
        entity: "materialStep",
        target: "material:m1",
        quantity: 3
      })
    );
    run(
      unlinkStep(m, "step:s2", {
        entity: "materialStep",
        target: "material:m1"
      })
    );
    expect(changes(m)).toEqual([
      {
        op: "create",
        entity: "toolStep",
        ref: "t1:s1",
        parent: { lineageId: "s1" },
        fields: { tool: { lineageId: "t1" } }
      },
      { op: "delete", entity: "materialStep", lineageId: "m1:s2" }
    ]);
    expect(rowChange(m, "step:s1").edited).toBe(true);
    expect(countChanges(m).edited).toBe(2);
    undoCommand(tool);
    expect(rowChange(m, "step:s1").edited).toBe(false);
  });

  it("sends a part link's new quantity with the saved one", () => {
    const m = fresh();
    run(
      linkStep(m, "step:s2", {
        entity: "materialStep",
        target: "material:m1",
        quantity: null
      })
    );
    expect(toChangeset(m)).toEqual({
      changes: [
        {
          op: "update",
          entity: "materialStep",
          lineageId: "m1:s2",
          fields: { quantity: null }
        }
      ],
      baseValues: { "materialStep:m1:s2:quantity": 2 }
    });
  });

  it("refuses a link to the wrong kind of row, and a link that is already there", () => {
    const m = fresh();
    expect(
      linkStep(m, "step:s1", {
        entity: "toolStep",
        target: "material:m1",
        quantity: null
      })
    ).toBeNull();
    expect(
      linkStep(m, "step:s2", {
        entity: "materialStep",
        target: "material:m1",
        quantity: 2
      })
    ).toBeNull();
  });

  it("a link of a deleted step is not named: the server deletes it with the step", () => {
    const m = fresh();
    run(
      linkStep(m, "step:s1", {
        entity: "toolStep",
        target: "tool:t1",
        quantity: null
      })
    );
    run(deleteRows(m, ["step:s1", "step:s2"]));
    expect(changes(m)).toEqual([
      { op: "delete", entity: "step", lineageId: "s2" },
      { op: "delete", entity: "step", lineageId: "s1" }
    ]);
  });

  it("a saved draft's links restore to the same changeset", () => {
    const m = fresh();
    run(
      createRow(m, { entity: "step", parent: "operation:o10", fields: {} }, "x")
    );
    run(
      linkStep(m, "step:x", {
        entity: "materialStep",
        target: "material:m1",
        quantity: 1
      })
    );
    run(
      unlinkStep(m, "step:s2", {
        entity: "materialStep",
        target: "material:m1"
      })
    );
    const saved = toChangeset(m);
    expect(toChangeset(loadModel(doc(), saved, lineage))).toEqual(saved);
  });
});

describe("operationNumbers", () => {
  // The worked numbers follow the server's (renumberOperations in
  // items.utils.ts): the operations that were saved keep their numbers in
  // their new order; a new one takes its neighbours' midpoint, one more than
  // the last or one less than the first.
  const numbers = (m: MethodModel) => Object.fromEntries(operationNumbers(m));

  it("numbers saved operations by their saved order", () => {
    expect(numbers(fresh())).toEqual({
      "operation:o10": 1,
      "operation:o20": 2
    });
  });

  it("numbers a new operation by its place: between, last or first", () => {
    const m = fresh();
    run(
      createRow(
        m,
        {
          entity: "operation",
          parent: null,
          after: "operation:o10",
          fields: {}
        },
        "mid"
      )
    );
    run(createRow(m, { entity: "operation", parent: null, fields: {} }, "end"));
    run(
      createRow(
        m,
        { entity: "operation", parent: null, after: null, fields: {} },
        "start"
      )
    );
    expect(numbers(m)).toEqual({
      "operation:start": 0,
      "operation:o10": 1,
      "operation:mid": 1.5,
      "operation:o20": 2,
      "operation:end": 3
    });
  });

  it("swaps the numbers of two operations that swap places, and back when undone", () => {
    const m = fresh();
    const command = run(
      moveRows(m, ["operation:o10"], { after: "operation:o20" })
    );
    expect(numbers(m)).toEqual({ "operation:o20": 1, "operation:o10": 2 });
    undoCommand(command);
    expect(numbers(m)).toEqual({ "operation:o10": 1, "operation:o20": 2 });
  });

  it("numbers a new operation between a moved one and its new neighbour", () => {
    const m = fresh();
    run(moveRows(m, ["operation:o20"], { after: null }));
    run(
      createRow(
        m,
        {
          entity: "operation",
          parent: null,
          after: "operation:o20",
          fields: {}
        },
        "mid"
      )
    );
    expect(numbers(m)).toEqual({
      "operation:o20": 1,
      "operation:mid": 1.5,
      "operation:o10": 2
    });
  });
});

describe("moves that carry links", () => {
  // s2 uses part m1 (2 of 4) and tool t1, both on o10.
  const linkedDoc = (): MethodDocument => ({
    ...doc(),
    rows: {
      ...doc().rows,
      tool: [
        {
          id: "t1",
          lineageId: "t1",
          operationId: "op10",
          toolId: "WRENCH",
          quantity: 1
        }
      ]
    },
    toolSteps: [{ toolId: "t1", stepId: "s2" }]
  });
  const linked = () => {
    n = 0;
    return buildModel(linkedDoc());
  };
  const carry = { newLineageId: lineage };

  it("a step moved to another operation takes the parts and tools only it uses, in one command", () => {
    const m = linked();
    const command = run(
      moveRows(m, ["step:s2"], { to: "operation:o20" }, carry)
    );
    expect(m.parent.get("material:m1")).toBe("operation:o20");
    // The tool itself moves, so it keeps its history.
    expect(m.parent.get("tool:t1")).toBe("operation:o20");
    expect(m.deleted.has("tool:t1")).toBe(false);
    expect(m.links.get("step:s2")).toEqual(m.baseLinks.get("step:s2"));
    expect(changes(m)).toEqual([
      {
        op: "move",
        entity: "step",
        lineageId: "s2",
        to: { operation: { lineageId: "o20" } },
        position: { after: null }
      },
      {
        op: "move",
        entity: "tool",
        lineageId: "t1",
        to: { operation: { lineageId: "o20" } }
      },
      {
        op: "move",
        entity: "material",
        lineageId: "m1",
        to: { operation: { lineageId: "o20" } },
        position: { after: null }
      }
    ]);

    undoCommand(command);
    expect(changes(m)).toEqual([]);
    expect(m.links.get("step:s2")).toEqual(m.baseLinks.get("step:s2"));
  });

  it("a tool moved with its step stays linked to it, whichever moves first", () => {
    const m = linked();
    run(moveRows(m, ["tool:t1", "step:s2"], { to: "operation:o20" }, carry));
    expect(m.parent.get("tool:t1")).toBe("operation:o20");
    expect(m.links.get("step:s2")).toEqual(m.baseLinks.get("step:s2"));
    expect(m.deleted.has("tool:t1")).toBe(false);
  });

  it("a moved step links to the new operation's tool of the same item", () => {
    const m = linked();
    run(
      createRow(
        m,
        {
          entity: "tool",
          parent: "operation:o20",
          fields: { toolId: "WRENCH", quantity: 1 }
        },
        "w20"
      )
    );
    run(moveRows(m, ["step:s2"], { to: "operation:o20" }, carry));
    expect(m.deleted.has("tool:t1")).toBe(true);
    expect(
      m.links.get("step:s2")?.find((l) => l.entity === "toolStep")
    ).toEqual({ entity: "toolStep", target: "tool:w20", quantity: null });
  });

  it("a part or tool shared with a step that stays stays, and the moved step's link goes", () => {
    const m = linked();
    run(
      linkStep(m, "step:s1", {
        entity: "materialStep",
        target: "material:m1",
        quantity: 2
      })
    );
    run(
      linkStep(m, "step:s1", {
        entity: "toolStep",
        target: "tool:t1",
        quantity: null
      })
    );
    run(moveRows(m, ["step:s2"], { to: "operation:o20" }, carry));
    expect(m.parent.get("material:m1")).toBe("operation:o10");
    expect(m.deleted.has("tool:t1")).toBe(false);
    expect(m.links.get("step:s2")).toEqual([
      { entity: "toolStep", target: "tool:new1", quantity: null }
    ]);
    expect(changes(m)).toContainEqual({
      op: "delete",
      entity: "materialStep",
      lineageId: "m1:s2"
    });
  });

  it("a step takes the same tool the new operation already has", () => {
    const m = linked();
    run(
      createRow(
        m,
        {
          entity: "tool",
          parent: "operation:o20",
          fields: { toolId: "WRENCH", quantity: 1 }
        },
        "w"
      )
    );
    run(moveRows(m, ["step:s2"], { to: "operation:o20" }, carry));
    expect(m.children.get(groupKey("operation:o20", "tool"))).toEqual([
      "tool:w"
    ]);
    expect(m.links.get("step:s2")).toContainEqual({
      entity: "toolStep",
      target: "tool:w",
      quantity: null
    });
  });

  it("a draft of a carried move restores to the same changeset", () => {
    const m = linked();
    run(moveRows(m, ["step:s2"], { to: "operation:o20" }, carry));
    const saved = toChangeset(m);
    const restored = loadModel(linkedDoc(), saved, lineage);
    expect(toChangeset(restored)).toEqual(saved);
  });

  it("a part dropped on a step of another operation moves there and links to it, its link quantity kept", () => {
    const m = linked();
    run(moveRows(m, ["step:s1"], { to: "operation:o20" }));
    run(
      placeRow(m, "material:m1", {
        to: "operation:o20",
        step: "step:s1",
        from: "step:s2",
        after: false
      })
    );
    expect(m.parent.get("material:m1")).toBe("operation:o20");
    expect(m.links.get("step:s2")).toEqual([
      { entity: "toolStep", target: "tool:t1", quantity: null }
    ]);
    expect(m.links.get("step:s1")).toEqual([
      { entity: "materialStep", target: "material:m1", quantity: 2 }
    ]);
  });

  it("a part dropped on its operation links to none of its steps", () => {
    const m = linked();
    const command = run(
      placeRow(m, "material:m1", {
        to: "operation:o10",
        step: null,
        from: "step:s2",
        after: false
      })
    );
    expect(m.links.get("step:s2")).toEqual([
      { entity: "toolStep", target: "tool:t1", quantity: null }
    ]);
    expect(
      placeRow(m, "material:m1", {
        to: "operation:o10",
        step: null,
        from: null,
        after: false
      })
    ).toBeNull();
    undoCommand(command);
    expect(changes(m)).toEqual([]);
  });

  it("lists a part or tool under the first step that uses it, the rest under the operation", () => {
    const m = linked();
    run(
      createRow(
        m,
        { entity: "material", parent: "operation:o10", fields: {} },
        "loose"
      )
    );
    expect(rowsListedUnder(m, "operation:o10", "step:s2", "material")).toEqual([
      "material:m1"
    ]);
    expect(rowsListedUnder(m, "operation:o10", "step:s2", "tool")).toEqual([
      "tool:t1"
    ]);
    expect(rowsListedUnder(m, "operation:o10", null, "material")).toEqual([
      "material:loose"
    ]);
    expect(rowsListedUnder(m, "operation:o10", "step:s1", "material")).toEqual(
      []
    );
  });
});
