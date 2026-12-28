// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument, RevisionChange } from "../../items.utils";
import {
  placeOfRow,
  plainText,
  reviewContext,
  reviewGroups,
  reviewValue
} from "./review-diff";
import {
  buildModel,
  createRow,
  deleteRows,
  moveRows,
  setFields
} from "./state/model";

const doc = (): MethodDocument => ({
  root: {
    type: "make",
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
      {
        id: "op10",
        lineageId: "o10",
        order: 10,
        description: "Cut",
        workCenterId: "wc-saw",
        laborTime: 2,
        laborUnit: "Hours/Piece"
      },
      { id: "op20", lineageId: "o20", order: 20, description: "Weld" }
    ],
    step: [
      {
        id: "s1",
        lineageId: "s1",
        operationId: "op10",
        sortOrder: 1,
        name: "Deburr"
      },
      {
        id: "s2",
        lineageId: "s2",
        operationId: "op10",
        sortOrder: 2,
        name: "Inspect"
      }
    ],
    slide: [],
    parameter: [],
    tool: [
      {
        id: "t1",
        lineageId: "t1",
        operationId: "op10",
        toolId: "tool-probe",
        quantity: 1
      }
    ],
    material: [
      {
        id: "m1",
        lineageId: "m1",
        order: 1,
        methodOperationId: null,
        itemId: "bolt",
        quantity: 4,
        unitOfMeasureCode: "EA"
      }
    ]
  },
  toolSteps: [],
  materialSteps: [],
  materialUses: [],
  kitContents: new Map(),
  corrections: [],
  rework: [],
  childMethods: {},
  labels: {
    items: {
      bolt: {
        readableIdWithRevision: "M4X8",
        name: "Bolt",
        unitOfMeasureCode: "EA",
        itemTrackingType: "Inventory",
        looseKit: false
      },
      "tool-probe": {
        readableIdWithRevision: "TL-PROBE",
        name: "Probe",
        unitOfMeasureCode: null,
        itemTrackingType: "Inventory",
        looseKit: false
      }
    },
    processes: {},
    workCenters: { "wc-saw": "Saw", "wc-tig": "TIG" },
    procedures: {},
    supplierProcesses: {},
    storageUnits: {}
  }
});

const setup = () => {
  const d = doc();
  const model = buildModel(d);
  return { model, labels: d.labels };
};

describe("reviewGroups", () => {
  it("names an operation that runs with another by its shared number, in a request's review too", () => {
    const d = doc();
    d.rows.operation[1]!.operationOrder = "With Previous";
    const model = buildModel(d);
    const diff: RevisionChange[] = [
      {
        entity: "operation",
        lineageId: "o20",
        op: "update",
        fields: { laborTime: { before: 2, after: 3 } }
      }
    ];
    const groups = reviewGroups(reviewContext(model, d.labels, diff), diff, []);
    expect(groups.map((g) => [g.order, g.name])).toEqual([["1b", "Weld"]]);
  });

  it("groups changes by operation in the method's order, then the parts of the whole method", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "material",
        lineageId: "m1",
        op: "update",
        fields: { quantity: { before: 4, after: 6 } }
      },
      {
        entity: "operation",
        lineageId: "o20",
        op: "update",
        fields: { description: { before: "Weld", after: "TIG weld" } }
      },
      {
        entity: "step",
        lineageId: "s2",
        op: "update",
        fields: { name: { before: "Inspect", after: "Check" } }
      }
    ];
    setFields(model, "operation:o20", { description: "TIG weld" });
    const groups = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(groups.map((g) => [g.order, g.name])).toEqual([
      ["1", "Cut"],
      ["2", "TIG weld"],
      [null, null]
    ]);
    expect(groups[0]!.rows[0]).toMatchObject({
      entity: "step",
      name: "Inspect",
      step: "2"
    });
  });

  it("labels each field and shows ids by name and numbers with their unit", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "operation",
        lineageId: "o10",
        op: "update",
        fields: {
          workCenterId: { before: "wc-saw", after: "wc-tig" },
          laborTime: { before: 2, after: 1.75 }
        }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    const [work, labor] = group!.rows[0]!.fields;
    expect(work!.label.message).toBe("Work center");
    expect([work!.before, work!.after]).toEqual([
      { type: "text", text: "Saw" },
      { type: "text", text: "TIG" }
    ]);
    expect(labor!.label.message).toBe("Labor time");
    expect(labor!.after).toEqual({
      type: "number",
      value: 1.75,
      unit: "Hours/Piece"
    });
  });

  it("shows a unit once, with its number, and an operation's type as its Type", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "operation",
        lineageId: "o10",
        op: "update",
        fields: {
          operationType: { before: "Process", after: "Inspection" },
          laborTime: { before: 2, after: 30 },
          laborUnit: { before: "Hours/Piece", after: "Minutes/Piece" }
        }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    const fields = group!.rows[0]!.fields;
    expect(fields.map((f) => f.label.message)).toEqual(["Type", "Labor time"]);
    expect(fields[0]!.after).toEqual({ type: "text", text: "Inspection" });
    expect([fields[1]!.before, fields[1]!.after]).toEqual([
      { type: "number", value: 2, unit: "Hours/Piece" },
      { type: "number", value: 30, unit: "Minutes/Piece" }
    ]);
  });

  it("shows a unit on its own when only the unit changed", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "operation",
        lineageId: "o10",
        op: "update",
        fields: {
          laborUnit: { before: "Hours/Piece", after: "Minutes/Piece" }
        }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.rows[0]!.fields.map((f) => f.label.message)).toEqual([
      "Labor time unit"
    ]);
  });

  it("names the editor's operations by the labels it shows, and leaves out a renumbering no label shows", () => {
    const { model, labels } = setup();
    createRow(
      model,
      {
        entity: "operation",
        parent: null,
        after: "operation:o10",
        fields: { description: "Kit", operationOrder: "With Previous" }
      },
      "o15"
    );
    const diff: RevisionChange[] = [
      {
        entity: "operation",
        lineageId: "o15",
        op: "create",
        fields: {
          description: { before: null, after: "Kit" },
          operationOrder: { before: null, after: "With Previous" },
          order: { before: null, after: 2 }
        }
      },
      {
        entity: "operation",
        lineageId: "o20",
        op: "move",
        auto: true,
        fields: { order: { before: 2, after: 3 } }
      }
    ];
    const groups = reviewGroups(
      reviewContext(model, labels, diff, true),
      diff,
      []
    );
    expect(groups.map((g) => g.order)).toEqual(["1b"]);
    expect(
      groups[0]!.rows[0]!.fields.find((f) => f.field === "operationOrder")
        ?.after
    ).toEqual({ type: "sequence", together: true });
  });

  it("shows a new step by its number, without its parent and place as fields", () => {
    const { model, labels } = setup();
    createRow(
      model,
      {
        entity: "step",
        parent: "operation:o10",
        fields: { name: "Wash", type: "Task" }
      },
      "s3"
    );
    const diff: RevisionChange[] = [
      {
        entity: "step",
        lineageId: "s3",
        op: "create",
        fields: {
          name: { before: null, after: "Wash" },
          type: { before: null, after: "Task" },
          operationId: { before: null, after: "op10" },
          sortOrder: { before: null, after: 3 }
        }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    const row = group!.rows[0]!;
    expect(row).toMatchObject({ op: "create", step: "3", name: "Wash" });
    expect(row.fields.map((f) => f.field)).toEqual(["name", "type"]);
    expect(row.fields[0]!.before).toEqual({ type: "empty" });
  });

  it("shows a move between operations by their numbers", () => {
    const { model, labels } = setup();
    moveRows(model, ["step:s1"], { to: "operation:o20" });
    const diff: RevisionChange[] = [
      {
        entity: "step",
        lineageId: "s1",
        op: "move",
        fields: { operationId: { before: "o10", after: "o20" } }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.order).toBe("2");
    expect(group!.rows[0]!.move).toEqual({
      from: { type: "operation", order: "1" },
      to: { type: "operation", order: "2" }
    });
  });

  it("leaves out the deletes the server makes with their parent", () => {
    const { model, labels } = setup();
    deleteRows(model, ["operation:o10"]);
    const diff: RevisionChange[] = [
      { entity: "step", lineageId: "s1", op: "delete", auto: true },
      { entity: "operation", lineageId: "o10", op: "delete" }
    ];
    const groups = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.rows).toEqual([
      expect.objectContaining({ op: "delete", name: "Cut" })
    ]);
  });

  it("puts a refusal on its row, and builds the row of a refused change from the editor's edits", () => {
    const { model, labels } = setup();
    setFields(model, "material:m1", { quantity: -1 });
    const refusal = {
      code: "required_field" as const,
      entity: "material" as const,
      key: "m1",
      message: "quantity must be at least 0"
    };
    const groups = reviewGroups(reviewContext(model, labels), [], [refusal]);
    expect(groups.map((g) => g.operation)).toEqual([null]);
    const row = groups[0]!.rows[0]!;
    expect(row).toMatchObject({ name: "M4X8 · Bolt", refusals: [refusal] });
    expect(row.fields[0]).toMatchObject({
      label: { message: "Quantity per parent" },
      before: { type: "number", value: 4, unit: "EA" },
      after: { type: "number", value: -1, unit: "EA" }
    });
  });

  it("places a tool the server adds for a moved step under the operation its id names", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "tool",
        lineageId: "lin_auto",
        op: "create",
        auto: true,
        fields: {
          operationId: { before: null, after: "op20" },
          toolId: { before: null, after: "tool-probe" }
        }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.order).toBe("2");
    expect(group!.rows[0]).toMatchObject({
      auto: true,
      name: "TL-PROBE · Probe"
    });
  });
});

describe("reviewGroups: what a reader needs to see it at a glance", () => {
  const doc = (text: string) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }]
  });

  it("diffs a step's instructions word by word", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "step",
        lineageId: "s1",
        op: "update",
        fields: {
          description: {
            before: doc("Deburr the edge by hand"),
            after: doc("Deburr the edge with the file")
          }
        }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.rows[0]!.fields[0]!.diff).toEqual([
      { kind: "same", text: "Deburr the edge " },
      { kind: "removed", text: "by hand" },
      { kind: "added", text: "with the file" }
    ]);
  });

  it("shows a short value as before and after, not as a diff", () => {
    const { model, labels } = setup();
    const diff: RevisionChange[] = [
      {
        entity: "step",
        lineageId: "s1",
        op: "update",
        fields: { name: { before: "Deburr", after: "Deburr edges" } }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.rows[0]!.fields[0]!.diff).toBeNull();
  });

  it("says where a reordered step went: its old and new number and the step now after it", () => {
    const { model, labels } = setup();
    moveRows(model, ["step:s2"], { after: null });
    const diff: RevisionChange[] = [
      {
        entity: "step",
        lineageId: "s2",
        op: "move",
        fields: { sortOrder: { before: 2, after: 0 } }
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.rows[0]).toMatchObject({
      reordered: true,
      position: { from: 2, to: 1, above: "Deburr" }
    });
  });

  it("names the moved step that carried a tool, and the step a link is on", () => {
    const { model, labels } = setup();
    moveRows(model, ["step:s1"], { to: "operation:o20" });
    const diff: RevisionChange[] = [
      {
        entity: "step",
        lineageId: "s1",
        op: "move",
        fields: { operationId: { before: "o10", after: "o20" } }
      },
      {
        entity: "tool",
        lineageId: "lin_auto",
        op: "create",
        auto: true,
        fields: {
          operationId: { before: null, after: "op20" },
          toolId: { before: null, after: "tool-probe" }
        }
      },
      {
        entity: "toolStep",
        lineageId: "lin_auto:s1",
        op: "create",
        auto: true
      }
    ];
    const [group] = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(group!.rows.map((r) => [r.key, r.causedBy, r.stepName])).toEqual([
      ["step:s1", null, null],
      ["toolStep:lin_auto:s1", "step:s1", "Deburr"],
      ["tool:lin_auto", "step:s1", null]
    ]);
  });
});

describe("reviewValue", () => {
  it("names the operation a part is issued to, or the whole method", () => {
    const { model, labels } = setup();
    const ctx = reviewContext(model, labels);
    expect(reviewValue(ctx, "material", "methodOperationId", "o20")).toEqual({
      type: "operation",
      order: "2"
    });
    expect(reviewValue(ctx, "material", "methodOperationId", null)).toEqual({
      type: "operation",
      order: null
    });
  });
});

describe("plainText", () => {
  it("reads the text of a rich text document as one cut line", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", content: [{ type: "text", text: "Safety" }] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Wear   gloves." }]
        }
      ]
    };
    expect(plainText(doc)).toBe("Safety Wear gloves.");
    expect(plainText(JSON.stringify(doc), 10)).toBe("Safety We…");
    expect(plainText("<p>Hold <b>firmly</b></p>")).toBe("Hold firmly");
  });
});

describe("placeOfRow", () => {
  it("places a step among its operation's steps, above the next one", () => {
    const { model, labels } = setup();
    expect(placeOfRow(model, labels, "step:s1")).toEqual({
      operation: "1",
      step: null,
      at: 1,
      of: 2,
      above: "Inspect"
    });
  });

  it("places a tool in its operation's list of parts and tools, last", () => {
    const { model, labels } = setup();
    expect(placeOfRow(model, labels, "tool:t1")).toMatchObject({
      operation: "1",
      at: 1,
      of: 1,
      above: null
    });
  });
});

describe("reviewGroups: corrections", () => {
  /** The routing with one correction, mapped from Inspect's "Burr", with its own operation whose lineage is a routing one's. */
  const withCorrection = () => {
    const d: MethodDocument = {
      ...doc(),
      correctionRows: {
        correction: [
          {
            id: "mcor_a",
            name: "Rework",
            description: null,
            returnTo: "Re-inspect",
            targetMethodOperationId: null,
            targetMethodOperationStepId: null,
            maxAttempts: null,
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
    };
    const own: MethodDocument = {
      ...doc(),
      rows: {
        operation: [
          { id: "cop", lineageId: "o10", order: 1, description: "Grind" }
        ],
        step: [],
        slide: [],
        parameter: [],
        tool: [],
        material: []
      }
    };
    const model = buildModel(d, new Map([["mcor_a", own]]));
    return { model, labels: d.labels };
  };

  it("groups a correction's own rows under it, apart from the routing row of the same lineage", () => {
    const { model, labels } = withCorrection();
    const diff: RevisionChange[] = [
      {
        entity: "operation",
        lineageId: "o10",
        op: "update",
        correctionId: "mcor_a",
        fields: { description: { before: "Grind", after: "Grind smooth" } }
      },
      {
        entity: "correction",
        lineageId: "mcor_a",
        op: "update",
        fields: {
          returnTo: { before: "Re-inspect", after: "Earlier Operation" },
          targetOperation: { before: null, after: "o10" }
        }
      }
    ];
    const groups = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(
      groups.map((g) => [g.operation, g.order, g.name, g.correction?.number])
    ).toEqual([
      ["correction:mcor_a", null, "Rework", 1],
      ["operation:mcor_a/o10", "1", "Grind", 1]
    ]);
    expect(groups[0]!.rows[0]).toMatchObject({
      key: "correction:mcor_a",
      name: "Rework"
    });
    expect(groups[0]!.rows[0]!.fields.map((f) => f.after)).toEqual([
      { type: "text", text: "Earlier Operation" },
      { type: "operation", order: "1" }
    ]);
    expect(groups[1]!.rows[0]).toMatchObject({
      key: "operation:mcor_a/o10",
      name: "Grind"
    });
  });

  it("names a trigger by its step, result and correction, and its new correction by name", () => {
    const { model, labels } = withCorrection();
    createRow(
      model,
      {
        entity: "correction",
        parent: null,
        fields: { name: "Scrap", returnTo: "Continue", order: 2 }
      },
      "c2"
    );
    const diff: RevisionChange[] = [
      {
        entity: "correction",
        lineageId: "mcor_new",
        op: "create",
        fields: { name: { before: null, after: "Scrap" } }
      },
      {
        entity: "correctionTrigger",
        lineageId: "mctr_1",
        op: "update",
        fields: { correction: { before: "mcor_a", after: "mcor_new" } }
      }
    ];
    const groups = reviewGroups(reviewContext(model, labels, diff), diff, []);
    expect(groups.map((g) => g.operation)).toEqual(["correction:c2"]);
    expect(groups[0]!.rows.map((r) => [r.entity, r.name])).toEqual([
      ["correction", "Scrap"],
      ["correctionTrigger", "Inspect · Burr → Rework"]
    ]);
    expect(groups[0]!.rows[1]!.fields[0]).toMatchObject({
      before: { type: "text", text: "Rework" },
      after: { type: "text", text: "Scrap" }
    });
  });

  it("says a measurement trigger's limit: the step's in the same change, else as the method holds it", () => {
    const { model, labels } = withCorrection();
    const trigger: RevisionChange = {
      entity: "correctionTrigger",
      lineageId: "mctr_new",
      op: "create",
      fields: {
        step: { before: null, after: "s2" },
        measurementCondition: { before: null, after: "Above Maximum" },
        correction: { before: null, after: "mcor_a" }
      }
    };
    const stepChange: RevisionChange = {
      entity: "step",
      lineageId: "s2",
      op: "update",
      fields: {
        maxValue: { before: null, after: 22.02 },
        unitOfMeasureCode: { before: null, after: "mm" }
      }
    };
    const named = (diff: RevisionChange[]) =>
      reviewGroups(reviewContext(model, labels, diff), diff, [])
        .flatMap((g) => g.rows)
        .find((r) => r.entity === "correctionTrigger")!;

    const atRevision = named([stepChange, trigger]);
    // The dry run's id is not the commit's: the key is the one a tick approves.
    expect(atRevision.key).toBe("correctionTrigger:s2|Above Maximum");
    expect(atRevision.name).toBe("Inspect · Above 22.02 mm → Rework");
    expect(
      atRevision.fields.find((f) => f.field === "measurementCondition")!.after
    ).toEqual({ type: "limit", side: "above", value: 22.02, unit: "mm" });

    setFields(model, "step:s2", { maxValue: 21.5 });
    expect(named([trigger]).name).toBe("Inspect · Above 21.5 → Rework");

    setFields(model, "step:s2", { maxValue: null });
    expect(named([trigger]).name).toBe("Inspect · Above Maximum → Rework");
  });
});
