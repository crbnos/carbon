// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../../items.utils";
import {
  buildModel,
  countChanges,
  groupKey,
  type MethodModel,
  methodSize,
  redoCommand,
  replaceMethod,
  rowKey,
  toChangeset,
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

const root = (id: string, scope: Record<string, string> = {}) => ({
  type: "make" as const,
  id,
  revisionRootId: id,
  revision: 3,
  status: "Draft",
  itemId: id,
  readableId: id,
  itemName: null,
  version: 1,
  itemType: "Part",
  scope
});

const empty = {
  slide: [],
  parameter: [],
  toolSteps: [],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: {},
  labels: LABELS
};

/** The open Draft: Op 1 Paint with a part, a part on no operation, corrections Rework and Scrap. */
const target = (): MethodDocument => ({
  ...empty,
  root: root("mm"),
  rows: {
    operation: [
      { id: "top1", lineageId: "t1", order: 1, description: "Paint" }
    ],
    step: [
      {
        id: "tst1",
        lineageId: "ts1",
        operationId: "top1",
        sortOrder: 1,
        name: "Look",
        type: "List",
        listValues: ["Good", "Run"]
      }
    ],
    slide: [],
    parameter: [],
    tool: [],
    material: [
      {
        id: "tm1",
        lineageId: "tm1",
        order: 1,
        methodOperationId: "top1",
        itemId: "PAINT",
        quantity: 2
      },
      {
        id: "tm2",
        lineageId: "tm2",
        order: 2,
        methodOperationId: null,
        itemId: "BOX",
        quantity: 1
      }
    ]
  },
  materialSteps: [],
  toolSteps: [],
  correctionRows: {
    correction: [
      {
        id: "tcor_rework",
        name: "Rework",
        description: "Old",
        returnTo: "Continue",
        targetMethodOperationId: null,
        targetMethodOperationStepId: null,
        maxAttempts: 1,
        order: 1
      },
      {
        id: "tcor_scrap",
        name: "Scrap",
        description: null,
        returnTo: "Continue",
        targetMethodOperationId: null,
        targetMethodOperationStepId: null,
        maxAttempts: null,
        order: 2
      }
    ],
    correctionTrigger: [
      {
        id: "tctr_1",
        methodCorrectionId: "tcor_scrap",
        methodOperationStepId: "tst1",
        listValue: "Run",
        measurementCondition: null
      }
    ]
  }
});

/** The other item's version: Op 1 Cut (a part and a tool, both linked to Deburr), Op 2 Inspect (Check, mapped to Rework). */
const source = (): MethodDocument => ({
  ...empty,
  root: root("src"),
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
        type: "Task",
        key: "deburr"
      },
      {
        id: "s2",
        lineageId: "s2",
        operationId: "op2",
        sortOrder: 1,
        name: "Check",
        type: "List",
        listValues: ["Good", "Burr"]
      }
    ],
    slide: [],
    parameter: [],
    tool: [
      {
        id: "tl1",
        lineageId: "tl1",
        operationId: "op1",
        toolId: "SAW",
        quantity: 1
      }
    ],
    material: [
      {
        id: "m1",
        lineageId: "m1",
        order: 1,
        methodOperationId: "op1",
        itemId: "BAR",
        quantity: 3,
        makeMethodId: "src"
      },
      {
        id: "m2",
        lineageId: "m2",
        order: 2,
        methodOperationId: null,
        itemId: "BOLT",
        quantity: 4
      }
    ]
  },
  toolSteps: [{ toolId: "tl1", stepId: "s1" }],
  materialSteps: [{ materialId: "m1", stepId: "s1", quantity: 2 }],
  correctionRows: {
    correction: [
      {
        id: "scor_rework",
        name: "Rework",
        description: "Grind it",
        returnTo: "Earlier Operation",
        targetMethodOperationId: "op1",
        targetMethodOperationStepId: null,
        maxAttempts: 2,
        order: 1
      }
    ],
    correctionTrigger: [
      {
        id: "sctr_1",
        methodCorrectionId: "scor_rework",
        methodOperationStepId: "s2",
        listValue: "Burr",
        measurementCondition: null
      }
    ]
  }
});

/** The source correction's own rows. */
const sourceLevels = (): ReadonlyMap<string, MethodDocument> =>
  new Map([
    [
      "scor_rework",
      {
        ...empty,
        root: root("src", { methodCorrectionId: "scor_rework" }),
        rows: {
          operation: [
            { id: "cop1", lineageId: "c1", order: 1, description: "Grind" }
          ],
          step: [],
          slide: [],
          parameter: [],
          tool: [],
          material: []
        },
        toolSteps: [],
        materialSteps: []
      }
    ]
  ]);

/** The target correction's own rows, replaced by the source's. */
const targetLevels = (): ReadonlyMap<string, MethodDocument> =>
  new Map([
    [
      "tcor_rework",
      {
        ...empty,
        root: root("mm", { methodCorrectionId: "tcor_rework" }),
        rows: {
          operation: [
            { id: "tcop1", lineageId: "tc1", order: 1, description: "Sand" }
          ],
          step: [],
          slide: [],
          parameter: [],
          tool: [],
          material: []
        },
        toolSteps: [],
        materialSteps: []
      }
    ]
  ]);

let n = 0;
const lineage = () => `new${++n}`;
const models = () => {
  n = 0;
  return {
    m: buildModel(target(), targetLevels()),
    s: buildModel(source(), sourceLevels())
  };
};
const BOTH = { billOfMaterial: true, billOfProcess: true };

/** Every slot a command writes, as plain values. */
const snapshot = (m: MethodModel) => ({
  rows: [...m.rows.keys()],
  parent: [...m.parent],
  children: [...m.children],
  links: [...m.links],
  uses: [...m.uses],
  triggers: [...m.triggers],
  edits: [...m.edits].map(([k, v]) => [k, [...v]]),
  created: [...m.created],
  moved: [...m.moved],
  deleted: [...m.deleted]
});

describe("replaceMethod", () => {
  it("counts a method's operations and its parts on operations and on none", () => {
    const { m, s } = models();
    expect(methodSize(m)).toEqual({ operations: 1, parts: 2 });
    expect(methodSize(s)).toEqual({ operations: 2, parts: 2 });
  });

  it("replaces the rows with new copies of the source's, links and triggers pointed at the copies", () => {
    const { m, s } = models();
    const command = replaceMethod(m, s, lineage, BOTH);
    expect(command?.length).toBeGreaterThan(0);
    const ops = m.children.get(groupKey(null, "operation"))!;
    expect(ops.map((k) => m.rows.get(k)!.data.description)).toEqual([
      "Cut",
      "Inspect"
    ]);
    // New lineages: a copy is a create, never the source's row.
    expect(ops.every((k) => m.created.has(k))).toBe(true);
    const [cut] = ops;
    const part = m.children.get(groupKey(cut!, "material"))![0]!;
    expect(m.rows.get(part)!.data).toEqual({ itemId: "BAR", quantity: 3 });
    const step = m.children.get(groupKey(cut!, "step"))![0]!;
    // A step's key names its inspection results: the copy starts without one.
    expect(m.rows.get(step)!.data).toEqual({ name: "Deburr", type: "Task" });
    const tool = m.children.get(groupKey(cut!, "tool"))![0]!;
    expect(m.links.get(step)).toEqual([
      { entity: "toolStep", target: tool, quantity: null },
      { entity: "materialStep", target: part, quantity: 2 }
    ]);
    expect(
      m.children
        .get(groupKey(null, "material"))!
        .map((k) => m.rows.get(k)!.data.itemId)
    ).toEqual(["BOLT"]);
    expect(methodSize(m)).toEqual({ operations: 2, parts: 2 });
    expect(countChanges(m)).toEqual({
      edited: 1,
      // The 8 copied rows, and the copied step result that starts a correction.
      created: 9,
      moved: 0,
      deleted: 5,
      // The copies' links, pointed at the copied rows.
      linked: 2,
      unlinked: 0
    });
  });

  it("keeps a correction named like the source's with the source's values and rows, and deletes the others", () => {
    const { m, s } = models();
    replaceMethod(m, s, lineage, BOTH);
    const rework = rowKey("correction", "tcor_rework");
    expect(m.children.get(groupKey(null, "correction"))).toEqual([rework]);
    expect(m.deleted.has(rowKey("correction", "tcor_scrap"))).toBe(true);
    const cut = m.children.get(groupKey(null, "operation"))![0]!;
    expect(Object.fromEntries(m.edits.get(rework)!)).toEqual({
      description: "Grind it",
      returnTo: "Earlier Operation",
      targetOperation: cut,
      maxAttempts: 2
    });
    expect(
      m.children
        .get(groupKey(rework, "operation"))!
        .map((k) => m.rows.get(k)!.data.description)
    ).toEqual(["Grind"]);
    const inspect = m.children.get(groupKey(null, "operation"))![1]!;
    const check = m.children.get(groupKey(inspect, "step"))![0]!;
    expect(m.triggers.get(check)).toEqual([
      {
        id: null,
        listValue: "Burr",
        measurementCondition: null,
        correction: rework
      }
    ]);
  });

  it("saves as creates of the copies and deletes of the replaced rows", () => {
    const { m, s } = models();
    replaceMethod(m, s, lineage, BOTH);
    const { changes } = toChangeset(m);
    const summary = changes.map((c) =>
      c.op === "create" ? `create ${c.entity}` : `${c.op} ${c.entity}`
    );
    expect(summary.filter((c) => c === "create operation")).toHaveLength(3);
    expect(summary).toContain("update correction");
    expect(summary).toContain("create correctionTrigger");
    expect(summary).toContain("delete correction");
    expect(
      changes.filter((c) => c.op === "delete").map((c) => c.lineageId)
    ).toEqual(expect.arrayContaining(["t1", "tm1", "tm2", "tcor_scrap"]));
  });

  it("undo restores the method exactly, and redo applies the copy again", () => {
    const { m, s } = models();
    const before = snapshot(m);
    const command = replaceMethod(m, s, lineage, BOTH)!;
    const after = snapshot(m);
    const changes = toChangeset(m).changes;
    undoCommand(command);
    expect(snapshot(m)).toEqual(before);
    expect(toChangeset(m).changes).toEqual([]);
    redoCommand(command);
    expect(snapshot(m)).toEqual(after);
    expect(toChangeset(m).changes).toEqual(changes);
  });

  it("a bill of material alone replaces the parts, on no operation, and keeps the operations", () => {
    const { m, s } = models();
    replaceMethod(m, s, lineage, {
      billOfMaterial: true,
      billOfProcess: false
    });
    expect(m.children.get(groupKey(null, "operation"))).toEqual([
      "operation:t1"
    ]);
    expect(m.children.get(groupKey("operation:t1", "material"))).toEqual([]);
    expect(
      m.children
        .get(groupKey(null, "material"))!
        .map((k) => m.rows.get(k)!.data.itemId)
    ).toEqual(["BOLT", "BAR"]);
    expect(m.children.get(groupKey(null, "correction"))).toHaveLength(2);
  });

  it("a bill of process alone replaces the operations and corrections, and keeps the parts on no operation", () => {
    const { m, s } = models();
    replaceMethod(m, s, lineage, {
      billOfMaterial: false,
      billOfProcess: true
    });
    expect(
      m.children
        .get(groupKey(null, "material"))!
        .map((k) => m.rows.get(k)!.data.itemId)
    ).toEqual(["BOX", "PAINT"]);
    const cut = m.children.get(groupKey(null, "operation"))![0]!;
    expect(m.children.get(groupKey(cut, "material")) ?? []).toEqual([]);
    const step = m.children.get(groupKey(cut, "step"))![0]!;
    // The part was not copied: only the tool link comes with the step.
    expect(m.links.get(step)?.map((l) => l.entity)).toEqual(["toolStep"]);
  });

  describe("points of use", () => {
    // The source's Check step uses 2 SCREW from its kit line m1 (on Cut).
    const kitModels = () => {
      n = 0;
      const doc = source();
      doc.materialUses = [
        {
          id: "mu1",
          kitMaterialId: "m1",
          itemId: "SCREW",
          stepId: "s2",
          quantity: 2
        }
      ];
      return {
        m: buildModel(target(), targetLevels()),
        s: buildModel(doc, sourceLevels())
      };
    };

    it("a copied step keeps its points of use of the copied kit line, saved as creates naming the new line", () => {
      const { m, s } = kitModels();
      replaceMethod(m, s, lineage, BOTH);
      const [cut, inspect] = m.children.get(groupKey(null, "operation"))!;
      const kit = m.children.get(groupKey(cut!, "material"))![0]!;
      const check = m.children.get(groupKey(inspect!, "step"))![0]!;
      expect(m.uses.get(check)).toEqual([
        { kit, itemId: "SCREW", quantity: 2 }
      ]);
      const { changes } = toChangeset(m);
      expect(changes).toContainEqual(
        expect.objectContaining({
          op: "create",
          entity: "materialUse",
          fields: {
            kitMaterial: { lineageId: m.rows.get(kit)!.lineageId },
            itemId: "SCREW",
            quantity: 2
          }
        })
      );
    });

    it("a use of a kit line the copy does not bring is left behind", () => {
      const { m, s } = kitModels();
      replaceMethod(m, s, lineage, {
        billOfMaterial: false,
        billOfProcess: true
      });
      const inspect = m.children.get(groupKey(null, "operation"))![1]!;
      const check = m.children.get(groupKey(inspect, "step"))![0]!;
      expect(m.uses.get(check)).toBeUndefined();
    });
  });

  it("does nothing when neither bill is chosen", () => {
    const { m, s } = models();
    expect(
      replaceMethod(m, s, lineage, {
        billOfMaterial: false,
        billOfProcess: false
      })
    ).toBeNull();
  });
});
