// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodChange } from "./items.models";
import {
  buildMethodSnapshot,
  type MethodDocument,
  type MethodRecorded,
  mergeMethodUpgrade,
  planMethodChange,
  selectableUnitsOfMeasure
} from "./items.utils";

const units = [
  { value: "EA", label: "Each", active: true },
  { value: "kg", label: "Kilogram", active: true },
  { value: "LB", label: "Pound", active: false },
  { value: "INCH", label: "Inch", active: false }
];

describe("selectableUnitsOfMeasure", () => {
  it("offers the active units", () => {
    expect(selectableUnitsOfMeasure(units).map((u) => u.value)).toEqual([
      "EA",
      "kg"
    ]);
  });

  it("keeps an inactive unit a record already uses", () => {
    expect(selectableUnitsOfMeasure(units, "LB").map((u) => u.value)).toEqual([
      "EA",
      "kg",
      "LB"
    ]);
  });
});

function methodDoc(over: Partial<MethodDocument> = {}): MethodDocument {
  const row = (id: string, values: Record<string, unknown>) => ({
    id,
    lineageId: `L-${id}`,
    ...values
  });
  return {
    root: {
      type: "make",
      id: "mm",
      revisionRootId: "mm",
      revision: 3,
      status: "Draft",
      itemId: "ASSY",
      scope: {}
    },
    rows: {
      operation: [
        row("op10", { order: 1, description: "Cut", makeMethodId: "mm" }),
        row("op20", { order: 2, description: "Join", makeMethodId: "mm" })
      ],
      step: [
        row("s1", { operationId: "op10", sortOrder: 1, name: "Saw" }),
        row("s2", { operationId: "op10", sortOrder: 2, name: "Deburr" }),
        row("s3", { operationId: "op20", sortOrder: 1, name: "Weld" })
      ],
      slide: [],
      parameter: [],
      tool: [row("t1", { operationId: "op10", toolId: "SAW", quantity: 1 })],
      material: [
        row("p1", {
          makeMethodId: "mm",
          methodOperationId: "op10",
          itemId: "BOLT",
          quantity: 4,
          order: 1
        })
      ]
    },
    toolSteps: [{ toolId: "t1", stepId: "s1" }],
    materialSteps: [{ materialId: "p1", stepId: "s1", quantity: 4 }],
    materialUses: [],
    kitContents: new Map(),
    ...over
  };
}

function plan(changes: MethodChange[], doc = methodDoc()) {
  let n = 0;
  return planMethodChange(doc, changes, {
    newId: (prefix) => `${prefix}_${++n}`
  });
}

describe("planMethodChange", () => {
  // A row without them fails its insert: the planner refuses it with a reason instead.
  it("refuses a created row without a required field, and an update that empties one", () => {
    const result = plan([
      {
        op: "create",
        entity: "step",
        ref: "a",
        parent: { lineageId: "L-op10" },
        fields: { name: "Grind" }
      },
      {
        op: "update",
        entity: "material",
        lineageId: "L-p1",
        fields: { itemId: "" }
      }
    ]);
    expect(result.refusals.map((r) => [r.code, r.key, r.message])).toEqual([
      ["required_field", "a", "type is required"],
      ["required_field", "L-p1", "itemId is required"]
    ]);
  });

  // An upgrade creates a released row under its own lineage; a second row of it would split one step in two.
  it("refuses a created row whose lineage the method already has", () => {
    const result = plan([
      {
        op: "create",
        entity: "step",
        ref: "s-new",
        lineageId: "L-s1",
        parent: { lineageId: "L-op10" },
        fields: { name: "Saw again", type: "Task" }
      }
    ]);
    expect(result.refusals.map((r) => r.code)).toEqual(["duplicate_ref"]);
  });

  it("records only the fields an update changes", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-s1",
        fields: { name: "Cut to length", required: undefined }
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "step",
        lineageId: "L-s1",
        op: "update",
        fields: { name: { before: "Saw", after: "Cut to length" } }
      }
    ]);
    expect(result.rows.step.updates).toEqual([
      { id: "s1", data: { name: "Cut to length" } }
    ]);
  });

  it("records a reorder as one move of one row", () => {
    const result = plan([
      {
        op: "move",
        entity: "step",
        lineageId: "L-s2",
        to: {},
        position: { after: null }
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "step",
        lineageId: "L-s2",
        op: "move",
        fields: { sortOrder: { before: 2, after: 0 } }
      }
    ]);
    expect(result.rows.step.updates).toEqual([
      { id: "s2", data: { sortOrder: 0 } }
    ]);
  });

  // API callers send the order they want; a reorder still reads as one move.
  it("records an explicit new order on an update as a move", () => {
    const result = plan([
      {
        op: "update",
        entity: "step",
        lineageId: "L-s2",
        fields: { sortOrder: 0, name: "Deburr edges" }
      }
    ]);
    expect(result.changes).toEqual([
      {
        entity: "step",
        lineageId: "L-s2",
        op: "move",
        fields: { sortOrder: { before: 2, after: 0 } }
      },
      {
        entity: "step",
        lineageId: "L-s2",
        op: "update",
        fields: { name: { before: "Deburr", after: "Deburr edges" } }
      }
    ]);
  });

  it("creates a row at the explicit order it is sent", () => {
    const result = plan([
      {
        op: "create",
        entity: "step",
        ref: "new-step",
        parent: { lineageId: "L-op10" },
        fields: { name: "Mark", type: "Task", sortOrder: 1.5 }
      }
    ]);
    expect(result.rows.step.inserts).toEqual([
      expect.objectContaining({ name: "Mark", sortOrder: 1.5 })
    ]);
  });

  it("adds a step to an operation created earlier in the same changeset", () => {
    const result = plan([
      {
        op: "create",
        entity: "operation",
        ref: "new-op",
        fields: { description: "Paint", processId: "PAINT" }
      },
      {
        op: "create",
        entity: "step",
        ref: "new-step",
        parent: { ref: "new-op" },
        fields: { name: "Mask", type: "Task" }
      }
    ]);
    expect(result.refusals).toEqual([]);
    expect(result.rows.operation.inserts).toEqual([
      {
        id: "mop_1",
        lineageId: "lin_2",
        description: "Paint",
        processId: "PAINT",
        makeMethodId: "mm",
        order: 3
      }
    ]);
    expect(result.rows.step.inserts).toEqual([
      {
        id: "mos_3",
        lineageId: "lin_4",
        name: "Mask",
        type: "Task",
        operationId: "mop_1",
        sortOrder: 1
      }
    ]);
  });

  it("deletes an operation's steps with it and unassigns its parts on an item method", () => {
    const result = plan([
      { op: "delete", entity: "operation", lineageId: "L-op10" }
    ]);
    expect(result.rows.operation.deletes).toEqual(["op10"]);
    expect(result.rows.step.deletes).toEqual(["s1", "s2"]);
    expect(result.rows.tool.deletes).toEqual(["t1"]);
    expect(result.rows.material.updates).toEqual([
      { id: "p1", data: { methodOperationId: null } }
    ]);
    expect(result.materialSteps.deletes).toEqual([
      { materialId: "p1", stepId: "s1", quantity: 4 }
    ]);
  });

  it("refuses a field the engine owns", () => {
    expect(
      plan([
        {
          op: "update",
          entity: "material",
          lineageId: "L-p1",
          fields: { quantityIssued: 3 }
        }
      ]).refusals
    ).toEqual([
      {
        code: "unknown_field",
        entity: "material",
        key: "L-p1",
        message: "quantityIssued is not a field a change can write"
      }
    ]);
  });

  it("links a moved step to the target operation's tool of the same item", () => {
    const doc = methodDoc();
    doc.rows.tool.push({
      id: "t2",
      lineageId: "L-t2",
      operationId: "op20",
      toolId: "SAW",
      quantity: 1
    });
    const result = plan(
      [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s2",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      { ...doc, toolSteps: [{ toolId: "t1", stepId: "s2" }], materialSteps: [] }
    );
    expect(result.toolSteps).toEqual({
      inserts: [{ toolId: "t2", stepId: "s2" }],
      deletes: [{ toolId: "t1", stepId: "s2" }]
    });
    // t1 lost its only link, so it leaves the source operation.
    expect(result.rows.tool.deletes).toEqual(["t1"]);
    expect(result.rows.tool.inserts).toEqual([]);
  });

  it("adds the tool to the target operation when it has none, and moves the part whose every step moved", () => {
    const result = plan([
      {
        op: "move",
        entity: "step",
        lineageId: "L-s1",
        to: { operation: { lineageId: "L-op20" } }
      }
    ]);
    expect(result.refusals).toEqual([]);
    expect(result.rows.tool.inserts).toEqual([
      {
        id: "mot_1",
        lineageId: "lin_2",
        operationId: "op20",
        toolId: "SAW",
        quantity: 1
      }
    ]);
    expect(result.rows.tool.deletes).toEqual(["t1"]);
    expect(result.rows.material.updates).toEqual([
      { id: "p1", data: { methodOperationId: "op20" } }
    ]);
    expect(result.changes.filter((c) => !c.auto).map((c) => c.op)).toEqual([
      "move"
    ]);
  });

  it("refuses to move a step whose part also feeds a step that stays", () => {
    const result = plan(
      [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s1",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      methodDoc({
        materialSteps: [
          { materialId: "p1", stepId: "s1", quantity: 2 },
          { materialId: "p1", stepId: "s2", quantity: 2 }
        ]
      })
    );
    expect(result.refusals.map((r) => [r.code, r.key])).toEqual([
      ["shared_part_split", "L-p1"]
    ]);
  });

  it("moves a part when every step it feeds moves together", () => {
    const result = plan(
      [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s1",
          to: { operation: { lineageId: "L-op20" } }
        },
        {
          op: "move",
          entity: "step",
          lineageId: "L-s2",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      methodDoc({
        materialSteps: [
          { materialId: "p1", stepId: "s1", quantity: 2 },
          { materialId: "p1", stepId: "s2", quantity: 2 }
        ]
      })
    );
    expect(result.refusals).toEqual([]);
    expect(result.rows.material.updates).toEqual([
      { id: "p1", data: { methodOperationId: "op20" } }
    ]);
  });

  it("refuses a part linked to a step on another operation", () => {
    const result = plan([
      {
        op: "create",
        entity: "materialStep",
        ref: "x",
        parent: { lineageId: "L-s3" },
        fields: { material: { lineageId: "L-p1" } }
      }
    ]);
    expect(result.refusals.map((r) => [r.code, r.key])).toEqual([
      ["part_off_operation", "L-p1"]
    ]);
  });

  describe("on a job", () => {
    const jobDoc = (recorded: Partial<MethodRecorded>) => {
      const doc = methodDoc();
      return methodDoc({
        rows: {
          ...doc.rows,
          material: doc.rows.material.map(({ methodOperationId, ...m }) => ({
            ...m,
            jobOperationId: methodOperationId
          }))
        },
        root: {
          type: "job",
          id: "jmm",
          revisionRootId: "jmm",
          revision: 0,
          status: "In Progress",
          itemId: "ASSY",
          scope: { jobId: "J1" }
        },
        recorded: {
          operationIdsWithEvents: new Set(),
          stepIdsWithRecords: new Set(),
          materialIssued: new Map(),
          ...recorded
        }
      });
    };

    it.each([
      [
        "operation_has_production",
        { operationIdsWithEvents: new Set(["op20"]) },
        { op: "delete", entity: "operation", lineageId: "L-op20" }
      ],
      [
        "step_has_records",
        { stepIdsWithRecords: new Set(["s3"]) },
        { op: "delete", entity: "step", lineageId: "L-s3" }
      ],
      [
        "material_issued",
        { materialIssued: new Map([["p1", 1]]) },
        { op: "delete", entity: "material", lineageId: "L-p1" }
      ],
      [
        "material_issued",
        { materialIssued: new Map([["p1", 3]]) },
        {
          op: "update",
          entity: "material",
          lineageId: "L-p1",
          fields: { estimatedQuantity: 2 }
        }
      ],
      [
        "recorded_step_moved",
        { stepIdsWithRecords: new Set(["s3"]) },
        {
          op: "move",
          entity: "step",
          lineageId: "L-s3",
          to: { operation: { lineageId: "L-op10" } }
        }
      ]
    ] as const)("refuses %s", (code, recorded, change) => {
      expect(
        plan([change as MethodChange], jobDoc(recorded)).refusals.map(
          (r) => r.code
        )
      ).toContain(code);
    });

    it("keeps a recorded step's text editable", () => {
      const result = plan(
        [
          {
            op: "update",
            entity: "step",
            lineageId: "L-s3",
            fields: { description: "Weld both sides" }
          }
        ],
        jobDoc({ stepIdsWithRecords: new Set(["s3"]) })
      );
      expect(result.refusals).toEqual([]);
    });
  });

  describe("points of use of a kit part", () => {
    // Kit line p1 on op 10 holds 3 SCREW per kit.
    const kitDoc = () =>
      methodDoc({ kitContents: new Map([["p1", new Map([["SCREW", 3]])]]) });
    const use = (
      step: string,
      quantity: number,
      itemId = "SCREW"
    ): MethodChange => ({
      op: "create",
      entity: "materialUse",
      ref: `${step}-${itemId}`,
      parent: { lineageId: `L-${step}` },
      fields: { kitMaterial: { lineageId: "L-p1" }, itemId, quantity }
    });

    it("accepts uses downstream of the kit that add up to the quantity per kit", () => {
      const result = plan([use("s2", 1), use("s3", 2)], kitDoc());
      expect(result.refusals).toEqual([]);
      expect(result.materialUses.inserts).toHaveLength(2);
    });

    it.each([
      ["use_over_quantity", [use("s2", 2), use("s3", 2)]],
      ["use_not_in_kit", [use("s3", 1, "NUT")]]
    ] as const)("refuses %s", (code, changes) => {
      expect(plan([...changes], kitDoc()).refusals.map((r) => r.code)).toEqual([
        code
      ]);
    });

    it("refuses a use upstream of the operation that supplies the kit", () => {
      const doc = kitDoc();
      doc.rows.material[0]!.methodOperationId = "op20";
      doc.materialSteps = [];
      expect(plan([use("s1", 1)], doc).refusals.map((r) => r.code)).toEqual([
        "use_upstream"
      ]);
    });
  });
});

describe("buildMethodSnapshot", () => {
  const hashOf = buildMethodSnapshot;

  it("builds the same snapshot from the same rows read in another order", () => {
    const doc = methodDoc();
    const reversed = methodDoc({
      rows: Object.fromEntries(
        Object.entries(doc.rows).map(([entity, rows]) => [
          entity,
          rows
            .toReversed()
            .map((row) => Object.fromEntries(Object.entries(row).toReversed()))
        ])
      ) as MethodDocument["rows"],
      toolSteps: doc.toolSteps.toReversed(),
      materialSteps: doc.materialSteps.toReversed()
    });
    expect(hashOf(reversed)).toEqual(hashOf(doc));
  });

  it("builds another snapshot for a renamed step", () => {
    const doc = methodDoc();
    const renamed = methodDoc({
      rows: {
        ...doc.rows,
        step: doc.rows.step.map((row) =>
          row.id === "s2" ? { ...row, name: "Grind" } : row
        )
      }
    });
    expect(hashOf(renamed)).not.toEqual(hashOf(doc));
  });

  it("gives a copy with new row ids and the same lineage the same snapshot", () => {
    const doc = methodDoc();
    const copyId = (id: unknown) =>
      typeof id === "string" ? `copy-${id}` : id;
    const copy = methodDoc({
      root: { ...doc.root, id: "mm2", revisionRootId: "mm2" },
      rows: Object.fromEntries(
        Object.entries(doc.rows).map(([entity, rows]) => [
          entity,
          rows.map((row) => ({
            ...row,
            id: copyId(row.id) as string,
            ...("operationId" in row
              ? { operationId: copyId(row.operationId) }
              : {}),
            ...("methodOperationId" in row
              ? { methodOperationId: copyId(row.methodOperationId) }
              : {}),
            ...("makeMethodId" in row ? { makeMethodId: "mm2" } : {})
          }))
        ])
      ) as MethodDocument["rows"],
      toolSteps: [{ toolId: "copy-t1", stepId: "copy-s1" }],
      materialSteps: [{ materialId: "copy-p1", stepId: "copy-s1", quantity: 4 }]
    });
    expect(buildMethodSnapshot(copy)).toEqual(buildMethodSnapshot(doc));
    expect(buildMethodSnapshot(doc).rows.step).toEqual([
      { lineage: "L-s1", operation: "L-op10", sortOrder: 1, name: "Saw" },
      { lineage: "L-s2", operation: "L-op10", sortOrder: 2, name: "Deburr" },
      { lineage: "L-s3", operation: "L-op20", sortOrder: 1, name: "Weld" }
    ]);
  });
});

describe("mergeMethodUpgrade", () => {
  type Rows = MethodDocument["rows"];
  // A method with one entity's rows changed.
  const withRows = (
    entity: keyof Rows,
    change: (rows: Rows[keyof Rows]) => Rows[keyof Rows],
    over: Partial<MethodDocument> = {}
  ) => {
    const doc = methodDoc(over);
    return {
      ...doc,
      rows: { ...doc.rows, [entity]: change(doc.rows[entity]) }
    };
  };
  const rename = (id: string, name: string) => (rows: Rows["step"]) =>
    rows.map((row) => (row.id === id ? { ...row, name } : row));
  const base = buildMethodSnapshot(methodDoc());
  const merge = (theirs: MethodDocument, ours: MethodDocument = methodDoc()) =>
    mergeMethodUpgrade(base, buildMethodSnapshot(theirs), ours);

  it("takes a field the release changed and the method did not", () => {
    expect(merge(withRows("step", rename("s2", "Grind")))).toEqual({
      changes: [
        {
          op: "update",
          entity: "step",
          lineageId: "L-s2",
          fields: { name: "Grind" }
        }
      ],
      conflicts: []
    });
  });

  it("keeps a field both changed differently, as a conflict", () => {
    expect(
      merge(
        withRows("step", rename("s2", "Grind")),
        withRows("step", rename("s2", "Polish"))
      )
    ).toEqual({
      changes: [],
      conflicts: [
        {
          entity: "step",
          lineageId: "L-s2",
          field: "name",
          reason: "both_changed",
          base: "Deburr",
          theirs: "Grind",
          ours: "Polish",
          message: "Both the release and this method changed name"
        }
      ]
    });
  });

  it("adds a row the release added, keeping its lineage", () => {
    const theirs = withRows("step", (rows) => [
      ...rows,
      {
        id: "s4",
        lineageId: "L-s4",
        operationId: "op20",
        sortOrder: 2,
        name: "Grind",
        type: "Task"
      }
    ]);
    expect(merge(theirs)).toEqual({
      changes: [
        {
          op: "create",
          entity: "step",
          ref: "step:L-s4",
          lineageId: "L-s4",
          parent: { lineageId: "L-op20" },
          fields: { sortOrder: 2, name: "Grind", type: "Task" }
        }
      ],
      conflicts: []
    });
  });

  it("deletes a row the release removed and the method kept as it was", () => {
    const theirs = withRows("step", (rows) =>
      rows.filter((row) => row.id !== "s3")
    );
    expect(merge(theirs)).toEqual({
      changes: [{ op: "delete", entity: "step", lineageId: "L-s3" }],
      conflicts: []
    });
  });

  it("refuses to delete a step the floor recorded results on", () => {
    // A job with no parts: its rows otherwise match the item's.
    const strip = (doc: MethodDocument): MethodDocument => ({
      ...doc,
      materialSteps: [],
      rows: { ...doc.rows, material: [] }
    });
    const job = strip(
      methodDoc({
        root: { ...methodDoc().root, type: "job" },
        recorded: {
          operationIdsWithEvents: new Set(),
          stepIdsWithRecords: new Set(["s3"]),
          materialIssued: new Map()
        }
      })
    );
    const result = mergeMethodUpgrade(
      buildMethodSnapshot(strip(methodDoc())),
      buildMethodSnapshot(
        strip(withRows("step", (rows) => rows.filter((row) => row.id !== "s3")))
      ),
      job
    );
    expect(result.changes).toEqual([]);
    expect(result.conflicts.map((c) => [c.lineageId, c.reason])).toEqual([
      ["L-s3", "step_has_records"]
    ]);
  });

  it("moves a step the release moved to another operation", () => {
    const theirs = withRows("step", (rows) =>
      rows.map((row) =>
        row.id === "s2" ? { ...row, operationId: "op20" } : row
      )
    );
    expect(merge(theirs)).toEqual({
      changes: [
        {
          op: "move",
          entity: "step",
          lineageId: "L-s2",
          to: { operation: { lineageId: "L-op20" } }
        }
      ],
      conflicts: []
    });
  });
});
