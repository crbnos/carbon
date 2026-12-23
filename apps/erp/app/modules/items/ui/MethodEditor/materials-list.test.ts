// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument, MethodRecorded } from "../../items.utils";
import {
  buildCorrectionMaterials,
  buildMaterialsList,
  kitUsesByOperation
} from "./materials-list";
import { buildModel, createRow, rowKey } from "./state/model";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

const op = (id: string, order: number, description: string) =>
  row(id, { order, description, operationOrder: "After Previous" });
const step = (id: string, operationId: string, sortOrder: number) =>
  row(id, { operationId, sortOrder, name: id });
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
const item = (itemTrackingType: string | null = null) => ({
  readableIdWithRevision: "",
  name: "",
  unitOfMeasureCode: "EA",
  itemTrackingType,
  looseKit: false
});

// FS-1000, a fidget spinner: 6 lines over 5 operations. The finger cap kit is
// made in the job at Op 3; its top cap is used there, its 2 bottom caps one at
// Op 4 and one at no step. The box names no operation.
const head: MethodDocument = {
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 1,
    status: "Draft",
    itemId: "FS-1000",
    readableId: "FS-1000",
    itemName: null,
    version: 2,
    itemType: "Part",
    scope: {}
  },
  rows: {
    operation: [
      op("op2", 2, "Press bearing and weights"),
      op("op1", 1, "Deburr and clean"),
      op("op3", 3, "Fit finger caps"),
      op("op4", 4, "Inspect"),
      op("op5", 5, "Ship")
    ],
    step: [
      step("s1", "op1", 1),
      step("s2a", "op2", 1),
      step("s2b", "op2", 2),
      step("s2c", "op2", 3),
      step("s3", "op3", 1),
      step("s4", "op4", 1)
    ],
    slide: [],
    parameter: [],
    tool: [],
    material: [
      line("body", "op1", "FS-1100", { methodType: "Make to Order" }),
      line("compound", "op2", "FS-3001", { itemType: "Consumable", order: 1 }),
      line("bearing", "op2", "FS-2002", {
        order: 2,
        storageUnitIds: { loc: "bin-7" }
      }),
      line("weight", "op2", "FS-2003", { quantity: 3, order: 3 }),
      line("kit", "op3", "FS-1200", { methodType: "Make to Order", kit: true }),
      line("box", null, "FS-3002", { itemType: "Consumable" })
    ]
  },
  toolSteps: [],
  materialSteps: [
    { materialId: "compound", stepId: "s2a", quantity: null },
    { materialId: "bearing", stepId: "s2b", quantity: null },
    { materialId: "weight", stepId: "s2c", quantity: 3 }
  ],
  materialUses: [
    {
      id: "u3",
      kitMaterialId: "kit",
      itemId: "FS-2004",
      stepId: "s3",
      quantity: 1
    },
    {
      id: "u4",
      kitMaterialId: "kit",
      itemId: "FS-2005",
      stepId: "s4",
      quantity: 1
    }
  ],
  kitContents: new Map([
    [
      "kit",
      new Map([
        ["FS-2004", 1],
        ["FS-2005", 2]
      ])
    ]
  ]),
  corrections: [],
  rework: [],
  childMethods: { body: "mm_body" },
  labels: {
    items: { "FS-2002": item("Batch"), "FS-3001": item("Non-Inventory") },
    processes: {},
    workCenters: {},
    procedures: {},
    supplierProcesses: {},
    storageUnits: {}
  }
};

const OP1 = "operation:L-op1";
const OP2 = "operation:L-op2";
const OP3 = "operation:L-op3";
const OP4 = "operation:L-op4";

const list = (
  edit?: (model: ReturnType<typeof buildModel>) => void,
  doc: MethodDocument = head,
  recorded?: MethodRecorded
) => {
  const model = buildModel(doc);
  edit?.(model);
  return buildMaterialsList(model, doc, recorded);
};
const rowOf = (groups: ReturnType<typeof list>, itemId: string) =>
  groups.flatMap((g) => g.rows).find((r) => r.itemId === itemId)!;

describe("kitUsesByOperation", () => {
  it("lists under each operation the kit parts its steps take", () => {
    const uses = kitUsesByOperation(list());
    expect(
      [...uses].map(([operation, at]) => [
        operation,
        at.map((u) => [u.itemId, u.kitItemId, u.step, u.quantity])
      ])
    ).toEqual([
      ["operation:L-op3", [["FS-2004", "FS-1200", "step:L-s3", 1]]],
      ["operation:L-op4", [["FS-2005", "FS-1200", "step:L-s4", 1]]]
    ]);
  });
});

describe("buildMaterialsList", () => {
  it("groups lines by the operation that consumes them in routing order, a line with no operation under the first", () => {
    const groups = list();
    expect(
      groups.map((g) => [
        g.operation,
        g.label,
        g.name,
        g.rows.map((r) => r.itemId)
      ])
    ).toEqual([
      [OP1, "1", "Deburr and clean", ["FS-1100", "FS-3002"]],
      [
        OP2,
        "2",
        "Press bearing and weights",
        ["FS-3001", "FS-2002", "FS-2003"]
      ],
      [OP3, "3", "Fit finger caps", ["FS-1200"]],
      // Op 4 holds only a kit part's point of use; Op 5 consumes nothing.
      [OP4, "4", "Inspect", []]
    ]);
    expect(rowOf(groups, "FS-3002").consumption).toEqual({
      source: { type: "pick", storageUnitIds: [] },
      tracking: "Inventory",
      consumption: { type: "backflush" },
      at: { operationId: OP1, byDefault: true }
    });
    // A Make to Order line opens its own method; a picked line opens none.
    expect(rowOf(groups, "FS-1100").childMethodId).toBe("mm_body");
    expect(rowOf(groups, "FS-3002").childMethodId).toBeNull();
  });

  it("gives each line its consumption by its item's tracking and the steps that take it", () => {
    const groups = list();
    expect(rowOf(groups, "FS-2002")).toEqual({
      key: "material:L-bearing",
      itemId: "FS-2002",
      quantity: 1,
      unit: "EA",
      consumption: {
        source: { type: "pick", storageUnitIds: ["bin-7"] },
        tracking: "Batch",
        consumption: { type: "scan" },
        at: { operationId: OP2, byDefault: false }
      },
      steps: [{ step: "step:L-s2b", number: 2, quantity: null }],
      kitParts: null,
      childMethodId: null,
      issued: null,
      off: false
    });
    expect(rowOf(groups, "FS-3001").consumption.consumption).toEqual({
      type: "noStock"
    });
    expect(rowOf(groups, "FS-2003").steps).toEqual([
      { step: "step:L-s2c", number: 3, quantity: 3 }
    ]);
  });

  it("lists a kit's parts with their points of use and what is placed at no step", () => {
    const kit = rowOf(list(), "FS-1200");
    expect(kit.consumption.source).toEqual({
      type: "make",
      issuesPartsHere: true
    });
    expect(kit.kitParts).toEqual([
      {
        itemId: "FS-2004",
        perKit: 1,
        uses: [{ step: "step:L-s3", operation: OP3, quantity: 1 }],
        unplaced: 0
      },
      {
        itemId: "FS-2005",
        perKit: 2,
        uses: [{ step: "step:L-s4", operation: OP4, quantity: 1 }],
        unplaced: 1
      }
    ]);
  });

  it("on a job, gives each line what was issued against its estimate and the lots consumed", () => {
    const job: MethodDocument = {
      ...head,
      root: { ...head.root, type: "job", scope: { jobId: "job" } },
      rows: {
        ...head.rows,
        material: head.rows.material.map(({ methodOperationId, ...rest }) => ({
          ...rest,
          jobOperationId: methodOperationId,
          estimatedQuantity: Number(rest.quantity) * 3
        }))
      }
    };
    const groups = list(undefined, job, {
      operationIdsWithEvents: new Set(),
      stepIdsWithRecords: new Set(),
      materialIssued: new Map([["bearing", 2]]),
      trackedIssued: new Map([
        ["bearing", [{ readableId: "LOT-7", quantity: 2 }]]
      ])
    });
    expect(rowOf(groups, "FS-2002").issued).toEqual({
      quantity: 2,
      required: 3,
      tracked: [{ readableId: "LOT-7", quantity: 2 }]
    });
    expect(rowOf(groups, "FS-2003").issued).toEqual({
      quantity: 0,
      required: 9,
      tracked: []
    });
  });
});

describe("buildCorrectionMaterials", () => {
  it("lists each correction's own parts under its number and name, drafts included, and none of the routing's", () => {
    const d: MethodDocument = {
      ...head,
      correctionRows: { correction: [], correctionTrigger: [] }
    };
    const model = buildModel(d);
    createRow(
      model,
      {
        entity: "correction",
        parent: null,
        fields: { name: "Regrind", returnTo: "Re-inspect", order: 1 }
      },
      "c1"
    );
    const correction = rowKey("correction", "c1");
    createRow(
      model,
      {
        entity: "operation",
        parent: correction,
        fields: { description: "Grind" }
      },
      "o1"
    );
    createRow(
      model,
      {
        entity: "material",
        parent: rowKey("operation", "o1", correction),
        fields: { itemId: "FS-9009", quantity: 2 }
      },
      "m1"
    );
    const corrections = buildCorrectionMaterials(model, d);
    expect(
      corrections.map((c) => [
        c.correction,
        c.number,
        c.name,
        c.groups.map((g) => [g.operation, g.label, g.rows.map((r) => r.itemId)])
      ])
    ).toEqual([
      [correction, 1, "Regrind", [["operation:c1/o1", "1", ["FS-9009"]]]]
    ]);
    expect(
      buildMaterialsList(model, d)
        .flatMap((g) => g.rows)
        .map((r) => r.itemId)
    ).not.toContain("FS-9009");
  });
});
