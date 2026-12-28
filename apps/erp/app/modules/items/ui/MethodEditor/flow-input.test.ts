// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import { flowInputOf } from "./flow-input";
import { layoutMethodFlow } from "./flow-layout";
import {
  buildModel,
  createRow,
  deleteRows,
  type RowKey,
  rowKey,
  setFields,
  setTrigger
} from "./state/model";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

const head: MethodDocument = {
  root: {
    type: "job",
    id: "jmm",
    revisionRootId: "jmm",
    revision: 1,
    status: "Planned",
    itemId: "ASSY",
    readableId: "J-1",
    itemName: null,
    version: null,
    itemType: null,
    scope: { jobId: "job" }
  },
  rows: {
    operation: [
      row("op20", {
        order: 2,
        description: "Join",
        operationOrder: "With Previous",
        operationType: "Assembly",
        workCenterId: "wc-bench",
        jobMakeMethodId: "jmm"
      }),
      row("op10", {
        order: 1,
        description: "Cut",
        operationOrder: "After Previous",
        operationType: "Process",
        processId: "saw",
        jobMakeMethodId: "jmm"
      })
    ],
    step: [
      row("s20", {
        operationId: "op20",
        sortOrder: 1,
        name: "Torque check",
        type: "List",
        listValues: ["OK", "Loose"]
      })
    ],
    slide: [],
    parameter: [row("p10", { operationId: "op10", key: "rpm", value: "900" })],
    tool: [row("t20", { operationId: "op20", toolId: "WRENCH", quantity: 1 })],
    material: [
      row("sub", {
        jobMakeMethodId: "jmm",
        jobOperationId: "op20",
        itemId: "SUB-1",
        quantity: 1,
        methodType: "Make to Order",
        order: 1
      }),
      row("glue", {
        jobMakeMethodId: "jmm",
        jobOperationId: null,
        itemId: "GLUE",
        itemType: "Part",
        quantity: 2,
        methodType: "Pull from Inventory",
        order: 2
      })
    ]
  },
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: { sub: "jmm-sub" },
  labels: {
    items: {
      GLUE: {
        readableIdWithRevision: "GLUE",
        name: "Glue",
        unitOfMeasureCode: "EA",
        itemTrackingType: "Batch",
        looseKit: false
      }
    },
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {},
    storageUnits: {}
  }
};

const OP10 = "operation:L-op10" as RowKey;
const OP20 = "operation:L-op20" as RowKey;

const input = (edit?: (model: ReturnType<typeof buildModel>) => void) => {
  const model = buildModel(head);
  edit?.(model);
  return flowInputOf(model, head);
};

describe("flowInputOf", () => {
  it("lists operations in order with their number", () => {
    const { operations } = input();
    expect(operations.map((op) => [op.key, op.number])).toEqual([
      [OP10, 1],
      [OP20, 2]
    ]);
    // Op 20 runs with Op 10: they share a number.
    expect(operations.map((op) => op.label)).toEqual(["1a", "1b"]);
    const join = operations[1]!;
    expect(join).toMatchObject({
      id: "op20",
      operationOrder: "With Previous",
      operationType: "Assembly",
      workCenterId: "wc-bench",
      toolCount: 1,
      parameterCount: 0
    });
    expect(join.steps).toEqual([
      {
        key: "step:L-s20",
        id: "s20",
        name: "Torque check",
        type: "List",
        listValues: ["OK", "Loose"],
        minValue: null,
        maxValue: null,
        unitOfMeasureCode: null
      }
    ]);
    expect(operations[0]).toMatchObject({
      processId: "saw",
      parameterCount: 1
    });
  });

  it("reads an edited field over the saved one", () => {
    const { operations } = input((model) =>
      setFields(model, OP20, { operationOrder: "After Previous" })
    );
    expect(operations[1]!.operationOrder).toBe("After Previous");
  });

  it("leaves a deleted operation out", () => {
    const { operations } = input((model) => deleteRows(model, [OP10]));
    expect(operations.map((op) => op.key)).toEqual([OP20]);
  });

  it("leaves an operation that is off out, with its steps, and keeps the others' numbers", () => {
    const { operations, offOperationKeys, offStepIds } = input((model) =>
      setFields(model, OP10, { active: false })
    );
    expect(operations.map((op) => [op.key, op.number])).toEqual([[OP20, 2]]);
    expect([...offOperationKeys]).toEqual([OP10]);
    expect([...offStepIds]).toEqual([]);
    const offJoin = input((model) => setFields(model, OP20, { active: false }));
    expect([...offJoin.offStepIds]).toEqual(["s20"]);
  });

  it("leaves a step that is off out of its operation", () => {
    const { operations, offStepIds } = input((model) =>
      setFields(model, "step:L-s20", { active: false })
    );
    expect(operations[1]!.steps).toEqual([]);
    expect([...offStepIds]).toEqual(["s20"]);
  });

  it("takes a Make part's child method from the row or the document", () => {
    const fromDocument = input().operations[1]!.parts[0]!;
    expect(fromDocument).toMatchObject({
      itemId: "SUB-1",
      childMethodId: "jmm-sub"
    });
    const fromRow = input((model) =>
      setFields(model, "material:L-sub", { materialMakeMethodId: "mm-sub" })
    ).operations[1]!.parts[0]!;
    expect(fromRow.childMethodId).toBe("mm-sub");
  });

  it("lists a deleted operation with its saved number", () => {
    const { operations, deleted } = input((model) => deleteRows(model, [OP10]));
    expect(operations.map((op) => op.key)).toEqual([OP20]);
    expect(deleted.map((op) => [op.key, op.number])).toEqual([[OP10, 1]]);
  });

  it("marks an edited operation as changed", () => {
    const { operations } = input((model) =>
      setFields(model, OP10, { description: "Saw" })
    );
    expect(operations[0]!.change).toEqual({
      isNew: false,
      edited: true,
      moved: false
    });
  });

  it("lists parts with no operation", () => {
    expect(input().unassignedParts.map((part) => part.key)).toEqual([
      "material:L-glue"
    ]);
  });

  it("lists the parts in a saved kit line and the operations that use them, and none on any other line", () => {
    const kitHead: MethodDocument = {
      ...head,
      materialUses: [
        {
          id: "u1",
          kitMaterialId: "sub",
          itemId: "GLUE",
          stepId: "s20",
          quantity: 1
        }
      ],
      kitContents: new Map([["sub", new Map([["GLUE", 2]])]])
    };
    const { operations, unassignedParts } = flowInputOf(
      buildModel(kitHead),
      kitHead
    );
    expect(operations[1]!.parts[0]!.kitItemIds).toEqual(["GLUE"]);
    expect(operations[1]!.parts[0]!.usedAt).toEqual([OP20]);
    expect(unassignedParts[0]!.kitItemIds).toEqual([]);
    expect(unassignedParts[0]!.usedAt).toEqual([]);
  });

  it("names the operation a correction goes back to by its flow key", () => {
    const correction = (targetOperationKey: string | null) => ({
      id: "rework",
      name: "Re-cut",
      returnTo: "Earlier Operation" as const,
      targetOperationKey,
      targetStepKey: null,
      maxAttempts: 2,
      operations: [],
      materials: [],
      triggers: []
    });
    const withTargets = {
      ...head,
      corrections: [correction("op10"), correction("gone"), correction(null)]
    };
    const keys = (edit?: (model: ReturnType<typeof buildModel>) => void) => {
      const model = buildModel(withTargets);
      edit?.(model);
      return flowInputOf(model, withTargets).corrections.map(
        (c) => c.targetOperationKey
      );
    };
    expect(keys()).toEqual([OP10, null, null]);
    // A deleted operation keeps its key, so the flow can tell it is gone.
    expect(keys((model) => deleteRows(model, [OP10]))[0]).toBe(OP10);
    // So does one that is off.
    expect(keys((model) => setFields(model, OP10, { active: false }))[0]).toBe(
      OP10
    );
  });
});

/** An item method: the same routing, one saved correction with its own operation, mapped from "Loose". */
const make: MethodDocument = {
  ...head,
  root: { ...head.root, type: "make", id: "mm", scope: {} },
  correctionRows: {
    correction: [
      {
        id: "mcor_a",
        name: "Re-torque",
        description: null,
        returnTo: "Earlier Operation",
        targetMethodOperationId: "op10",
        targetMethodOperationStepId: null,
        maxAttempts: 2,
        order: 1
      }
    ],
    correctionTrigger: [
      {
        id: "mctr_1",
        methodCorrectionId: "mcor_a",
        methodOperationStepId: "s20",
        listValue: "Loose",
        measurementCondition: null
      }
    ]
  }
};
const levels = new Map<string, MethodDocument>([
  [
    "mcor_a",
    {
      ...make,
      correctionRows: undefined,
      rows: {
        operation: [
          row("cop", {
            order: 1,
            description: "Tighten",
            operationType: "Process"
          })
        ],
        step: [],
        slide: [],
        parameter: [],
        tool: [],
        material: [
          row("cm", { itemId: "GLUE", quantity: 1, methodOperationId: null })
        ]
      }
    }
  ]
]);
const CORRECTION = "correction:mcor_a" as RowKey;
const STEP = "step:L-s20" as RowKey;

describe("flowInputOf on an item method", () => {
  const makeInput = (edit?: (model: ReturnType<typeof buildModel>) => void) => {
    const model = buildModel(make, levels);
    edit?.(model);
    return flowInputOf(model, make);
  };

  it("draws the model's corrections: their own operations and parts, the step results that lead to them", () => {
    const [correction] = makeInput().corrections;
    expect(correction).toMatchObject({
      id: "mcor_a",
      name: "Re-torque",
      returnTo: "Earlier Operation",
      targetOperationKey: OP10,
      maxAttempts: 2,
      materials: [{ itemId: "GLUE", quantity: 1, operationKey: null }],
      triggers: [
        { stepId: STEP, listValue: "Loose", measurementCondition: null }
      ]
    });
    expect(correction!.operations.map((op) => op.key)).toEqual([
      rowKey("operation", "L-cop", CORRECTION)
    ]);
  });

  it("draws an unsaved correction and edits, and leaves a deleted one out", () => {
    const corrections = makeInput((model) => {
      setFields(model, CORRECTION, { name: "Re-torque twice" });
      createRow(
        model,
        {
          entity: "correction",
          parent: null,
          fields: { name: "Scrap", returnTo: "Continue", order: 2 }
        },
        "c2"
      );
      setTrigger(
        model,
        STEP,
        { listValue: "OK", measurementCondition: null },
        rowKey("correction", "c2")
      );
    }).corrections;
    expect(corrections.map((c) => [c.id, c.name])).toEqual([
      ["mcor_a", "Re-torque twice"],
      ["c2", "Scrap"]
    ]);
    expect(corrections[1]!.triggers).toEqual([
      { stepId: STEP, listValue: "OK", measurementCondition: null }
    ]);
    expect(
      makeInput((model) => deleteRows(model, [CORRECTION])).corrections
    ).toEqual([]);
  });

  it("leaves out a trigger its step can no longer produce", () => {
    const [correction] = makeInput((model) =>
      setFields(model, STEP, { listValues: ["OK"] })
    ).corrections;
    expect(correction!.triggers).toEqual([]);
  });

  it("puts a decision after the step whose result leads to a correction, by the step's key", () => {
    const layout = layoutMethodFlow(makeInput());
    expect(
      layout.nodes.filter((n) => n.kind === "decision").map((n) => n.id)
    ).toEqual([`decision:${STEP}`]);
    expect(layout.nodes.some((n) => n.id === CORRECTION)).toBe(true);
  });
});
