// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import { flowInputOf } from "./flow-input";
import { mentionedItemIds, methodWarnings } from "./method-warnings";
import {
  buildModel,
  createRow,
  rowKey,
  setFields,
  setTrigger
} from "./state/model";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});
const op = (id: string, order: number) =>
  row(id, {
    order,
    description: id,
    operationOrder: "After Previous",
    operationType: "Process",
    workCenterId: "wc"
  });
const step = (id: string, operationId: string, values = {}) =>
  row(id, { operationId, sortOrder: 1, name: id, type: "Task", ...values });
const line = (
  id: string,
  operationId: string | null,
  itemId: string,
  values: Record<string, unknown> = {}
) =>
  row(id, {
    methodOperationId: operationId,
    itemId,
    itemType: "Part",
    methodType: "Pull from Inventory",
    quantity: 1,
    unitOfMeasureCode: "EA",
    order: 1,
    ...values
  });

const doc = (overrides: Partial<MethodDocument> = {}): MethodDocument => ({
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 1,
    status: "Draft",
    itemId: "FS-1000",
    readableId: "FS-1000",
    itemName: null,
    version: 1,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [op("op1", 1), op("op2", 2)],
    step: [step("s1", "op1"), step("s2", "op2")],
    slide: [],
    parameter: [],
    tool: [],
    material: []
  },
  toolSteps: [],
  materialSteps: [],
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
  },
  ...overrides
});

const codes = (d: MethodDocument) => {
  const model = buildModel(d);
  return methodWarnings(model, d, flowInputOf(model, d)).map((w) => [
    w.code,
    w.target,
    w.count ?? null
  ]);
};

const withRows = (rows: Partial<MethodDocument["rows"]>, rest = {}) => {
  const base = doc();
  return doc({ rows: { ...base.rows, ...rows }, ...rest });
};

describe("methodWarnings", () => {
  it("names a kit whose parts no step uses, with how many", () => {
    const d = withRows(
      { material: [line("kit", "op1", "KIT", { kit: true })] },
      {
        kitContents: new Map([
          [
            "kit",
            new Map([
              ["A", 1],
              ["B", 2]
            ])
          ]
        ]),
        materialUses: [
          {
            id: "u",
            kitMaterialId: "kit",
            itemId: "B",
            stepId: "s2",
            quantity: 1
          }
        ]
      }
    );
    expect(codes(d)).toContainEqual([
      "kit-parts-unplaced",
      "material:L-kit",
      2
    ]);
  });

  it("names a kit with no parts: its item has no Active method", () => {
    const d = withRows({
      material: [line("kit", "op1", "KIT", { kit: true })]
    });
    expect(codes(d)).toContainEqual(["kit-empty", "material:L-kit", null]);
  });

  it("names a part no step takes, once another part on its operation is linked to a step", () => {
    const d = withRows(
      {
        material: [line("a", "op1", "A"), line("b", "op1", "B")]
      },
      { materialSteps: [{ materialId: "a", stepId: "s1", quantity: null }] }
    );
    expect(codes(d)).toContainEqual(["part-at-no-step", "material:L-b", null]);
    expect(codes(d)).not.toContainEqual([
      "part-at-no-step",
      "material:L-a",
      null
    ]);
  });

  it("names a part no step takes, once a step on its operation uses a kit's part", () => {
    const d = withRows(
      {
        material: [
          line("kit", "op1", "KIT", { kit: true }),
          line("b", "op2", "B")
        ]
      },
      {
        kitContents: new Map([["kit", new Map([["A", 1]])]]),
        materialUses: [
          {
            id: "u",
            kitMaterialId: "kit",
            itemId: "A",
            stepId: "s2",
            quantity: 1
          }
        ]
      }
    );
    expect(codes(d)).toContainEqual(["part-at-no-step", "material:L-b", null]);
  });

  it("names a part on no operation while the method has operations", () => {
    const d = withRows({ material: [line("a", null, "A")] });
    expect(codes(d)).toContainEqual([
      "part-no-operation",
      "material:L-a",
      null
    ]);
  });

  it("names no part on no operation when the method has no operations, as a kit's own method", () => {
    const d = withRows({
      operation: [],
      step: [],
      material: [line("a", null, "A"), line("b", null, "B")]
    });
    expect(codes(d).map(([code]) => code)).not.toContain("part-no-operation");
  });

  it("says nothing about steps when no step on the operation names a part", () => {
    const d = withRows({ material: [line("a", "op1", "A")] });
    expect(codes(d).map(([code]) => code)).not.toContain("part-at-no-step");
  });

  it("puts a part off its step's operation first, as it blocks the save", () => {
    const d = withRows(
      { material: [line("a", "op2", "A"), line("b", null, "B")] },
      { materialSteps: [{ materialId: "a", stepId: "s1", quantity: null }] }
    );
    const model = buildModel(d);
    const all = methodWarnings(model, d, flowInputOf(model, d));
    expect(all[0]).toMatchObject({
      code: "part-off-operation",
      target: "material:L-a",
      blocks: true
    });
  });

  it("names a made part with no method of its own", () => {
    const d = withRows({
      material: [line("sub", "op1", "SUB", { methodType: "Make to Order" })]
    });
    expect(codes(d)).toContainEqual([
      "made-part-no-method",
      "material:L-sub",
      null
    ]);
  });

  it("names no step use for a part on no operation of its own", () => {
    const d = withRows(
      { material: [line("a", "op1", "A"), line("b", null, "B")] },
      { materialSteps: [{ materialId: "a", stepId: "s1", quantity: null }] }
    );
    const found = codes(d);
    expect(found).toContainEqual(["part-no-operation", "material:L-b", null]);
    expect(found.map(([code]) => code)).not.toContain("part-at-no-step");
  });

  // A line added in the editor has no id: the save links the item's method then.
  const withNewLines = (
    lines: { itemId: string; values: Record<string, unknown> }[],
    items: MethodDocument["labels"]["items"]
  ) => {
    const base = doc();
    const d = doc({ labels: { ...base.labels, items } });
    const model = buildModel(d);
    for (const [i, { itemId, values }] of lines.entries())
      createRow(
        model,
        {
          entity: "material",
          parent: rowKey("operation", "L-op1"),
          fields: { itemId, quantity: 1, unitOfMeasureCode: "EA", ...values }
        },
        `new-${i}`
      );
    return methodWarnings(model, d, flowInputOf(model, d)).map((w) => [
      w.code,
      w.target
    ]);
  };
  const label = (id: string, makeMethodId: string | null) => ({
    readableIdWithRevision: id,
    name: id,
    unitOfMeasureCode: "EA",
    itemTrackingType: "Inventory",
    looseKit: false,
    makeMethodId
  });

  it("names no method missing for an unsaved made part whose item has one", () => {
    const found = withNewLines(
      [{ itemId: "SUB", values: { methodType: "Make to Order" } }],
      { SUB: label("SUB", "mm-sub") }
    );
    expect(found.map(([code]) => code)).not.toContain("made-part-no-method");
  });

  it("names an unsaved kit empty only when its item has no method to read its parts from", () => {
    const kit = { methodType: "Make to Order", kit: true };
    const found = withNewLines(
      [
        { itemId: "K1", values: kit },
        { itemId: "K2", values: kit }
      ],
      { K1: label("K1", "mm-k1"), K2: label("K2", null) }
    );
    expect(found.filter(([code]) => code === "kit-empty")).toEqual([
      ["kit-empty", "material:new-1"]
    ]);
  });

  it("names Measurement, List and Inspection steps missing what their type needs", () => {
    const d = withRows({
      step: [
        step("m", "op1", { type: "Measurement" }),
        step("l", "op1", { type: "List", listValues: [] }),
        step("i", "op2", { type: "Inspection" }),
        step("ok", "op2", { type: "Measurement", maxValue: 3 })
      ]
    });
    const found = codes(d);
    expect(found).toContainEqual(["measurement-no-limits", "step:L-m", null]);
    expect(found).toContainEqual(["list-no-options", "step:L-l", null]);
    expect(found).toContainEqual(["inspection-no-result", "step:L-i", null]);
    expect(found.map(([, target]) => target)).not.toContain("step:L-ok");
  });

  it("names a step whose text names a part that is not on the method", () => {
    const text = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: { id: "A" } },
            { type: "mention", attrs: { id: "GONE" } }
          ]
        }
      ]
    };
    const d = withRows({
      step: [step("s1", "op1", { description: JSON.stringify(text) })],
      material: [line("a", "op1", "A")]
    });
    expect(codes(d)).toContainEqual(["mentions-missing-part", "step:L-s1", 1]);
  });

  it("leaves out steps and parts of an operation that is off", () => {
    const d = withRows({
      operation: [op("op1", 1), { ...op("op2", 2), active: false }],
      step: [step("s1", "op1"), step("i", "op2", { type: "Inspection" })]
    });
    expect(codes(d).map(([code]) => code)).not.toContain(
      "inspection-no-result"
    );
  });
});

describe("correction warnings", () => {
  const withCorrection = () =>
    withRows(
      {
        step: [
          step("s1", "op1"),
          step("s2", "op2", { type: "List", listValues: ["Good", "Burr"] })
        ]
      },
      {
        correctionRows: {
          correction: [
            {
              id: "mcor_a",
              name: "Rework",
              description: null,
              returnTo: "Continue",
              targetMethodOperationId: null,
              targetMethodOperationStepId: null,
              maxAttempts: null,
              order: 1
            }
          ],
          correctionTrigger: []
        }
      }
    );

  it("names a correction no step result leads to on its row, until a result does", () => {
    const d = withCorrection();
    const model = buildModel(d);
    const warn = () =>
      methodWarnings(model, d, flowInputOf(model, d))
        .filter((w) => w.code === "unreachable-correction")
        .map((w) => [w.target, w.operation]);
    expect(warn()).toEqual([["correction:mcor_a", null]]);
    setTrigger(
      model,
      rowKey("step", "L-s2"),
      { listValue: "Burr", measurementCondition: null },
      rowKey("correction", "mcor_a")
    );
    expect(warn()).toEqual([]);
  });

  it("names a correction that continues with no operations of its own, as it has nothing to run", () => {
    const d = withCorrection();
    const model = buildModel(d);
    const warn = () =>
      methodWarnings(model, d, flowInputOf(model, d))
        .filter((w) => w.code === "correction-no-operations")
        .map((w) => w.target);
    expect(warn()).toEqual(["correction:mcor_a"]);
    // Re-inspect runs a copy of the inspecting operation: it has work to do.
    const key = rowKey("correction", "mcor_a");
    setFields(model, key, { returnTo: "Re-inspect" });
    expect(warn()).toEqual([]);
    setFields(model, key, { returnTo: "Continue" });
    expect(warn()).toEqual(["correction:mcor_a"]);
    createRow(
      model,
      {
        entity: "operation",
        parent: rowKey("correction", "mcor_a"),
        fields: { description: "Repair" }
      },
      "rep"
    );
    expect(warn()).toEqual([]);
  });
});

describe("work center and process", () => {
  const centers = new Map([
    ["wc", ["cut"]],
    ["wc2", ["weld"]]
  ]);
  const codesWith = (d: MethodDocument) => {
    const model = buildModel(d);
    return methodWarnings(model, d, flowInputOf(model, d), centers).map((w) => [
      w.code,
      w.target
    ]);
  };

  it("names an operation whose work center does not run its process", () => {
    const d = withRows({
      operation: [
        { ...op("op1", 1), processId: "weld" },
        { ...op("op2", 2), processId: "cut" }
      ]
    });
    const found = codesWith(d).filter(
      ([code]) => code === "work-center-not-process"
    );
    expect(found).toEqual([["work-center-not-process", "operation:L-op1"]]);
  });

  it("says nothing of an outside operation or one with no process", () => {
    const d = withRows({
      operation: [
        {
          ...op("op1", 1),
          processId: "weld",
          operationType: "Outside Processing"
        },
        op("op2", 2)
      ]
    });
    expect(codesWith(d).map(([code]) => code)).not.toContain(
      "work-center-not-process"
    );
  });
});

describe("inspection operations", () => {
  const inspection = (values: Record<string, unknown> = {}) =>
    withRows({
      operation: [
        op("op1", 1),
        { ...op("op2", 2), operationType: "Inspection", ...values }
      ]
    });
  const found = (d: MethodDocument) =>
    codes(d).filter(([code]) =>
      String(code).startsWith("inspection-operation")
    );

  it("names an Inspection operation's steps: the floor runs its inspection plan, not them", () => {
    expect(found(inspection({ inspectionDocumentId: "plan" }))).toEqual([
      ["inspection-operation-steps", "operation:L-op2", 1]
    ]);
  });

  it("names an Inspection operation with no inspection plan", () => {
    const d = inspection();
    d.rows.step = [step("s1", "op1")];
    expect(found(d)).toEqual([
      ["inspection-operation-no-plan", "operation:L-op2", null]
    ]);
  });

  it("says nothing of a Process operation's steps, or of an Inspection operation that is off", () => {
    expect(found(doc())).toEqual([]);
    expect(found(inspection({ active: false }))).toEqual([]);
  });
});

describe("a correction's own operations", () => {
  const d = () =>
    withRows(
      {},
      {
        correctionRows: {
          correction: [
            {
              id: "mcor_a",
              name: "Rework",
              description: null,
              returnTo: "Re-inspect",
              targetMethodOperationId: null,
              targetMethodOperationStepId: null,
              maxAttempts: 1,
              order: 1
            }
          ],
          correctionTrigger: []
        }
      }
    );

  it("names one with no work center, as a routing operation is, until it has one", () => {
    const head = d();
    const model = buildModel(head);
    const warn = () =>
      methodWarnings(model, head, flowInputOf(model, head))
        .filter((w) => w.code === "no-work-center")
        .map((w) => w.target);
    expect(warn()).toEqual([]);
    createRow(
      model,
      {
        entity: "operation",
        parent: rowKey("correction", "mcor_a"),
        fields: { description: "Repair", operationType: "Process" }
      },
      "rep"
    );
    // A correction's own row is keyed under its correction.
    expect(warn()).toEqual(["operation:mcor_a/rep"]);
    setFields(model, "operation:mcor_a/rep", { workCenterId: "wc" });
    expect(warn()).toEqual([]);
  });

  it("names none for an outside operation", () => {
    const head = d();
    const model = buildModel(head);
    createRow(
      model,
      {
        entity: "operation",
        parent: rowKey("correction", "mcor_a"),
        fields: { operationType: "Outside Processing" }
      },
      "out"
    );
    expect(
      methodWarnings(model, head, flowInputOf(model, head)).map((w) => w.code)
    ).not.toContain("no-work-center");
  });
});

describe("mentionedItemIds", () => {
  it("reads mention nodes from stored JSON text, and nothing from plain text", () => {
    expect(
      mentionedItemIds({
        type: "doc",
        content: [{ type: "mention", attrs: { id: "X" } }]
      })
    ).toEqual(["X"]);
    expect(mentionedItemIds("Press the cap")).toEqual([]);
  });
});
