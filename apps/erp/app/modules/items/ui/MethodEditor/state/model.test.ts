// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../../items.utils";
import {
  addKitUse,
  afterForDrop,
  buildModel,
  countChanges,
  createRow,
  deleteRows,
  duplicateRow,
  groupKey,
  isLocked,
  isOff,
  kitUseRefusals,
  listedOrderAt,
  listedRows,
  loadModel,
  type MethodModel,
  moveRows,
  NEW_OPERATION_UNITS,
  newOperationFields,
  onlyWorkCenterFor,
  operationLabels,
  operationNumbers,
  operationSequences,
  operationTypeFor,
  partsOffOperation,
  placeRow,
  redoCommand,
  removeKitUse,
  rowChange,
  rowsListedUnder,
  savedOperationLabel,
  savedOperationNumber,
  linkStep,
  setFields,
  setKitUseQuantity,
  setTrigger,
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
    itemName: null,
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
    supplierProcesses: {},
    storageUnits: {}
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

describe("off rows", () => {
  it("an operation or step turned off is off; a step of an operation that is off is off too", () => {
    const m = fresh();
    expect(isOff(m, "operation:o10")).toBe(false);
    run(setFields(m, "step:s2", { active: false }));
    expect(isOff(m, "step:s2")).toBe(true);
    expect(isOff(m, "step:s1")).toBe(false);
    run(setFields(m, "operation:o10", { active: false }));
    expect(isOff(m, "operation:o10")).toBe(true);
    expect(isOff(m, "step:s1")).toBe(true);
    expect(isOff(m, "operation:o20")).toBe(false);
  });

  it("turning a row off is an update of its active field, and keeps its number", () => {
    const m = fresh();
    run(setFields(m, "operation:o10", { active: false }));
    expect(changes(m)).toEqual([
      expect.objectContaining({
        op: "update",
        entity: "operation",
        fields: { active: false }
      })
    ]);
    expect(operationNumbers(m).get("operation:o10")).toBe(1);
    expect(operationNumbers(m).get("operation:o20")).toBe(2);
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
      // A moved row carries where it sat at the base.
      baseValues: {
        "operation:o10:description": "Saw",
        "step:s2:position": { operation: "o10", order: 2 }
      }
    });
    expect(countChanges(restored)).toEqual(countChanges(m));
  });

  it("keeps a change it cannot place, to send as it is", () => {
    const use = {
      op: "create",
      entity: "materialUse",
      ref: "u",
      parent: { lineageId: "s1" },
      fields: {
        kitMaterial: { lineageId: "not-on-method" },
        itemId: "BOLT",
        quantity: 1
      }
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
      deleted: 1,
      linked: 0,
      unlinked: 0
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
    // Each use a step starts or stops is a change of its own, as the review tells it.
    expect(countChanges(m)).toMatchObject({
      edited: 0,
      linked: 1,
      unlinked: 1
    });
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

describe("partsOffOperation", () => {
  it("names a part linked to a step off its operation, until it moves there", () => {
    const m = buildModel({
      ...doc(),
      materialSteps: [{ materialId: "m2", stepId: "s1", quantity: 1 }]
    });
    expect(partsOffOperation(m)).toEqual(
      new Map([
        ["material:m2", { operation: "operation:o10", step: "step:s1" }]
      ])
    );
    run(
      placeRow(m, "material:m2", {
        to: "operation:o10",
        step: "step:s1",
        from: "step:s1",
        after: false
      })
    );
    expect(partsOffOperation(m)).toEqual(new Map());
  });
});

describe("kit points of use", () => {
  // m1 is a kit of 4 BOLT and 2 NUT; s1 uses 2 of its BOLT.
  const kitDoc = (): MethodDocument => ({
    ...doc(),
    materialUses: [
      {
        id: "u1",
        kitMaterialId: "m1",
        itemId: "BOLT",
        stepId: "s1",
        quantity: 2
      }
    ],
    kitContents: new Map([
      [
        "m1",
        new Map([
          ["BOLT", 4],
          ["NUT", 2]
        ])
      ]
    ])
  });
  const kitModel = () => {
    n = 0;
    return buildModel(kitDoc());
  };

  it("adds, re-quantifies and removes uses as changes, each one undo step", () => {
    const m = kitModel();
    const add = run(
      addKitUse(m, "step:s2", {
        kit: "material:m1",
        itemId: "NUT",
        quantity: 1
      })
    );
    const set = run(setKitUseQuantity(m, "step:s1", "material:m1", "BOLT", 3));
    expect(toChangeset(m)).toEqual({
      changes: [
        {
          op: "update",
          entity: "materialUse",
          lineageId: "m1:BOLT:s1",
          fields: { quantity: 3 }
        },
        {
          op: "create",
          entity: "materialUse",
          ref: "m1:NUT:s2",
          parent: { lineageId: "s2" },
          fields: {
            kitMaterial: { lineageId: "m1" },
            itemId: "NUT",
            quantity: 1
          }
        }
      ],
      baseValues: { "materialUse:m1:BOLT:s1:quantity": 2 }
    });
    // The new quantity edits step 1; the new use is linked at step 2.
    expect(countChanges(m)).toMatchObject({ edited: 1, linked: 1 });
    expect(rowChange(m, "step:s2").edited).toBe(true);

    const remove = run(removeKitUse(m, "step:s1", "material:m1", "BOLT"));
    expect(changes(m)).toEqual([
      expect.objectContaining({ op: "create", ref: "m1:NUT:s2" }),
      { op: "delete", entity: "materialUse", lineageId: "m1:BOLT:s1" }
    ]);
    for (const command of [remove, set, add]) undoCommand(command);
    expect(changes(m)).toEqual([]);
    expect(countChanges(m).edited).toBe(0);
  });

  it("refuses a use already there, of no quantity, or of a row that is not a kit line", () => {
    const m = kitModel();
    const use = { kit: "material:m1", itemId: "BOLT", quantity: 1 } as const;
    expect(addKitUse(m, "step:s1", use)).toBeNull();
    expect(addKitUse(m, "step:s2", { ...use, quantity: 0 })).toBeNull();
    expect(addKitUse(m, "step:s2", { ...use, kit: "tool:t1" })).toBeNull();
    expect(
      setKitUseQuantity(m, "step:s1", "material:m1", "BOLT", Number.NaN)
    ).toBeNull();
  });

  it("a use of a deleted step or kit line is not named: the server deletes it with them", () => {
    const m = kitModel();
    run(
      addKitUse(m, "step:s2", {
        kit: "material:m1",
        itemId: "NUT",
        quantity: 1
      })
    );
    run(deleteRows(m, ["material:m1"]));
    expect(changes(m)).toEqual([
      { op: "delete", entity: "material", lineageId: "m1" }
    ]);
    expect(countChanges(m)).toMatchObject({ edited: 0, deleted: 1 });
  });

  it("a saved draft's uses restore to the same changeset", () => {
    const m = kitModel();
    run(
      createRow(m, { entity: "step", parent: "operation:o10", fields: {} }, "x")
    );
    run(
      addKitUse(m, "step:x", { kit: "material:m1", itemId: "NUT", quantity: 2 })
    );
    run(setKitUseQuantity(m, "step:s1", "material:m1", "BOLT", 1));
    const saved = toChangeset(m);
    const restored = loadModel(kitDoc(), saved, lineage);
    expect(toChangeset(restored)).toEqual(saved);
    expect(countChanges(restored)).toEqual(countChanges(m));
    run(removeKitUse(m, "step:s1", "material:m1", "BOLT"));
    expect(toChangeset(loadModel(kitDoc(), toChangeset(m), lineage))).toEqual(
      toChangeset(m)
    );
  });

  it("refuses a part not in the kit, a use before the kit's operation and uses past the quantity per kit", () => {
    const m = kitModel();
    const { kitContents } = kitDoc();
    for (const [itemId, quantity] of [
      ["BOLT", 3],
      ["WASHER", 1]
    ] as const)
      run(addKitUse(m, "step:s2", { kit: "material:m1", itemId, quantity }));
    run(moveRows(m, ["material:m1"], { to: "operation:o20" }));
    expect(kitUseRefusals(m, "step:s1", kitContents)).toEqual([
      { code: "use_upstream", kit: "material:m1", itemId: "BOLT" },
      { code: "use_over_quantity", kit: "material:m1", itemId: "BOLT" }
    ]);
    expect(kitUseRefusals(m, "step:s2", kitContents)).toEqual([
      { code: "use_upstream", kit: "material:m1", itemId: "BOLT" },
      { code: "use_over_quantity", kit: "material:m1", itemId: "BOLT" },
      { code: "use_not_in_kit", kit: "material:m1", itemId: "WASHER" }
    ]);
  });

  it("claims no part missing from a kit line it cannot see inside: a new one, or one whose item changed", () => {
    const m = kitModel();
    const { kitContents } = kitDoc();
    run(
      createRow(
        m,
        {
          entity: "material",
          parent: "operation:o10",
          fields: { itemId: "KIT2", kit: true, quantity: 1 }
        },
        "k2"
      )
    );
    run(
      addKitUse(m, "step:s2", {
        kit: "material:k2",
        itemId: "PIN",
        quantity: 9
      })
    );
    expect(kitUseRefusals(m, "step:s2", kitContents)).toEqual([]);

    run(
      addKitUse(m, "step:s2", {
        kit: "material:m1",
        itemId: "WASHER",
        quantity: 1
      })
    );
    expect(kitUseRefusals(m, "step:s2", kitContents)).toContainEqual({
      code: "use_not_in_kit",
      kit: "material:m1",
      itemId: "WASHER"
    });
    run(setFields(m, "material:m1", { itemId: "OTHER-KIT" }));
    expect(kitUseRefusals(m, "step:s2", kitContents)).toEqual([]);
  });
});

describe("operationNumbers", () => {
  // The worked numbers follow the server's (renumberOperations in
  // items.utils.ts): operations are numbered 1, 2, 3… by their place.
  const numbers = (m: MethodModel) => Object.fromEntries(operationNumbers(m));

  it("numbers saved operations 1, 2, 3… in their saved order", () => {
    expect(numbers(fresh())).toEqual({
      "operation:o10": 1,
      "operation:o20": 2
    });
  });

  it("numbers a new operation by its place and shifts the ones after it", () => {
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
      "operation:start": 1,
      "operation:o10": 2,
      "operation:mid": 3,
      "operation:o20": 4,
      "operation:end": 5
    });
  });

  it("closes a gap left in the saved numbers and after a delete", () => {
    const m = fresh();
    run(deleteRows(m, ["operation:o10"]));
    expect(numbers(m)).toEqual({ "operation:o20": 1 });
  });

  it("gives a saved operation its saved place's number, whatever gap the stored numbers leave", () => {
    const gapped = doc();
    gapped.rows.operation.forEach((row) => {
      row.order = Number(row.order) + 5;
    });
    const m = buildModel(gapped);
    run(moveRows(m, ["operation:o10"], { after: "operation:o20" }));
    expect(savedOperationNumber(m, "operation:o10")).toBe(1);
    expect(savedOperationNumber(m, "operation:o20")).toBe(2);
    expect(numbers(m)).toEqual({ "operation:o20": 1, "operation:o10": 2 });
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
      "operation:mid": 2,
      "operation:o10": 3
    });
  });
});

describe("operationLabels", () => {
  // Four operations A, B, C, D in that order, each "After Previous".
  const four = () => {
    const m = fresh();
    run(createRow(m, { entity: "operation", parent: null, fields: {} }, "c"));
    run(createRow(m, { entity: "operation", parent: null, fields: {} }, "d"));
    return m;
  };
  const labels = (m: MethodModel) => [...operationLabels(m).values()];
  const withPrevious = { operationOrder: "With Previous" };

  it("numbers operations that run one after another 1, 2, 3…", () => {
    expect(labels(four())).toEqual(["1", "2", "3", "4"]);
  });

  it("relabels when an operation's order changes, and back when undone", () => {
    const m = four();
    const before = operationLabels(m);
    const command = run(setFields(m, "operation:d", withPrevious));
    expect(labels(m)).toEqual(["1", "2", "3a", "3b"]);
    undoCommand(command);
    expect(labels(m)).toEqual(["1", "2", "3", "4"]);
    // Each change of order computes the labels again; no change returns the cached ones.
    expect(operationLabels(m)).not.toBe(before);
    expect(operationLabels(m)).toBe(operationLabels(m));
  });

  it("reads a saved With Previous and moves its group with a move", () => {
    const head = doc();
    head.rows.operation[0]!.operationOrder = "With Previous";
    const m = buildModel(head);
    expect(labels(m)).toEqual(["1a", "1b"]);
    run(moveRows(m, ["operation:o20"], { after: null }));
    // Now first, it starts the routing; the one after it runs after it.
    expect(labels(m)).toEqual(["1", "2"]);
    expect(savedOperationLabel(m, "operation:o20")).toBe("1b");
  });

  it("gives each operation its group and the group before it", () => {
    const m = four();
    run(setFields(m, "operation:c", withPrevious));
    expect(operationSequences(m).get("operation:c")).toEqual({
      label: "2b",
      order: "With Previous",
      isFirst: false,
      previousLabel: "2a",
      groupLabels: ["2a", "2b"],
      groupPrevLabels: ["1"],
      groupIndex: 1
    });
    expect(operationSequences(m).get("operation:o10")).toMatchObject({
      isFirst: true,
      previousLabel: null,
      groupPrevLabels: []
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

describe("duplicateRow", () => {
  it("copies a step right after it, with its links and without its key, as one undo step", () => {
    const m = fresh();
    run(setFields(m, "step:s2", { key: "torque" }));
    const command = run(duplicateRow(m, "step:s2", lineage));
    expect(m.children.get(groupKey("operation:o10", "step"))).toEqual([
      "step:s1",
      "step:s2",
      "step:new1"
    ]);
    expect(m.links.get("step:new1")).toEqual(m.links.get("step:s2"));
    const create = changes(m).find(
      (c) => c.op === "create" && c.entity === "step"
    );
    expect(create).toMatchObject({
      lineageId: "new1",
      parent: { lineageId: "o10" },
      position: { after: { lineageId: "s2" } },
      fields: { name: "Inspect" }
    });
    expect(create && "fields" in create && create.fields).not.toHaveProperty(
      "key"
    );
    expect(create && "fields" in create && create.fields).not.toHaveProperty(
      "id"
    );

    undoCommand(command);
    expect(m.children.get(groupKey("operation:o10", "step"))).toEqual([
      "step:s1",
      "step:s2"
    ]);
    expect(m.links.has("step:new1")).toBe(false);
  });

  it("copies an operation after it with its steps, parts and tools, linked to the copies", () => {
    const m = fresh();
    run(duplicateRow(m, "operation:o10", lineage));
    expect(m.children.get(groupKey(null, "operation"))).toEqual([
      "operation:o10",
      "operation:new1",
      "operation:o20"
    ]);
    const steps = m.children.get(groupKey("operation:new1", "step")) ?? [];
    expect(steps.map((k) => m.rows.get(k)!.data.name)).toEqual([
      "Deburr",
      "Inspect"
    ]);
    const [part] = m.children.get(groupKey("operation:new1", "material"))!;
    expect(m.children.get(groupKey("operation:new1", "tool"))).toHaveLength(1);
    expect(m.links.get(steps[1]!)).toEqual([
      { entity: "materialStep", target: part, quantity: 2 }
    ]);
    // The original keeps its own rows and links.
    expect(m.children.get(groupKey("operation:o10", "step"))).toEqual([
      "step:s1",
      "step:s2"
    ]);
  });

  it("copies a part listed under a step right under it, linked to that step", () => {
    const m = fresh();
    run(duplicateRow(m, "material:m1", lineage, "step:s2"));
    expect(rowsListedUnder(m, "operation:o10", "step:s2", "material")).toEqual([
      "material:m1",
      "material:new1"
    ]);
    expect(m.links.get("step:s2")).toContainEqual({
      entity: "materialStep",
      target: "material:new1",
      quantity: 2
    });
  });

  it("copies a tool listed under a step right under it", () => {
    const m = fresh();
    run(
      linkStep(m, "step:s1", {
        entity: "toolStep",
        target: "tool:t1",
        quantity: null
      })
    );
    run(duplicateRow(m, "tool:t1", lineage, "step:s1"));
    expect(rowsListedUnder(m, "operation:o10", "step:s1", "tool")).toEqual([
      "tool:t1",
      "tool:new1"
    ]);
  });

  it("does not copy a deleted row", () => {
    const m = fresh();
    run(deleteRows(m, ["step:s1"]));
    expect(duplicateRow(m, "step:s1", lineage)).toBeNull();
  });
});

describe("parts and tools in one list", () => {
  // o10 lists two parts (orders 1 and 3) and two tools: one at 2, one saved
  // before tools had an order.
  const listed = (): MethodDocument => {
    const d = doc();
    return {
      ...d,
      materialSteps: [],
      rows: {
        ...d.rows,
        material: [
          {
            id: "ma",
            lineageId: "ma",
            order: 1,
            methodOperationId: "op10",
            quantity: 1
          },
          {
            id: "mb",
            lineageId: "mb",
            order: 3,
            methodOperationId: "op10",
            quantity: 1
          }
        ],
        tool: [
          {
            id: "ta",
            lineageId: "ta",
            operationId: "op10",
            order: 2,
            quantity: 1
          },
          {
            id: "tb",
            lineageId: "tb",
            operationId: "op10",
            order: null,
            quantity: 1
          }
        ]
      }
    };
  };

  it("lists an operation's parts and tools together on their order, one with no order last", () => {
    const m = buildModel(listed());
    expect(listedRows(m, "operation:o10", null)).toEqual([
      "material:ma",
      "tool:ta",
      "material:mb",
      "tool:tb"
    ]);
  });

  it("puts a tool between two parts halfway between their orders, and calls it Moved", () => {
    const m = buildModel(listed());
    const order = listedOrderAt(m, "tool:tb", "operation:o10", null, {
      side: "before",
      of: "material:mb"
    });
    expect(order).toBe(2.5);
    setFields(m, "tool:tb", { order });
    expect(listedRows(m, "operation:o10", null)).toEqual([
      "material:ma",
      "tool:ta",
      "tool:tb",
      "material:mb"
    ]);
    expect(rowChange(m, "tool:tb")).toMatchObject({
      moved: true,
      edited: false
    });
    expect(countChanges(m)).toMatchObject({ moved: 1, edited: 0 });
    expect(toChangeset(m).changes).toContainEqual({
      op: "update",
      entity: "tool",
      lineageId: "tb",
      fields: { order: 2.5 }
    });
  });

  it("puts a part first, before a tool, by an order under the first", () => {
    const m = buildModel(listed());
    expect(
      listedOrderAt(m, "material:mb", "operation:o10", null, {
        side: "before",
        of: "material:ma"
      })
    ).toBe(0);
  });

  it("gives no order to a row that would stay where it is", () => {
    const m = buildModel(listed());
    expect(
      listedOrderAt(m, "tool:ta", "operation:o10", null, {
        side: "after",
        of: "material:ma"
      })
    ).toBeNull();
  });

  it("shows no move when new orders leave every row where it was", () => {
    const m = buildModel(listed());
    setFields(m, "tool:ta", { order: 1.5 });
    expect(rowChange(m, "tool:ta")).toMatchObject({
      moved: false,
      edited: false
    });
    expect(countChanges(m)).toMatchObject({ moved: 0, edited: 0 });
  });

  it("gives a row put back in its saved place its saved order", () => {
    const m = buildModel(listed());
    setFields(m, "tool:ta", { order: 5 });
    expect(
      listedOrderAt(m, "tool:ta", "operation:o10", null, {
        side: "after",
        of: "material:ma"
      })
    ).toBe(2);
  });
});

describe("a new operation", () => {
  const routed = () => {
    const m = fresh();
    run(
      setFields(m, "operation:o10", {
        processId: "cut",
        workCenterId: "saw",
        setupUnit: "Total Hours",
        laborUnit: "Seconds/Piece",
        machineUnit: "Pieces/Hour",
        setupTime: 30,
        laborTime: 2
      })
    );
    run(
      setFields(m, "operation:o20", {
        processId: "weld",
        workCenterId: "cell",
        setupUnit: null,
        laborUnit: "Hours/Piece",
        machineUnit: "Minutes/Piece"
      })
    );
    return m;
  };

  it("takes the process, work center and units of the operation it follows, never its times", () => {
    const fields = newOperationFields(routed(), null, "operation:o10");
    expect(fields).toEqual({
      processId: "cut",
      workCenterId: "saw",
      setupUnit: "Total Hours",
      laborUnit: "Seconds/Piece",
      machineUnit: "Pieces/Hour"
    });
  });

  it("added last follows the last operation, and a unit it leaves empty is the default", () => {
    expect(newOperationFields(routed(), null, undefined)).toEqual({
      processId: "weld",
      workCenterId: "cell",
      setupUnit: NEW_OPERATION_UNITS.setupUnit,
      laborUnit: "Hours/Piece",
      machineUnit: "Minutes/Piece"
    });
  });

  it("the first operation starts with the default units", () => {
    expect(newOperationFields(routed(), null, null)).toEqual({
      setupUnit: "Total Minutes",
      laborUnit: "Minutes/Piece",
      machineUnit: "Minutes/Piece"
    });
    const empty = fresh();
    run(deleteRows(empty, ["operation:o10", "operation:o20"]));
    expect(newOperationFields(empty, null, undefined)).toEqual(
      NEW_OPERATION_UNITS
    );
  });
});

describe("onlyWorkCenterFor", () => {
  const workCenters = new Map<string, readonly string[]>([
    ["saw", ["cut"]],
    ["cell", ["weld", "grind"]],
    ["bench", ["grind"]]
  ]);
  it("suggests the one work center that runs the process", () => {
    expect(onlyWorkCenterFor("weld", workCenters)).toBe("cell");
  });
  it("suggests none when several or none run it, or no process is set", () => {
    expect(onlyWorkCenterFor("grind", workCenters)).toBeNull();
    expect(onlyWorkCenterFor("paint", workCenters)).toBeNull();
    expect(onlyWorkCenterFor(null, workCenters)).toBeNull();
    expect(onlyWorkCenterFor("weld", new Map())).toBeNull();
  });
});

describe("operationTypeFor", () => {
  const processTypes = new Map<string, string | null>([
    ["final-inspection", "Inspection"],
    ["assembly", "Assembly"],
    ["untyped", null]
  ]);
  it("gives an operation the type of its process", () => {
    expect(operationTypeFor("final-inspection", processTypes)).toBe(
      "Inspection"
    );
    expect(operationTypeFor("assembly", processTypes)).toBe("Assembly");
  });
  it("gives none for a process with no type, an unknown process or no process", () => {
    expect(operationTypeFor("untyped", processTypes)).toBeNull();
    expect(operationTypeFor("paint", processTypes)).toBeNull();
    expect(operationTypeFor(null, processTypes)).toBeNull();
    expect(operationTypeFor("assembly", new Map())).toBeNull();
  });
});

describe("a correction that waits for approval", () => {
  const waiting = "correction:waiting_1";
  const own = "operation:waiting_1/oc" as const;
  /** Op "Cut" with an Inspection step, and a correction only a request holds. */
  const model = () => {
    const base = { ...doc(), corrections: [] };
    const none = { step: [], slide: [], parameter: [], tool: [], material: [] };
    const waitingDoc: MethodDocument = {
      ...base,
      rows: {
        ...none,
        operation: [{ id: "op1", lineageId: "o1", order: 1 }],
        step: [
          {
            id: "s1",
            lineageId: "s1",
            operationId: "op1",
            sortOrder: 1,
            type: "Inspection"
          }
        ]
      },
      toolSteps: [],
      materialSteps: [],
      materialUses: [],
      correctionRows: {
        correction: [
          {
            id: "waiting_1",
            name: "Re-cut",
            description: null,
            returnTo: "Re-inspect",
            targetMethodOperationId: null,
            targetMethodOperationStepId: null,
            maxAttempts: null,
            order: 1
          }
        ],
        correctionTrigger: []
      }
    };
    return buildModel(
      waitingDoc,
      new Map([
        [
          "waiting_1",
          {
            ...waitingDoc,
            rows: {
              ...none,
              operation: [{ id: "waiting_2", lineageId: "oc", order: 1 }]
            },
            correctionRows: undefined
          }
        ]
      ])
    );
  };

  it("takes no change to itself, its own rows or what leads to it", () => {
    const m = model();
    expect(isLocked(m, waiting)).toBe(true);
    expect(isLocked(m, own)).toBe(true);
    expect(setFields(m, waiting, { name: "Other" })).toBeNull();
    expect(setFields(m, own, { setupTime: 1 })).toBeNull();
    expect(deleteRows(m, [waiting])).toBeNull();
    expect(
      createRow(m, { entity: "step", parent: own, fields: {} }, "new")
    ).toBeNull();
    expect(
      setTrigger(
        m,
        "step:s1",
        { listValue: "Failed", measurementCondition: null },
        waiting
      )
    ).toBeNull();
    expect(toChangeset(m).changes).toEqual([]);
  });

  it("leaves the rest of the method free to change", () => {
    const m = model();
    expect(isLocked(m, "operation:o1")).toBe(false);
    setFields(m, "operation:o1", { setupTime: 1 });
    expect(toChangeset(m).changes).toEqual([
      {
        op: "update",
        entity: "operation",
        lineageId: "o1",
        fields: { setupTime: 1 }
      }
    ]);
  });
});
