// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodChange } from "./items.models";
import {
  buildMethodSnapshot,
  canWriteField,
  conflictField,
  diffMethod,
  isKitByItem,
  type MethodDocument,
  type MethodRecorded,
  mergeMethodUpgrade,
  methodConflictValues,
  partFieldsOf,
  planMethodChange,
  materialItemIds,
  requestConflicts,
  resolveRequestConflicts,
  resolveCreatedRefs,
  selectRequestRows,
  withItemDefaults,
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
      readableId: "ASSY",
      itemName: null,
      version: 1,
      itemType: "Part",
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
      tool: [
        row("t1", { operationId: "op10", toolId: "SAW", quantity: 1, order: 2 })
      ],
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
    ...over
  };
}

function plan(changes: MethodChange[], doc = methodDoc()) {
  let n = 0;
  return planMethodChange(doc, changes, {
    newId: (prefix) => `${prefix}_${++n}`
  });
}

describe("partFieldsOf", () => {
  const item = {
    id: "item_1",
    name: "Hex bolt M6",
    type: "Part",
    unitOfMeasureCode: "EA"
  };

  // Job and quote lines require a description; a part's own method has none.
  it.each(["job", "quote"] as const)(
    "a %s line takes the item's name as its description",
    (rootType) => {
      expect(partFieldsOf(item, rootType)).toEqual({
        itemId: "item_1",
        itemType: "Part",
        unitOfMeasureCode: "EA",
        description: "Hex bolt M6"
      });
    }
  );

  it("an item's method line takes no description, and keeps its unit when the item has none", () => {
    expect(partFieldsOf({ ...item, unitOfMeasureCode: null }, "make")).toEqual({
      itemId: "item_1",
      itemType: "Part"
    });
  });
});

describe("withItemDefaults", () => {
  const create = (ref: string, fields: Record<string, unknown>) =>
    ({ op: "create", entity: "material", ref, fields }) as MethodChange;
  const update = (lineageId: string, fields: Record<string, unknown>) =>
    ({ op: "update", entity: "material", lineageId, fields }) as MethodChange;
  const defaults = new Map([
    [
      "item_lot",
      {
        itemTrackingType: "Batch",
        defaultMethodType: "Make to Order",
        unitCost: 2.5,
        storageUnitId: "su_default",
        makeMethodId: "make_lot"
      }
    ],
    [
      "item_plain",
      {
        itemTrackingType: "Inventory",
        defaultMethodType: null,
        unitCost: null,
        storageUnitId: null,
        makeMethodId: null
      }
    ]
  ]);

  // Issuing and returning a lot read the job line's tracking, not the item's.
  it("gives a new job line its item's tracking, method type, cost and storage unit", () => {
    expect(
      withItemDefaults("job", [create("m1", { itemId: "item_lot" })], defaults)
    ).toEqual([
      create("m1", {
        itemId: "item_lot",
        methodType: "Make to Order",
        unitCost: 2.5,
        storageUnitId: "su_default",
        requiresBatchTracking: true,
        requiresSerialTracking: false
      })
    ]);
  });

  it("keeps the values a new line already names, but never its own tracking", () => {
    const chosen = {
      itemId: "item_lot",
      methodType: "Pull from Inventory",
      unitCost: 9,
      storageUnitId: "su_chosen",
      requiresBatchTracking: false
    };
    expect(withItemDefaults("job", [create("m1", chosen)], defaults)).toEqual([
      create("m1", {
        ...chosen,
        requiresBatchTracking: true,
        requiresSerialTracking: false
      })
    ]);
  });

  it("re-reads tracking when a job line changes item, and nothing else", () => {
    expect(
      withItemDefaults(
        "job",
        [update("lin_1", { itemId: "item_plain" })],
        defaults
      )
    ).toEqual([
      update("lin_1", {
        itemId: "item_plain",
        requiresBatchTracking: false,
        requiresSerialTracking: false
      })
    ]);
  });

  // An item method's line has no tracking, unit cost or single storage unit column.
  it("gives an item method's line its item's method type, and a made line its item's method", () => {
    expect(
      withItemDefaults("make", [create("m1", { itemId: "item_lot" })], defaults)
    ).toEqual([
      create("m1", {
        itemId: "item_lot",
        methodType: "Make to Order",
        materialMakeMethodId: "make_lot"
      })
    ]);
  });

  // Without the link the line shows no method, and a kit line no parts to place.
  it("links an item method's line to its item's method when its Source turns to Make to Order", () => {
    expect(
      withItemDefaults(
        "make",
        [update("lin_1", { methodType: "Make to Order" })],
        defaults,
        (lineageId) => (lineageId === "lin_1" ? "item_lot" : undefined)
      )
    ).toEqual([
      update("lin_1", {
        methodType: "Make to Order",
        materialMakeMethodId: "make_lot"
      })
    ]);
  });

  it("unlinks an item method's line that stops being made, and keeps a version the change names", () => {
    const itemIdOf = () => "item_lot";
    expect(
      withItemDefaults(
        "make",
        [
          update("lin_1", { methodType: "Pull from Inventory" }),
          update("lin_2", {
            methodType: "Make to Order",
            materialMakeMethodId: "make_chosen"
          })
        ],
        defaults,
        itemIdOf
      )
    ).toEqual([
      update("lin_1", {
        methodType: "Pull from Inventory",
        materialMakeMethodId: null
      }),
      update("lin_2", {
        methodType: "Make to Order",
        materialMakeMethodId: "make_chosen"
      })
    ]);
  });

  it("reads the items of new lines and of item changes once each", () => {
    expect(
      materialItemIds([
        create("m1", { itemId: "item_lot" }),
        update("lin_1", { itemId: "item_lot" }),
        update("lin_2", { quantity: 2 }),
        create("m2", { itemId: "item_plain" })
      ])
    ).toEqual(["item_lot", "item_plain"]);
  });

  it("reads the item of a line whose Source alone changes", () => {
    expect(
      materialItemIds(
        [
          update("lin_1", { methodType: "Make to Order" }),
          update("lin_2", { quantity: 2 })
        ],
        () => "item_plain"
      )
    ).toEqual(["item_plain"]);
  });
});

describe("canWriteField", () => {
  // A field a table lacks must be refused, not fail the insert with a 500.
  it.each([
    ["operation", "laborRate", { make: false, quote: true, job: true }],
    ["material", "unitCost", { make: false, quote: true, job: true }],
    ["material", "storageUnitId", { make: false, quote: true, job: true }],
    ["material", "storageUnitIds", { make: true, quote: false, job: false }],
    [
      "material",
      "materialMakeMethodId",
      { make: true, quote: false, job: false }
    ],
    ["material", "sourcingType", { make: true, quote: false, job: false }],
    ["material", "estimatedQuantity", { make: false, quote: false, job: true }],
    ["material", "tags", { make: true, quote: true, job: false }],
    ["material", "quantity", { make: true, quote: true, job: true }]
  ] as const)(
    "%s %s is writable only where its table has the column",
    (entity, field, where) => {
      expect({
        make: canWriteField("make", entity, field),
        quote: canWriteField("quote", entity, field),
        job: canWriteField("job", entity, field)
      }).toEqual(where);
    }
  );
});

describe("planMethodChange", () => {
  // Only quote and job part lines keep a description: an item method's has no such column.
  it("refuses a part line description on an item method, and requires one on a job", () => {
    const newPart = (ref: string): MethodChange => ({
      op: "create",
      entity: "material",
      ref,
      fields: {
        itemId: "NUT",
        quantity: 1,
        unitOfMeasureCode: "EA",
        ...(ref === "make" && { description: "Nut" })
      }
    });
    const doc = methodDoc();
    const job = methodDoc({
      root: { ...doc.root, type: "job" },
      rows: { ...doc.rows, material: [] },
      materialSteps: []
    });
    expect(
      [plan([newPart("make")]), plan([newPart("job")], job)].map((r) =>
        r.refusals.map((x) => [x.code, x.key, x.message])
      )
    ).toEqual([
      [
        [
          "unknown_field",
          "make",
          "description is not a field a change can write"
        ]
      ],
      [["required_field", "job", "description is required"]]
    ]);
  });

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

  describe("operation numbers", () => {
    // Operations are numbered 1, 2, 3… by their place: a reorder, an
    // insert or a delete renumbers the ones after it, never Op 0 or Op 1.5.
    const threeOperations = () => {
      const doc = methodDoc();
      doc.rows.operation.push({
        id: "op30",
        lineageId: "L-op30",
        order: 3,
        description: "Pack",
        makeMethodId: "mm"
      });
      return doc;
    };
    const moveOperation = (
      lineageId: string,
      position: Extract<MethodChange, { op: "move" }>["position"]
    ): MethodChange => ({
      op: "move",
      entity: "operation",
      lineageId,
      to: {},
      position
    });
    const numbers = (result: ReturnType<typeof plan>) =>
      Object.fromEntries(
        result.rows.operation.updates.map((u) => [u.id, u.data.order])
      );

    it("two operations swap their numbers", () => {
      const result = plan([moveOperation("L-op20", { after: null })]);
      expect(result.refusals).toEqual([]);
      expect(numbers(result)).toEqual({ op10: 2, op20: 1 });
      expect(result.changes).toEqual([
        {
          entity: "operation",
          lineageId: "L-op20",
          op: "move",
          fields: { order: { before: 2, after: 1 } }
        },
        {
          entity: "operation",
          lineageId: "L-op10",
          op: "move",
          auto: true,
          fields: { order: { before: 1, after: 2 } }
        }
      ]);
    });

    it("an operation moved to the top takes the first number and the ones it passed shift down one", () => {
      const result = plan(
        [moveOperation("L-op30", { after: null })],
        threeOperations()
      );
      expect(numbers(result)).toEqual({ op30: 1, op10: 2, op20: 3 });
    });

    it("an operation moved down one place swaps with the one below it", () => {
      const result = plan(
        [moveOperation("L-op10", { after: { lineageId: "L-op20" } })],
        threeOperations()
      );
      expect(numbers(result)).toEqual({ op10: 2, op20: 1 });
    });

    it("an operation added beside a moved one takes the next number and the ones after it shift up one", () => {
      const result = plan([
        moveOperation("L-op20", { after: null }),
        {
          op: "create",
          entity: "operation",
          ref: "paint",
          position: { after: { lineageId: "L-op20" } },
          fields: { description: "Paint", processId: "PAINT" }
        }
      ]);
      expect(numbers(result)).toEqual({ op10: 3, op20: 1 });
      expect(result.rows.operation.inserts.map((r) => r.order)).toEqual([2]);
      expect(
        result.changes.find((c) => c.op === "create")?.fields?.order
      ).toEqual({ before: null, after: 2 });
    });

    it("a deleted operation's place is closed: the ones after it shift down one", () => {
      const result = plan(
        [{ op: "delete", entity: "operation", lineageId: "L-op10" }],
        threeOperations()
      );
      expect(result.refusals).toEqual([]);
      expect(numbers(result)).toEqual({ op20: 1, op30: 2 });
    });

    it("a method saved with a gap in its numbers is numbered from 1 at its next save", () => {
      const doc = methodDoc();
      doc.rows.operation.forEach((row) => {
        row.order = Number(row.order) + 1;
      });
      const result = plan(
        [
          {
            op: "update",
            entity: "operation",
            lineageId: "L-op20",
            fields: { description: "Weld" }
          } as MethodChange
        ],
        doc
      );
      expect(result.refusals).toEqual([]);
      expect(numbers(result)).toEqual({ op10: 1, op20: 2 });
    });

    it("an operation moved away and back records no move", () => {
      const result = plan([
        moveOperation("L-op20", { after: null }),
        moveOperation("L-op20", { after: { lineageId: "L-op10" } })
      ]);
      expect(result.rows.operation.updates).toEqual([]);
      expect(result.changes).toEqual([]);
    });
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

  // An operation's parts and tools share one line of numbers.
  describe("parts and tools on one operation", () => {
    const withParts = () => {
      const doc = methodDoc();
      doc.rows.material.push(
        {
          id: "p2",
          lineageId: "L-p2",
          makeMethodId: "mm",
          methodOperationId: "op10",
          itemId: "NUT",
          quantity: 4,
          order: 3
        },
        {
          id: "p3",
          lineageId: "L-p3",
          makeMethodId: "mm",
          methodOperationId: "op20",
          itemId: "WASHER",
          quantity: 4,
          order: 10
        }
      );
      return doc;
    };

    it("records a new order on a tool as one move", () => {
      const result = plan([
        {
          op: "update",
          entity: "tool",
          lineageId: "L-t1",
          fields: { order: 0.5 }
        }
      ]);
      expect(result.refusals).toEqual([]);
      expect(result.changes).toEqual([
        {
          entity: "tool",
          lineageId: "L-t1",
          op: "move",
          fields: { order: { before: 2, after: 0.5 } }
        }
      ]);
      expect(result.rows.tool.updates).toEqual([
        { id: "t1", data: { order: 0.5 } }
      ]);
    });

    it("adds a tool sent with no order or place after its operation's parts and tools", () => {
      const result = plan(
        [
          {
            op: "create",
            entity: "tool",
            ref: "new-tool",
            parent: { lineageId: "L-op10" },
            fields: { toolId: "DRILL", quantity: 1 }
          }
        ],
        withParts()
      );
      expect(result.refusals).toEqual([]);
      // After p2 (3) on its operation; p3 (10) is on another one.
      expect(result.rows.tool.inserts).toEqual([
        expect.objectContaining({
          operationId: "op10",
          toolId: "DRILL",
          order: 4
        })
      ]);
    });

    it("places a part between a tool and a part by its order", () => {
      const result = plan(
        [
          {
            op: "update",
            entity: "material",
            lineageId: "L-p2",
            fields: { order: 1.5 }
          }
        ],
        withParts()
      );
      expect(result.refusals).toEqual([]);
      expect(result.changes).toEqual([
        {
          entity: "material",
          lineageId: "L-p2",
          op: "move",
          fields: { order: { before: 3, after: 1.5 } }
        }
      ]);
      expect(result.rows.material.updates).toEqual([
        { id: "p2", data: { order: 1.5 } }
      ]);
    });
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
        quantity: 1,
        order: 1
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

  it("unlinks a tool moved alone from the steps of the operation it left", () => {
    const result = plan([
      {
        op: "move",
        entity: "tool",
        lineageId: "L-t1",
        to: { operation: { lineageId: "L-op20" } }
      }
    ]);
    expect(result.refusals).toEqual([]);
    expect(result.toolSteps).toEqual({
      inserts: [],
      deletes: [{ toolId: "t1", stepId: "s1" }]
    });
    expect(result.rows.tool.updates).toEqual([
      { id: "t1", data: { operationId: "op20", order: 1 } }
    ]);
  });

  // The editor moves a step and the tools it uses as one change: the tool is
  // the same row, so it keeps its history instead of becoming a copy.
  const stepWithItsTool: MethodChange[] = [
    {
      op: "move",
      entity: "step",
      lineageId: "L-s1",
      to: { operation: { lineageId: "L-op20" } }
    },
    {
      op: "move",
      entity: "tool",
      lineageId: "L-t1",
      to: { operation: { lineageId: "L-op20" } }
    }
  ];
  it.each([
    ["the step's move first", stepWithItsTool],
    ["the tool's move first", stepWithItsTool.toReversed()]
  ])(
    "a tool moved with its step keeps the step's link, with %s",
    (_, changes) => {
      const result = plan(changes);
      expect(result.refusals).toEqual([]);
      expect(result.toolSteps).toEqual({ inserts: [], deletes: [] });
      expect(result.rows.tool).toEqual({
        inserts: [],
        updates: [{ id: "t1", data: { operationId: "op20", order: 1 } }],
        deletes: []
      });
    }
  );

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
          readableId: "ASSY",
          itemName: null,
          version: 1,
          itemType: "Part",
          scope: { jobId: "J1" }
        },
        recorded: {
          operationIdsWithEvents: new Set(),
          stepIdsWithRecords: new Set(),
          materialIssued: new Map(),
          trackedIssued: new Map(),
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

    describe("on a kit line the same save creates", () => {
      const kitLine: MethodChange = {
        op: "create",
        entity: "material",
        ref: "kit",
        parent: { lineageId: "L-op10" },
        fields: {
          itemId: "TOTE",
          quantity: 1,
          unitOfMeasureCode: "EA",
          kit: true
        }
      };
      const newUse = (itemId: string, quantity: number): MethodChange => ({
        op: "create",
        entity: "materialUse",
        ref: `s3-${itemId}`,
        parent: { lineageId: "L-s3" },
        fields: { kitMaterial: { ref: "kit" }, itemId, quantity }
      });
      const planWith = (changes: MethodChange[]) => {
        let n = 0;
        return planMethodChange(methodDoc(), changes, {
          newId: (prefix) => `${prefix}_${++n}`,
          newKitContents: new Map([["kit", new Map([["SCREW", 3]])]])
        });
      };

      it("judges its uses by the parts the engine read for the new line", () => {
        const result = planWith([kitLine, newUse("SCREW", 2)]);
        expect(result.refusals).toEqual([]);
        expect(result.materialUses.inserts).toHaveLength(1);
      });

      it.each([
        ["use_not_in_kit", newUse("NUT", 1)],
        ["use_over_quantity", newUse("SCREW", 4)]
      ] as const)("refuses %s", (code, change) => {
        expect(planWith([kitLine, change]).refusals.map((r) => r.code)).toEqual(
          [code]
        );
      });
    });
  });

  describe("a step's key, photos and inspection spec", () => {
    const photos = {
      items: [{ id: "front", label: "Front", required: true }],
      keepFullResolution: false
    };
    const spec = {
      source: "device",
      metrics: [{ key: "bore", label: "Bore", min: 1, max: 2 }]
    };
    const inspectionDoc = () => {
      const doc = methodDoc();
      doc.rows.step[2] = {
        ...doc.rows.step[2]!,
        type: "Inspection",
        photoCaptures: {
          items: [
            {
              id: "front",
              label: "Front",
              required: true,
              referenceImagePath: null
            }
          ],
          keepFullResolution: false
        },
        inspectionSpec: {
          source: "operator",
          metrics: [],
          files: [
            {
              id: "f",
              label: "F",
              accept: "any",
              required: false,
              display: false
            }
          ],
          positions: []
        }
      };
      return doc;
    };
    const createStep = (fields: Record<string, unknown>): MethodChange => ({
      op: "create",
      entity: "step",
      ref: "new",
      parent: { lineageId: "L-op10" },
      fields: { name: "Check", ...fields }
    });

    it("stores a trimmed key, and an empty key as none", () => {
      const result = plan([
        createStep({ type: "Task", key: "  bore-1 " }),
        {
          op: "update",
          entity: "step",
          lineageId: "L-s1",
          fields: { key: " " }
        }
      ]);
      expect(result.refusals).toEqual([]);
      expect(result.rows.step.inserts[0]).toMatchObject({ key: "bore-1" });
      expect(
        result.changes.find((c) => c.lineageId === "L-s1")
      ).toBeUndefined();
    });

    it("refuses a key with a space", () => {
      expect(
        plan([createStep({ type: "Task", key: "bore 1" })]).refusals
      ).toEqual([
        expect.objectContaining({
          code: "invalid_value",
          key: "new",
          message: expect.stringContaining("Key:")
        })
      ]);
    });

    it("stores an Inspection step's photos and spec with their defaults filled", () => {
      const result = plan([
        createStep({
          type: "Inspection",
          photoCaptures: photos,
          inspectionSpec: spec
        })
      ]);
      expect(result.refusals).toEqual([]);
      expect(result.rows.step.inserts[0]).toMatchObject({
        photoCaptures: { items: [{ id: "front", referenceImagePath: null }] },
        inspectionSpec: {
          source: "device",
          files: [],
          positions: [],
          metrics: [{ key: "bore", unit: null, display: true }]
        }
      });
    });

    it("stores an empty photo list and an empty operator spec as none", () => {
      const result = plan([
        createStep({
          type: "Inspection",
          photoCaptures: { items: [], keepFullResolution: false },
          inspectionSpec: {
            source: "operator",
            metrics: [],
            files: [],
            positions: []
          }
        })
      ]);
      expect(result.rows.step.inserts[0]).toMatchObject({
        photoCaptures: null,
        inspectionSpec: null
      });
    });

    it.each([
      [
        "two photos with one label",
        {
          photoCaptures: {
            items: [
              { id: "a", label: "Top", required: false },
              { id: "b", label: "top", required: false }
            ]
          }
        },
        "Photos: Each photo needs a different label"
      ],
      [
        "a metric whose min is above its max",
        {
          inspectionSpec: {
            metrics: [{ key: "m", label: "M", min: 3, max: 1 }]
          }
        },
        "Inspection spec: Min must not be above max"
      ],
      [
        "two metrics with one key",
        {
          inspectionSpec: {
            metrics: [
              { key: "m", label: "M" },
              { key: "M", label: "N" }
            ]
          }
        },
        "Inspection spec: Each metric needs a different key"
      ]
    ])("refuses %s", (_, fields, message) => {
      expect(
        plan(
          [{ op: "update", entity: "step", lineageId: "L-s3", fields }],
          inspectionDoc()
        ).refusals
      ).toEqual([
        expect.objectContaining({ code: "invalid_value", key: "L-s3", message })
      ]);
    });

    it("keeps photos and a spec only on an Inspection step", () => {
      const result = plan([
        createStep({
          type: "Task",
          photoCaptures: photos,
          inspectionSpec: spec
        })
      ]);
      expect(result.rows.step.inserts[0]).toMatchObject({
        photoCaptures: null,
        inspectionSpec: null
      });
    });

    it("clears a step's photos and spec in the same commit when it stops being an Inspection", () => {
      const result = plan(
        [
          {
            op: "update",
            entity: "step",
            lineageId: "L-s3",
            fields: { type: "Checkbox" }
          }
        ],
        inspectionDoc()
      );
      expect(result.refusals).toEqual([]);
      expect(result.rows.step.updates).toEqual([
        {
          id: "s3",
          data: { type: "Checkbox", photoCaptures: null, inspectionSpec: null }
        }
      ]);
      expect(result.changes).toContainEqual(
        expect.objectContaining({
          lineageId: "L-s3",
          op: "update",
          auto: true,
          fields: {
            photoCaptures: { before: expect.anything(), after: null },
            inspectionSpec: { before: expect.anything(), after: null }
          }
        })
      );
    });
  });

  describe("an operation's work center and process", () => {
    // WC-SAW runs only Cut; WC-WELD runs only Weld. op10 is a Cut at WC-SAW.
    const workCenterProcesses = new Map([
      ["WC-SAW", new Set(["CUT"])],
      ["WC-WELD", new Set(["WELD"])]
    ]);
    const doc = () => {
      const d = methodDoc();
      d.rows.operation[0] = {
        ...d.rows.operation[0]!,
        processId: "CUT",
        workCenterId: "WC-SAW"
      };
      d.labels.workCenters["WC-WELD"] = "Weld cell";
      return d;
    };
    const planOp = (fields: Record<string, unknown>) => {
      let n = 0;
      return planMethodChange(
        doc(),
        [{ op: "update", entity: "operation", lineageId: "L-op10", fields }],
        { newId: (prefix) => `${prefix}_${++n}`, workCenterProcesses }
      );
    };

    it("clears the work center in the same commit when the process changes to one it does not run", () => {
      const result = planOp({ processId: "WELD" });
      expect(result.refusals).toEqual([]);
      expect(result.rows.operation.updates).toEqual([
        { id: "op10", data: { processId: "WELD", workCenterId: null } }
      ]);
      expect(result.changes).toContainEqual({
        entity: "operation",
        lineageId: "L-op10",
        op: "update",
        auto: true,
        fields: { workCenterId: { before: "WC-SAW", after: null } }
      });
    });

    it("keeps the work center a change names with the new process when it runs it", () => {
      const result = planOp({ processId: "WELD", workCenterId: "WC-WELD" });
      expect(result.refusals).toEqual([]);
      expect(result.rows.operation.updates[0]!.data).toEqual({
        processId: "WELD",
        workCenterId: "WC-WELD"
      });
    });

    it("refuses a work center that does not run the operation's process", () => {
      expect(planOp({ workCenterId: "WC-WELD" }).refusals).toEqual([
        expect.objectContaining({
          code: "work_center_process",
          key: "L-op10",
          message: "Work center Weld cell does not run this operation's process"
        })
      ]);
    });

    it("leaves the rule unchecked when the engine read no work centers", () => {
      expect(
        plan(
          [
            {
              op: "update",
              entity: "operation",
              lineageId: "L-op10",
              fields: { workCenterId: "WC-WELD" }
            }
          ],
          doc()
        ).refusals
      ).toEqual([]);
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

describe("buildMethodSnapshot, a correction's own rows", () => {
  const correction = {
    id: "mcor_1",
    name: "Regrind",
    description: null,
    returnTo: "Re-inspect" as const,
    targetMethodOperationId: null,
    targetMethodOperationStepId: null,
    maxAttempts: null,
    order: 1
  };
  const withCorrection = methodDoc({
    correctionRows: { correction: [correction], correctionTrigger: [] }
  });
  const own = methodDoc({
    rows: {
      operation: [
        { id: "cop", lineageId: "L-cop", order: 1, description: "Regrind" }
      ],
      step: [],
      slide: [],
      parameter: [],
      tool: [],
      material: []
    },
    toolSteps: [],
    materialSteps: []
  });

  it("keeps the snapshot of a method whose corrections have no rows of their own", () => {
    const empty = methodDoc({
      rows: {
        operation: [],
        step: [],
        slide: [],
        parameter: [],
        tool: [],
        material: []
      },
      toolSteps: [],
      materialSteps: []
    });
    expect(
      buildMethodSnapshot(withCorrection, new Map([["mcor_1", empty]]))
    ).toEqual(buildMethodSnapshot(withCorrection));
    expect(buildMethodSnapshot(methodDoc(), new Map())).toEqual(
      buildMethodSnapshot(methodDoc())
    );
  });

  it("holds each correction's own rows under its name, apart from the routing's", () => {
    const snapshot = buildMethodSnapshot(
      withCorrection,
      new Map([["mcor_1", own]])
    );
    expect(snapshot.correctionRows?.Regrind?.rows.operation).toEqual([
      { lineage: "L-cop", order: 1, description: "Regrind" }
    ]);
    expect(snapshot.rows).toEqual(buildMethodSnapshot(withCorrection).rows);
  });

  it("leaves out the rows of a correction the method does not hold", () => {
    expect(
      buildMethodSnapshot(methodDoc(), new Map([["mcor_1", own]]))
    ).toEqual(buildMethodSnapshot(methodDoc()));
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

  it("keeps this method's tool order when the base snapshot predates tool order", () => {
    const setOrder = (order: number) => (rows: Rows["tool"]) =>
      rows.map((row) => ({ ...row, order }));
    const oldBase = buildMethodSnapshot(
      withRows("tool", (rows) =>
        rows.map(({ order: _order, ...row }) => row as Rows["tool"][number])
      )
    );
    expect(
      mergeMethodUpgrade(
        oldBase,
        buildMethodSnapshot(withRows("tool", setOrder(5))),
        withRows("tool", setOrder(7))
      )
    ).toEqual({ changes: [], conflicts: [] });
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
          materialIssued: new Map(),
          trackedIssued: new Map()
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

describe("mergeMethodUpgrade with rows turned off", () => {
  type Rows = MethodDocument["rows"];
  const turnOff =
    (entity: "operation" | "step", id: string) => (doc: MethodDocument) => ({
      ...doc,
      rows: {
        ...doc.rows,
        [entity]: (doc.rows[entity] as Rows["step"]).map((row) =>
          row.id === id ? { ...row, active: false } : row
        )
      }
    });
  const merge = (
    base: MethodDocument,
    theirs: MethodDocument,
    ours: MethodDocument = methodDoc()
  ) =>
    mergeMethodUpgrade(
      buildMethodSnapshot(base),
      buildMethodSnapshot(theirs),
      ours
    );

  it("removes an operation the release turned off, with what is under it", () => {
    const { changes, conflicts } = merge(
      methodDoc(),
      turnOff("operation", "op20")(methodDoc())
    );
    expect(conflicts).toEqual([]);
    expect(changes).toEqual([
      { op: "delete", entity: "operation", lineageId: "L-op20" }
    ]);
  });

  it("removes a step the release turned off, and the parts and tools linked only to it", () => {
    const { changes, conflicts } = merge(
      methodDoc(),
      turnOff("step", "s1")(methodDoc())
    );
    expect(conflicts).toEqual([]);
    expect(changes).toEqual(
      expect.arrayContaining([
        { op: "delete", entity: "step", lineageId: "L-s1" },
        { op: "delete", entity: "material", lineageId: "L-p1" },
        { op: "delete", entity: "tool", lineageId: "L-t1" }
      ])
    );
    expect(changes).toHaveLength(3);
  });

  it("keeps a part linked to a step that is still on", () => {
    const linkedTwice = methodDoc({
      materialSteps: [
        { materialId: "p1", stepId: "s1", quantity: 2 },
        { materialId: "p1", stepId: "s2", quantity: 2 }
      ]
    });
    const { changes } = merge(
      linkedTwice,
      turnOff("step", "s1")(linkedTwice),
      linkedTwice
    );
    // The step's links go with the step.
    expect(changes.map((c) => `${c.op}:${c.entity}`)).toEqual([
      "delete:step",
      "delete:tool"
    ]);
    expect(changes).not.toContainEqual(
      expect.objectContaining({ entity: "material" })
    );
  });

  it("adds an operation the release turned back on, with its steps", () => {
    const complete = (doc: MethodDocument): MethodDocument => ({
      ...doc,
      rows: {
        ...doc.rows,
        operation: doc.rows.operation.map((row) => ({
          ...row,
          processId: "PRC"
        })),
        step: doc.rows.step.map((row) => ({ ...row, type: "Task" }))
      }
    });
    const off = complete(turnOff("operation", "op20")(methodDoc()));
    const job = complete(methodDoc());
    const withoutOp20 = {
      ...job,
      rows: {
        ...job.rows,
        operation: job.rows.operation.filter((row) => row.id !== "op20"),
        step: job.rows.step.filter((row) => row.id !== "s3")
      }
    };
    const { changes, conflicts } = merge(
      off,
      complete(methodDoc()),
      withoutOp20
    );
    expect(conflicts).toEqual([]);
    expect(changes).toEqual([
      expect.objectContaining({
        op: "create",
        entity: "operation",
        lineageId: "L-op20"
      }),
      expect.objectContaining({
        op: "create",
        entity: "step",
        lineageId: "L-s3",
        parent: { ref: "operation:L-op20" }
      })
    ]);
  });

  it("changes nothing for a row that stays off", () => {
    const off = turnOff("operation", "op20")(methodDoc());
    const renamed = {
      ...off,
      rows: {
        ...off.rows,
        step: off.rows.step.map((row) =>
          row.id === "s3" ? { ...row, name: "Braze" } : row
        )
      }
    };
    const job = methodDoc();
    const withoutOp20 = {
      ...job,
      rows: {
        ...job.rows,
        operation: job.rows.operation.filter((row) => row.id !== "op20"),
        step: job.rows.step.filter((row) => row.id !== "s3")
      }
    };
    expect(merge(off, renamed, withoutOp20)).toEqual({
      changes: [],
      conflicts: []
    });
  });
});

// A minimal live methodMaterial row (only the fields diffMethod compares + id).
function baseMaterial(over: Record<string, unknown> = {}) {
  return {
    id: "mm_1",
    itemId: "P1",
    quantity: 2,
    order: 1,
    unitOfMeasureCode: "EA",
    methodType: "Buy",
    sourcingType: "Specified",
    ...over
  };
}

// A staged material pointing back at a live material via sourceMaterialId.
function stagedMaterial(over: Record<string, unknown> = {}) {
  return {
    id: "cosm_1",
    sourceMaterialId: "mm_1",
    itemId: "P1",
    quantity: 2,
    order: 1,
    unitOfMeasureCode: "EA",
    methodType: "Buy",
    sourcingType: "Specified",
    ...over
  };
}

function baseOperation(over: Record<string, unknown> = {}) {
  return {
    id: "mo_1",
    order: 1,
    operationOrder: "After Previous",
    description: "Cut",
    setupTime: 5,
    laborTime: 10,
    machineTime: 0,
    ...over
  };
}

function stagedOperation(over: Record<string, unknown> = {}) {
  return {
    id: "coso_1",
    sourceOperationId: "mo_1",
    order: 1,
    operationOrder: "After Previous",
    description: "Cut",
    setupTime: 5,
    laborTime: 10,
    machineTime: 0,
    ...over
  };
}

const EMPTY = {
  baseMaterials: [],
  targetMaterials: [],
  baseOperations: [],
  targetOperations: []
};

describe("methodConflictValues", () => {
  const commit = (revision: number, after: string, before: string) => ({
    revision,
    createdBy: "u2",
    createdAt: `2026-12-0${revision}T10:00:00Z`,
    message: `Commit ${revision}`,
    source: "Editor" as const,
    changes: [
      {
        entity: "operation" as const,
        lineageId: "lin-op",
        op: "update" as const,
        fields: { description: { before, after } }
      }
    ]
  });

  // Base, theirs and yours are what a reviewer picks between.
  it("gives a field the value at the base, after the last later commit, and in the changeset", () => {
    const later = [commit(4, "Weld", "Cut"), commit(5, "Weld twice", "Weld")];
    const changes: MethodChange[] = [
      {
        op: "update",
        entity: "workInstruction",
        lineageId: "lin-op",
        fields: { description: "Grind" }
      }
    ];

    expect(
      methodConflictValues(changes, later, [
        {
          entity: "operation",
          lineageId: "lin-op",
          field: "description",
          revision: 5
        }
      ])
    ).toEqual([
      {
        entity: "operation",
        lineageId: "lin-op",
        field: "description",
        revision: 5,
        commit: {
          revision: 5,
          createdBy: "u2",
          createdAt: "2026-12-05T10:00:00Z",
          message: "Commit 5",
          source: "Editor"
        },
        base: "Cut",
        theirs: "Weld twice",
        yours: "Grind"
      }
    ]);
  });

  it("gives a conflict with no field only the later commit", () => {
    expect(
      methodConflictValues(
        [],
        [commit(4, "Weld", "Cut")],
        [{ entity: "operation", lineageId: "lin-op", revision: 4 }]
      )
    ).toEqual([
      {
        entity: "operation",
        lineageId: "lin-op",
        revision: 4,
        commit: {
          revision: 4,
          createdBy: "u2",
          createdAt: "2026-12-04T10:00:00Z",
          message: "Commit 4",
          source: "Editor"
        }
      }
    ]);
  });
});

describe("requestConflicts", () => {
  // An approver merges a request into a version other people also edit.
  it("a field changed by someone else since the request is a conflict", () => {
    const changes: MethodChange[] = [
      {
        op: "update",
        entity: "operation",
        lineageId: "L-op10",
        fields: { description: "Grind" }
      },
      {
        op: "update",
        entity: "step",
        lineageId: "L-s1",
        fields: { name: "Band saw" }
      }
    ];

    expect(
      requestConflicts(methodDoc(), changes, {
        "operation:L-op10:description": "Saw cut",
        "step:L-s1:name": "Saw"
      })
    ).toEqual([
      {
        entity: "operation",
        lineageId: "L-op10",
        field: "description",
        base: "Saw cut",
        theirs: "Cut",
        yours: "Grind"
      }
    ]);
  });

  it("a field changed to the request's own value is not a conflict", () => {
    const changes: MethodChange[] = [
      {
        op: "update",
        entity: "operation",
        lineageId: "L-op10",
        fields: { description: "Cut" }
      },
      {
        op: "update",
        entity: "material",
        lineageId: "L-p1",
        fields: { quantity: "4" }
      }
    ];

    expect(
      requestConflicts(methodDoc(), changes, {
        "operation:L-op10:description": "Saw cut",
        "material:L-p1:quantity": 2
      })
    ).toEqual([]);
  });

  it("a row deleted from the target is a conflict with no field, once per row", () => {
    const doc = methodDoc();
    doc.rows.operation = doc.rows.operation.filter((r) => r.id !== "op20");
    doc.rows.step = doc.rows.step.filter((r) => r.id !== "s3");
    const changes: MethodChange[] = [
      {
        op: "update",
        entity: "operation",
        lineageId: "L-op20",
        fields: { description: "Braze" }
      },
      { op: "delete", entity: "step", lineageId: "L-s3" },
      {
        op: "move",
        entity: "step",
        lineageId: "L-s3",
        to: { operation: { lineageId: "L-op10" } }
      }
    ];

    expect(
      requestConflicts(doc, changes, {
        "operation:L-op20:description": "Join"
      })
    ).toEqual([
      { entity: "operation", lineageId: "L-op20" },
      { entity: "step", lineageId: "L-s3" }
    ]);
  });

  it("a new row under a deleted operation is a conflict", () => {
    const doc = methodDoc();
    doc.rows.operation = doc.rows.operation.filter((r) => r.id !== "op20");
    const changes: MethodChange[] = [
      {
        op: "create",
        entity: "step",
        ref: "s-polish",
        parent: { lineageId: "L-op20" },
        fields: { name: "Polish" }
      },
      {
        op: "create",
        entity: "operation",
        ref: "op-paint",
        fields: { description: "Paint" }
      },
      {
        op: "create",
        entity: "step",
        ref: "s-mask",
        parent: { ref: "op-paint" },
        fields: { name: "Mask" }
      }
    ];

    expect(requestConflicts(doc, changes, {})).toEqual([
      { entity: "operation", lineageId: "L-op20" }
    ]);
  });

  const moveStep: MethodChange = {
    op: "move",
    entity: "step",
    lineageId: "L-s1",
    to: { operation: { lineageId: "L-op20" } }
  };

  it("a row moved by someone else since the request's move is a position conflict", () => {
    const doc = methodDoc();
    doc.rows.step = doc.rows.step.map((r) =>
      r.id === "s1" ? { ...r, sortOrder: 3 } : r
    );

    expect(
      requestConflicts(doc, [moveStep], {
        "step:L-s1:position": { operation: "L-op10", order: 1 }
      })
    ).toEqual([
      {
        entity: "step",
        lineageId: "L-s1",
        field: "position",
        base: { operation: "L-op10", order: 1 },
        theirs: { operation: "L-op10", order: 3 }
      }
    ]);
  });

  it("a row still where the request's move found it is not a conflict", () => {
    expect(
      requestConflicts(methodDoc(), [moveStep], {
        "step:L-s1:position": { operation: "L-op10", order: 1 }
      })
    ).toEqual([]);
  });

  it("a move with no base place is not a conflict", () => {
    const doc = methodDoc();
    doc.rows.step = doc.rows.step.map((r) =>
      r.id === "s1" ? { ...r, operationId: "op20" } : r
    );

    expect(requestConflicts(doc, [moveStep], {})).toEqual([]);
  });

  it("a reorder sent as an update meets a newer reorder as a position conflict", () => {
    const doc = methodDoc();
    doc.rows.tool = doc.rows.tool.map((r) =>
      r.id === "t1" ? { ...r, order: 5 } : r
    );
    const changes: MethodChange[] = [
      { op: "update", entity: "tool", lineageId: "L-t1", fields: { order: 1 } }
    ];

    expect(requestConflicts(doc, changes, { "tool:L-t1:order": 2 })).toEqual([
      {
        entity: "tool",
        lineageId: "L-t1",
        field: "position",
        base: { operation: "L-op10", order: 2 },
        theirs: { operation: "L-op10", order: 5 },
        yours: { operation: "L-op10", order: 1 }
      }
    ]);
  });
});

describe("resolveRequestConflicts", () => {
  const doc = () => {
    const d = methodDoc();
    d.rows.operation = d.rows.operation
      .filter((r) => r.id !== "op20")
      .map((r) => (r.id === "op10" ? { ...r, description: "Cut" } : r));
    d.rows.step = d.rows.step.map((r) =>
      r.id === "s1" ? { ...r, sortOrder: 3 } : r
    );
    return d;
  };
  const changes: MethodChange[] = [
    {
      op: "update",
      entity: "operation",
      lineageId: "L-op10",
      fields: { description: "Grind", setupTime: 2 }
    },
    {
      op: "move",
      entity: "step",
      lineageId: "L-s1",
      to: { operation: { lineageId: "L-op10" } }
    },
    {
      op: "create",
      entity: "step",
      ref: "s-polish",
      parent: { lineageId: "L-op20" },
      fields: { name: "Polish" }
    },
    {
      op: "create",
      entity: "slide",
      ref: "sl-1",
      parent: { ref: "s-polish" },
      fields: {}
    }
  ];
  const baseValues = {
    "operation:L-op10:description": "Saw cut",
    "operation:L-op10:setupTime": null,
    "step:L-s1:position": { operation: "L-op10", order: 1 }
  };

  it("keeping the current value drops that field, the move, and every new row under a gone row", () => {
    expect(
      resolveRequestConflicts(doc(), changes, baseValues, {
        "operation:L-op10:description": "current",
        "step:L-s1:position": "current",
        "operation:L-op20:": "current"
      })
    ).toEqual({
      changes: [
        {
          op: "update",
          entity: "operation",
          lineageId: "L-op10",
          fields: { setupTime: 2 }
        }
      ]
    });
  });

  it("taking the request's value keeps the change", () => {
    expect(
      resolveRequestConflicts(doc(), changes.slice(0, 2), baseValues, {
        "operation:L-op10:description": "request",
        "step:L-s1:position": "request"
      })
    ).toEqual({ changes: changes.slice(0, 2) });
  });

  it("a conflict without a pick is refused", () => {
    expect(
      resolveRequestConflicts(doc(), changes, baseValues, {
        "operation:L-op10:description": "current"
      })
    ).toEqual({ error: "Choose a value for each conflict" });
  });

  it("the request's value for a row the method no longer has is refused", () => {
    expect(
      resolveRequestConflicts(doc(), changes, baseValues, {
        "operation:L-op10:description": "current",
        "step:L-s1:position": "current",
        "operation:L-op20:": "request"
      })
    ).toHaveProperty("error");
  });
});

describe("selectRequestRows", () => {
  const update = (
    entity: "operation" | "step",
    lineageId: string
  ): MethodChange => ({
    op: "update",
    entity,
    lineageId,
    fields: { description: "Changed" }
  });

  // A ticked row must still commit on its own: what it names comes with it.
  it("a ticked step brings the new operation it belongs to", () => {
    const changes: MethodChange[] = [
      {
        op: "create",
        entity: "operation",
        ref: "op-paint",
        fields: { description: "Paint" }
      },
      update("operation", "L-op10"),
      {
        op: "create",
        entity: "step",
        ref: "s-mask",
        parent: { ref: "op-paint" },
        fields: { name: "Mask" }
      }
    ];

    expect(
      selectRequestRows(methodDoc(), changes, new Set(["step:s-mask"]))
    ).toEqual({
      approved: [
        {
          op: "create",
          entity: "operation",
          ref: "op-paint",
          fields: { description: "Paint" }
        },
        {
          op: "create",
          entity: "step",
          ref: "s-mask",
          parent: { ref: "op-paint" },
          fields: { name: "Mask" }
        }
      ],
      remaining: [update("operation", "L-op10")]
    });
  });

  it("a ticked row brings the new row it is placed after", () => {
    const changes: MethodChange[] = [
      {
        op: "create",
        entity: "operation",
        ref: "op-paint",
        position: { after: { lineageId: "L-op20" } },
        fields: { description: "Paint" }
      },
      {
        op: "create",
        entity: "operation",
        ref: "op-pack",
        position: { after: { ref: "op-paint" } },
        fields: { description: "Pack" }
      },
      {
        op: "move",
        entity: "operation",
        lineageId: "L-op10",
        to: {},
        position: { after: { ref: "op-pack" } }
      }
    ];

    expect(
      selectRequestRows(methodDoc(), changes, new Set(["operation:L-op10"]))
    ).toEqual({ approved: changes, remaining: [] });
  });

  it("a ticked operation delete brings the deletes of its steps", () => {
    const changes: MethodChange[] = [
      { op: "delete", entity: "step", lineageId: "L-s1" },
      { op: "delete", entity: "step", lineageId: "L-s3" },
      { op: "delete", entity: "toolStep", lineageId: "L-t1:L-s1" },
      { op: "delete", entity: "operation", lineageId: "L-op10" }
    ];

    expect(
      selectRequestRows(methodDoc(), changes, new Set(["operation:L-op10"]))
    ).toEqual({
      approved: [
        { op: "delete", entity: "step", lineageId: "L-s1" },
        { op: "delete", entity: "toolStep", lineageId: "L-t1:L-s1" },
        { op: "delete", entity: "operation", lineageId: "L-op10" }
      ],
      remaining: [{ op: "delete", entity: "step", lineageId: "L-s3" }]
    });
  });

  it("rows not ticked stay on the request, in order", () => {
    const changes: MethodChange[] = [
      update("operation", "L-op10"),
      update("step", "L-s1"),
      update("step", "L-s3"),
      { op: "delete", entity: "material", lineageId: "L-p1" }
    ];

    expect(
      selectRequestRows(methodDoc(), changes, new Set(["step:L-s1"]))
    ).toEqual({
      approved: [update("step", "L-s1")],
      remaining: [
        update("operation", "L-op10"),
        update("step", "L-s3"),
        { op: "delete", entity: "material", lineageId: "L-p1" }
      ]
    });
  });
});

describe("diffMethod — materials", () => {
  it("classifies a staged line with no source pointer as added", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      targetMaterials: [stagedMaterial({ sourceMaterialId: null })]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("added");
    expect(materials[0].before).toBeNull();
    expect(materials[0].after).toEqual(
      stagedMaterial({ sourceMaterialId: null })
    );
  });

  it("classifies a base line nothing points at as removed", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial()]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("removed");
    expect(materials[0].before).toEqual(baseMaterial());
    expect(materials[0].after).toBeNull();
  });

  it("classifies a matched pair with a changed field as modified", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial()],
      targetMaterials: [stagedMaterial({ quantity: 5 })]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("modified");
    expect(materials[0].changedFields).toEqual({
      quantity: { before: 2, after: 5 }
    });
  });

  it("classifies an identical matched pair as unchanged", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial()],
      targetMaterials: [stagedMaterial()]
    });
    expect(materials).toHaveLength(1);
    expect(materials[0].status).toBe("unchanged");
    expect(materials[0].changedFields).toBeUndefined();
  });

  it("treats numeric-string vs number quantities as unchanged", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [baseMaterial({ quantity: "2" })],
      targetMaterials: [stagedMaterial({ quantity: 2 })]
    });
    expect(materials[0].status).toBe("unchanged");
  });

  // N→1 consolidation: an assembly's draft BOM drops 3 components and adds one
  // new part. The diff must read as 3 removed + 1 added (no supersession) — the
  // shape the consolidation feature surfaces on the assembly's Changes card.
  it("consolidation: 3 base materials removed, 1 new part added", () => {
    const { materials } = diffMethod({
      ...EMPTY,
      baseMaterials: [
        baseMaterial({ id: "mm_1", itemId: "P1", order: 1 }),
        baseMaterial({ id: "mm_2", itemId: "P2", order: 2 }),
        baseMaterial({ id: "mm_3", itemId: "P3", order: 3 })
      ],
      targetMaterials: [
        stagedMaterial({
          id: "cosm_new",
          sourceMaterialId: null,
          itemId: "P_NEW",
          order: 1
        })
      ]
    });
    expect(materials.filter((m) => m.status === "removed")).toHaveLength(3);
    expect(materials.filter((m) => m.status === "added")).toHaveLength(1);
    expect(materials.filter((m) => m.status === "modified")).toHaveLength(0);
    expect(materials.find((m) => m.status === "added")?.after?.itemId).toBe(
      "P_NEW"
    );
  });
});

describe("diffMethod — operations", () => {
  it("classifies an added operation (null source)", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      targetOperations: [stagedOperation({ sourceOperationId: null })]
    });
    expect(operations[0].status).toBe("added");
  });

  it("classifies a removed operation", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()]
    });
    expect(operations[0].status).toBe("removed");
  });

  it("classifies a modified operation and records the changed field", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation({ setupTime: 20 })]
    });
    expect(operations[0].status).toBe("modified");
    expect(operations[0].changedFields).toEqual({
      setupTime: { before: 5, after: 20 }
    });
  });

  it("classifies an unchanged operation", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation()]
    });
    expect(operations[0].status).toBe("unchanged");
  });

  it("records process type, assembly instruction, and inspection plan changes", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [
        baseOperation({
          operationType: "Process",
          assemblyInstructionId: "ai_1",
          inspectionDocumentId: "doc_1"
        })
      ],
      targetOperations: [
        stagedOperation({
          operationType: "Assembly",
          assemblyInstructionId: "ai_2",
          inspectionDocumentId: "doc_2"
        })
      ]
    });
    expect(operations[0].status).toBe("modified");
    expect(operations[0].changedFields).toEqual({
      operationType: { before: "Process", after: "Assembly" },
      assemblyInstructionId: { before: "ai_1", after: "ai_2" },
      inspectionDocumentId: { before: "doc_1", after: "doc_2" }
    });
  });
});

describe("diffMethod — operation children", () => {
  it("carries no children when child maps are omitted (backward compatible)", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation()]
    });
    expect(operations[0].children).toBeUndefined();
  });

  it("diffs steps/parameters/tools by sourceId per matched operation", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      baseOperations: [baseOperation()],
      targetOperations: [stagedOperation()],
      baseOperationChildren: {
        // keyed by the LIVE operation id (mo_1)
        mo_1: {
          steps: [{ id: "mos_1", name: "Inspect", sortOrder: 1 }],
          parameters: [{ id: "mop_1", key: "speed", value: "100" }],
          tools: [{ id: "mot_1", toolId: "T1", quantity: 1 }]
        }
      },
      targetOperationChildren: {
        // keyed by the STAGED operation id (coso_1)
        coso_1: {
          steps: [
            // modified: sortOrder changed
            { id: "coss_1", sourceId: "mos_1", name: "Inspect", sortOrder: 2 }
          ],
          parameters: [
            // added: no sourceId
            { id: "cosp_1", sourceId: null, key: "feed", value: "5" }
          ],
          // tools: mot_1 nothing points at ⇒ removed
          tools: []
        }
      }
    });

    const children = operations[0].children!;
    expect(children.steps).toHaveLength(1);
    expect(children.steps[0].status).toBe("modified");
    expect(children.steps[0].changedFields).toEqual({
      sortOrder: { before: 1, after: 2 }
    });

    // base mop_1 dropped (removed) + staged cosp_1 with no sourceId (added)
    expect(children.parameters).toHaveLength(2);
    expect(children.parameters.map((e) => e.status).sort()).toEqual([
      "added",
      "removed"
    ]);

    expect(children.tools).toHaveLength(1);
    expect(children.tools[0].status).toBe("removed");
  });
});

describe("diffMethod — paired by lineage", () => {
  it("pairs a renamed step as modified, not as removed and added", () => {
    const { operations } = diffMethod({
      ...EMPTY,
      pairBy: "lineageId",
      baseOperations: [{ id: "op_a", lineageId: "L-op", order: 1 }],
      targetOperations: [{ id: "op_b", lineageId: "L-op", order: 1 }],
      baseOperationChildren: {
        op_a: {
          steps: [{ id: "s_a", lineageId: "L-s", name: "Inspect" }],
          parameters: [],
          tools: []
        }
      },
      targetOperationChildren: {
        op_b: {
          steps: [
            { id: "s_b", lineageId: "L-s", name: "Inspect the bore" },
            { id: "s_new", lineageId: "L-new", name: "Deburr" }
          ],
          parameters: [],
          tools: []
        }
      }
    });

    expect(operations.map((entry) => entry.status)).toEqual(["unchanged"]);
    expect(
      operations[0].children!.steps.map((entry) => ({
        status: entry.status,
        changedFields: entry.changedFields
      }))
    ).toEqual([
      {
        status: "modified",
        changedFields: {
          name: { before: "Inspect", after: "Inspect the bore" }
        }
      },
      { status: "added", changedFields: undefined }
    ]);
  });
});

// A supplierPart row as the diff reads it (every column, as `select("*")`).
function supplierPart(over: Record<string, unknown> = {}) {
  return {
    id: "sp-1",
    itemId: "item-a",
    supplierId: "sup-1",
    supplierPartId: "ACME-100",
    supplierUnitOfMeasureCode: "BOX",
    minimumOrderQuantity: 10,
    orderMultiple: 5,
    conversionFactor: 12,
    currencyCode: "USD",
    supplierUnitPrice: 4.5,
    active: true,
    customFields: null,
    tags: null,
    companyId: "c1",
    createdBy: "u1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedBy: null,
    updatedAt: null,
    ...over
  };
}

describe("diffMethod — supplier parts", () => {
  it("reads a revision's copied supplier parts as unchanged", () => {
    const { supplierParts } = diffMethod({
      ...EMPTY,
      baseSupplierParts: [
        supplierPart(),
        supplierPart({ id: "sp-2", supplierId: "sup-2" })
      ],
      // The copy is a different row on a different item, created later.
      targetSupplierParts: [
        supplierPart({
          id: "sp-9",
          itemId: "item-b",
          createdBy: "u2",
          createdAt: "2026-02-01T00:00:00Z"
        }),
        supplierPart({ id: "sp-10", itemId: "item-b", supplierId: "sup-2" })
      ]
    });
    expect(supplierParts.map((e) => e.status)).toEqual([
      "unchanged",
      "unchanged"
    ]);
  });

  it("reports an edited, a dropped and a new supplier on the draft", () => {
    const { supplierParts } = diffMethod({
      ...EMPTY,
      baseSupplierParts: [
        supplierPart(),
        supplierPart({ id: "sp-2", supplierId: "sup-2" })
      ],
      targetSupplierParts: [
        supplierPart({ id: "sp-9", itemId: "item-b", supplierUnitPrice: 5 }),
        supplierPart({ id: "sp-11", itemId: "item-b", supplierId: "sup-3" })
      ]
    });
    expect(
      supplierParts.map((e) => [e.status, (e.after ?? e.before)?.supplierId])
    ).toEqual([
      ["modified", "sup-1"],
      ["added", "sup-3"],
      ["removed", "sup-2"]
    ]);
    expect(supplierParts[0].changedFields).toEqual({
      supplierUnitPrice: { before: 4.5, after: 5 }
    });
  });

  it("reads every supplier part as added when the draft has no source", () => {
    const { supplierParts } = diffMethod({
      ...EMPTY,
      targetSupplierParts: [supplierPart({ id: "sp-9", itemId: "item-b" })]
    });
    expect(supplierParts.map((e) => e.status)).toEqual(["added"]);
  });
});

describe("diffMethod — attributes", () => {
  it("reports one entry per changed attribute column", () => {
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: { name: "Widget", description: "old" },
      targetAttributes: { name: "Widget", description: "new" }
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("modified");
    expect(attributes[0].changedFields).toEqual({
      description: { before: "old", after: "new" }
    });
  });

  it("returns a single unchanged entry when no attribute differs", () => {
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: { name: "Widget", description: "same" },
      targetAttributes: { name: "Widget", description: "same" }
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("unchanged");
  });

  it("ignores audit/linkage columns in the attribute diff", () => {
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: { name: "Widget", id: "a", updatedAt: "t1" },
      targetAttributes: { name: "Widget", id: "b", updatedAt: "t2" }
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("unchanged");
  });

  it("surfaces the whole attribute set as added for a net-new item (New Part)", () => {
    const target = { name: "Widget", description: "brand new" };
    const { attributes } = diffMethod({
      ...EMPTY,
      baseAttributes: null,
      targetAttributes: target
    });
    expect(attributes).toHaveLength(1);
    expect(attributes[0].status).toBe("added");
    expect(attributes[0].before).toBeNull();
    expect(attributes[0].after).toEqual(target);
  });
});

// A read that did not answer says nothing about the item.

describe("resolveCreatedRefs", () => {
  // An approver ticks a new operation and leaves its new step: the step's
  // parent was a ref in the request, and is a committed row now.
  it("points a left row at the row an approval created", () => {
    const step: MethodChange = {
      op: "create",
      entity: "step",
      ref: "seam",
      parent: { ref: "op" },
      position: { after: { ref: "prep" } },
      fields: { name: "Seam" }
    } as MethodChange;

    expect(resolveCreatedRefs([step], { op: { lineageId: "lin_op" } })).toEqual(
      [
        {
          op: "create",
          entity: "step",
          ref: "seam",
          parent: { lineageId: "lin_op" },
          position: { after: { ref: "prep" } },
          fields: { name: "Seam" }
        }
      ]
    );
  });
});

describe("conflictField", () => {
  it("names a new order of a row as its place, as a move is named", () => {
    expect(conflictField("tool", "order")).toBe("position");
    expect(conflictField("material", "order")).toBe("position");
    expect(conflictField("step", "sortOrder")).toBe("position");
  });

  it("keeps any other field's name", () => {
    expect(conflictField("tool", "quantity")).toBe("quantity");
    expect(conflictField("operation", "description")).toBe("description");
  });
});

describe("isKitByItem", () => {
  it("makes a Make to Order line of a part flagged Loose Kit a kit", () => {
    expect(isKitByItem({ looseKit: true }, "Make to Order")).toBe(true);
  });

  it("leaves a line a choice when its part has no flag or it is not made to order", () => {
    expect(isKitByItem({ looseKit: false }, "Make to Order")).toBe(false);
    expect(isKitByItem({ looseKit: true }, "Pull from Inventory")).toBe(false);
    expect(isKitByItem(undefined, "Make to Order")).toBe(false);
  });
});
