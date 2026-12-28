// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../../items.utils";
import {
  buildModel,
  countChanges,
  createRow,
  deleteRows,
  duplicateRow,
  groupKey,
  liveTriggers,
  loadModel,
  type MethodModel,
  moveRows,
  operationLabel,
  operationLabels,
  redoCommand,
  refusalRowKey,
  rowChange,
  rowKey,
  setFields,
  setTrigger,
  toChangeset,
  triggersOf,
  undoCommand
} from "./model";

const LABELS = {
  items: {},
  processes: {},
  workCenters: {},
  procedures: {},
  supplierProcesses: {},
  storageUnits: {}
};

const root = (scope: Record<string, string> = {}) => ({
  type: "make" as const,
  id: "mm",
  revisionRootId: "mm",
  revision: 3,
  status: "Draft",
  itemId: "ASSY",
  readableId: "ASSY",
  itemName: null,
  version: 1,
  itemType: "Part",
  scope
});

const empty = {
  slide: [],
  parameter: [],
  tool: [],
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: {},
  labels: LABELS
};

/** The routing: Op 1 Cut (Deburr), Op 2 Inspect (Check, a List step), one correction mapped from Check's "Burr". */
const routing = (): MethodDocument => ({
  ...empty,
  root: root(),
  rows: {
    operation: [
      { id: "op1", lineageId: "o1", order: 1, description: "Cut" },
      { id: "op2", lineageId: "o2", order: 2, description: "Inspect" }
    ],
    step: [
      {
        id: "s1",
        lineageId: "s1",
        operationId: "op1",
        sortOrder: 1,
        name: "Deburr",
        type: "Task"
      },
      {
        id: "s2",
        lineageId: "s2",
        operationId: "op2",
        sortOrder: 1,
        name: "Check",
        type: "List",
        listValues: ["Good", "Burr", "Crack"]
      }
    ],
    slide: [],
    parameter: [],
    tool: [],
    material: []
  },
  correctionRows: {
    correction: [
      {
        id: "mcor_a",
        name: "Rework",
        description: null,
        returnTo: "Re-inspect",
        targetMethodOperationId: null,
        targetMethodOperationStepId: null,
        maxAttempts: 2,
        order: 1
      }
    ],
    correctionTrigger: [
      {
        id: "mctr_1",
        methodCorrectionId: "mcor_a",
        methodOperationStepId: "s2",
        listValue: "Burr",
        measurementCondition: null
      }
    ]
  }
});

/** The correction's own rows: its lineages are the routing's on purpose. */
const levels = (): ReadonlyMap<string, MethodDocument> =>
  new Map([
    [
      "mcor_a",
      {
        ...empty,
        root: root({ methodCorrectionId: "mcor_a" }),
        rows: {
          operation: [
            { id: "cop1", lineageId: "o1", order: 1, description: "Grind" }
          ],
          step: [
            {
              id: "cs1",
              lineageId: "s1",
              operationId: "cop1",
              sortOrder: 1,
              name: "Grind burr",
              type: "Task"
            }
          ],
          slide: [],
          parameter: [],
          tool: [],
          material: [
            {
              id: "cm1",
              lineageId: "m1",
              order: 1,
              methodOperationId: null,
              quantity: 1
            }
          ]
        }
      }
    ]
  ]);

let n = 0;
const lineage = () => `new${++n}`;
const fresh = (): MethodModel => {
  n = 0;
  return buildModel(routing(), levels());
};
const CORRECTION = rowKey("correction", "mcor_a");
const BURR = { listValue: "Burr", measurementCondition: null } as const;
const CRACK = { listValue: "Crack", measurementCondition: null } as const;

describe("correction rows", () => {
  it("keys a correction's own rows apart from the routing's, under the correction", () => {
    const m = fresh();
    const own = rowKey("operation", "o1", CORRECTION);
    expect(own).toBe("operation:mcor_a/o1");
    expect(m.rows.get(own)?.level).toBe(CORRECTION);
    expect(m.rows.get(rowKey("operation", "o1"))?.level).toBeNull();
    expect(m.children.get(groupKey(CORRECTION, "operation"))).toEqual([own]);
    expect(m.children.get(groupKey(own, "step"))).toEqual(["step:mcor_a/s1"]);
    // A correction's part on no operation sits under the correction.
    expect(m.children.get(groupKey(CORRECTION, "material"))).toEqual([
      "material:mcor_a/m1"
    ]);
    expect(m.children.get(groupKey(null, "correction"))).toEqual([CORRECTION]);
  });

  it("numbers the routing's operations apart from a correction's", () => {
    const m = fresh();
    expect([...operationLabels(m).values()]).toEqual(["1", "2"]);
    expect(operationLabel(m, rowKey("operation", "o1", CORRECTION))).toBe("1");
  });

  it("reads a trigger on its routing step, and the correction's triggers in routing order", () => {
    const m = fresh();
    expect(liveTriggers(m, rowKey("step", "s2"))).toEqual([
      { id: "mctr_1", ...BURR, correction: CORRECTION }
    ]);
    expect(triggersOf(m, CORRECTION).map((t) => t.step)).toEqual(["step:s2"]);
  });
});

describe("toChangeset levels", () => {
  it("names the correction on a change to its own rows, and none on the routing's", () => {
    const m = fresh();
    setFields(m, rowKey("operation", "o1", CORRECTION), {
      description: "Grind again"
    });
    setFields(m, rowKey("operation", "o1"), { description: "Saw" });
    const { changes, baseValues } = toChangeset(m);
    expect(changes).toEqual([
      {
        op: "update",
        level: { lineageId: "mcor_a" },
        entity: "operation",
        lineageId: "o1",
        fields: { description: "Grind again" }
      },
      {
        op: "update",
        entity: "operation",
        lineageId: "o1",
        fields: { description: "Saw" }
      }
    ]);
    expect(baseValues).toEqual({
      "operation:mcor_a/o1:description": "Grind",
      "operation:o1:description": "Cut"
    });
  });

  it("makes a new correction, its own operation by ref, and a trigger naming it", () => {
    const m = fresh();
    createRow(
      m,
      {
        entity: "correction",
        parent: null,
        fields: {
          name: "Scrap check",
          description: null,
          returnTo: "Earlier Operation",
          targetOperation: rowKey("operation", "o1"),
          maxAttempts: null,
          order: 2
        }
      },
      "c2"
    );
    const correction = rowKey("correction", "c2");
    createRow(
      m,
      {
        entity: "operation",
        parent: correction,
        fields: { description: "Re-cut" }
      },
      "o9"
    );
    setTrigger(m, rowKey("step", "s2"), CRACK, correction);
    const { changes } = toChangeset(m);
    expect(changes).toEqual([
      {
        op: "create",
        entity: "correction",
        ref: "c2",
        fields: {
          name: "Scrap check",
          description: null,
          returnTo: "Earlier Operation",
          targetOperation: { lineageId: "o1" },
          maxAttempts: null,
          order: 2
        }
      },
      {
        op: "create",
        level: { ref: "c2" },
        entity: "operation",
        ref: "o9",
        lineageId: "o9",
        position: { after: null },
        fields: { description: "Re-cut" }
      },
      {
        op: "create",
        entity: "correctionTrigger",
        ref: "s2|Crack",
        parent: { lineageId: "s2" },
        fields: {
          correction: { ref: "c2" },
          listValue: "Crack",
          measurementCondition: null
        }
      }
    ]);
  });

  it("moves a trigger to another correction as an update, and deletes one mapped to none", () => {
    const m = fresh();
    createRow(
      m,
      {
        entity: "correction",
        parent: null,
        fields: { name: "Other", returnTo: "Continue", order: 2 }
      },
      "c2"
    );
    const step = rowKey("step", "s2");
    setTrigger(m, step, BURR, rowKey("correction", "c2"));
    expect(toChangeset(m).changes.at(-1)).toEqual({
      op: "update",
      entity: "correctionTrigger",
      lineageId: "mctr_1",
      fields: { correction: { ref: "c2" } }
    });
    setTrigger(m, step, BURR, null);
    expect(toChangeset(m).changes.at(-1)).toEqual({
      op: "delete",
      entity: "correctionTrigger",
      lineageId: "mctr_1"
    });
    // Mapped back, it is the saved trigger again: no change.
    setTrigger(m, step, BURR, CORRECTION);
    expect(
      toChangeset(m).changes.filter((c) => c.entity === "correctionTrigger")
    ).toEqual([]);
  });

  it("counts each trigger as the review tells it: one added, one removed, one moved to another correction", () => {
    const step = rowKey("step", "s2");
    const added = fresh();
    setTrigger(added, step, CRACK, CORRECTION);
    expect(countChanges(added)).toMatchObject({ created: 1, edited: 0 });

    const removed = fresh();
    setTrigger(removed, step, BURR, null);
    expect(countChanges(removed)).toMatchObject({ deleted: 1, edited: 0 });

    const moved = fresh();
    createRow(
      moved,
      {
        entity: "correction",
        parent: null,
        fields: { name: "Other", returnTo: "Continue", order: 2 }
      },
      "c2"
    );
    setTrigger(moved, step, BURR, rowKey("correction", "c2"));
    // The new correction, and the step whose result now leads to it.
    expect(countChanges(moved)).toMatchObject({
      created: 1,
      deleted: 0,
      edited: 1
    });
  });

  it("a deleted correction is named alone: its own rows and triggers go with it", () => {
    const m = fresh();
    deleteRows(m, [CORRECTION]);
    expect(toChangeset(m).changes).toEqual([
      { op: "delete", entity: "correction", lineageId: "mcor_a" }
    ]);
    expect(liveTriggers(m, rowKey("step", "s2"))).toEqual([]);
    expect(countChanges(m)).toEqual({
      edited: 0,
      created: 0,
      moved: 0,
      deleted: 1,
      linked: 0,
      unlinked: 0
    });
  });

  it("an item method's deleted correction operation leaves its parts on the correction", () => {
    const m = fresh();
    const op = rowKey("operation", "o1", CORRECTION);
    createRow(
      m,
      { entity: "material", parent: op, fields: { quantity: 1 } },
      "m9"
    );
    deleteRows(m, [op]);
    expect(m.parent.get(rowKey("material", "m9", CORRECTION))).toBe(CORRECTION);
    const deletes = toChangeset(m).changes.filter((c) => c.op === "delete");
    expect(deletes).toEqual([
      {
        op: "delete",
        level: { lineageId: "mcor_a" },
        entity: "operation",
        lineageId: "o1"
      }
    ]);
  });

  it("keeps a row on its level: a routing step is not moved onto a correction's operation", () => {
    const m = fresh();
    expect(
      moveRows(m, [rowKey("step", "s1")], {
        to: rowKey("operation", "o1", CORRECTION)
      })
    ).toBeNull();
  });

  it("copies a correction with its own rows on a new level, under a new name, without its triggers", () => {
    const m = fresh();
    const command = duplicateRow(
      m,
      CORRECTION,
      lineage,
      null,
      (name) => `${name} (copy)`
    );
    const copy = rowKey("correction", "new1");
    expect(m.rows.get(copy)?.data).toMatchObject({
      name: "Rework (copy)",
      order: 2
    });
    expect(m.children.get(groupKey(copy, "operation"))).toEqual([
      "operation:new1/new2"
    ]);
    expect(triggersOf(m, copy)).toEqual([]);
    undoCommand(command!);
    expect(m.rows.has(copy)).toBe(false);
    redoCommand(command!);
    expect(rowChange(m, copy).isNew).toBe(true);
  });
});

describe("loadModel levels", () => {
  it("a saved draft with corrections restores to the same changeset", () => {
    const m = fresh();
    createRow(
      m,
      {
        entity: "correction",
        parent: null,
        fields: {
          name: "New",
          description: null,
          returnTo: "Continue",
          targetOperation: null,
          targetStep: null,
          maxAttempts: null,
          order: 2
        }
      },
      "c2"
    );
    const correction = rowKey("correction", "c2");
    createRow(
      m,
      { entity: "operation", parent: correction, fields: { description: "A" } },
      "o9"
    );
    createRow(
      m,
      {
        entity: "step",
        parent: rowKey("operation", "o9", correction),
        fields: { name: "Do" }
      },
      "s9"
    );
    setFields(m, rowKey("step", "s1", CORRECTION), { name: "Grind more" });
    setFields(m, CORRECTION, { maxAttempts: 3 });
    setTrigger(m, rowKey("step", "s2"), CRACK, correction);
    const saved = toChangeset(m);
    const restored = loadModel(routing(), saved, lineage, levels());
    expect(restored.extra).toEqual([]);
    expect(toChangeset(restored).changes).toEqual(saved.changes);
    expect(countChanges(restored)).toEqual(countChanges(m));
  });
});

describe("refusalRowKey", () => {
  it("shows a refusal on its correction's row, and a trigger's on its step", () => {
    const m = fresh();
    expect(
      refusalRowKey(m, {
        entity: "step",
        key: "s1",
        level: { lineageId: "mcor_a" }
      })
    ).toBe("step:mcor_a/s1");
    expect(refusalRowKey(m, { entity: "correction", key: "mcor_a" })).toBe(
      CORRECTION
    );
    expect(
      refusalRowKey(m, { entity: "correctionTrigger", key: "mctr_1" })
    ).toBe("step:s2");
    expect(
      refusalRowKey(m, { entity: "correctionTrigger", key: "s1|Burr" })
    ).toBe("step:s1");
  });
});
