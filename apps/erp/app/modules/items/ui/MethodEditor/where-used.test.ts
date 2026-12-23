// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { MethodDocument } from "../../items.utils";
import {
  addKitUse,
  buildModel,
  deleteRows,
  linkStep,
  setFields,
  setKitUseQuantity
} from "./state/model";
import { buildWhereUsed, cellDropKeys } from "./where-used";

const row = (id: string, values: Record<string, unknown>) => ({
  id,
  lineageId: `L-${id}`,
  ...values
});

const head: MethodDocument = {
  root: {
    type: "make",
    id: "mm",
    revisionRootId: "mm",
    revision: 1,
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
      row("op30", { order: 3, description: "Assemble", makeMethodId: "mm" }),
      row("op10", { order: 1, description: "Kit", makeMethodId: "mm" }),
      row("op20", { order: 2, description: "Join", makeMethodId: "mm" })
    ],
    step: [
      row("s20", { operationId: "op20", sortOrder: 1, name: "Fasten" }),
      row("s30", { operationId: "op30", sortOrder: 1, name: "Torque" })
    ],
    slide: [],
    parameter: [],
    tool: [
      row("t20", { operationId: "op20", toolId: "WRENCH", quantity: 1 }),
      row("t30", { operationId: "op30", toolId: "WRENCH", quantity: 1 })
    ],
    material: [
      row("kit", {
        makeMethodId: "mm",
        methodOperationId: "op10",
        itemId: "KIT-1",
        quantity: 1,
        kit: true,
        order: 1
      }),
      row("glue", {
        makeMethodId: "mm",
        methodOperationId: null,
        itemId: "GLUE",
        quantity: 2,
        order: 2
      })
    ]
  },
  toolSteps: [{ toolId: "t20", stepId: "s20" }],
  materialSteps: [],
  materialUses: [
    {
      id: "u20",
      kitMaterialId: "kit",
      itemId: "BOLT",
      stepId: "s20",
      quantity: 4
    },
    {
      id: "u30",
      kitMaterialId: "kit",
      itemId: "BOLT",
      stepId: "s30",
      quantity: 4
    }
  ],
  kitContents: new Map([["kit", new Map([["BOLT", 8]])]]),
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
};

const OP10 = "operation:L-op10";
const OP20 = "operation:L-op20";
const OP30 = "operation:L-op30";

const whereUsed = (edit?: (model: ReturnType<typeof buildModel>) => void) => {
  const model = buildModel(head);
  edit?.(model);
  return buildWhereUsed(model, head);
};

describe("buildWhereUsed", () => {
  it("orders the columns by operation and keeps parts on no operation", () => {
    const matrix = whereUsed();
    expect(matrix.operations.map((op) => op.key)).toEqual([OP10, OP20, OP30]);
    expect(matrix.hasNoOperation).toBe(true);
    const glue = matrix.rows.find((r) => r.itemId === "GLUE")!;
    expect(glue.cells.get(null)?.quantity).toBe(2);
  });

  it("numbers the columns as the routing does: operations that run together share a number", () => {
    expect(whereUsed().operations.map((op) => op.order)).toEqual([
      "1",
      "2",
      "3"
    ]);
    const together = whereUsed((m) =>
      setFields(m, OP30, { operationOrder: "With Previous" })
    );
    expect(together.operations.map((op) => op.order)).toEqual([
      "1",
      "2a",
      "2b"
    ]);
  });

  it("shows a kit part at each point of use and totals it at the quantity per kit", () => {
    const bolt = whereUsed().rows.find((r) => r.itemId === "BOLT")!;
    expect(bolt.via).toEqual({ kit: "material:L-kit", kitItemId: "KIT-1" });
    expect(bolt.cells.get(OP20)).toEqual({
      quantity: 4,
      steps: ["Fasten"],
      sources: []
    });
    expect(bolt.cells.get(OP30)?.steps).toEqual(["Torque"]);
    expect(bolt.total).toBe(8);
  });

  it("puts a kit's parts right after the kit, parts on no operation first", () => {
    expect(whereUsed().rows.map((r) => r.key)).toEqual([
      "material:GLUE",
      "material:KIT-1",
      "kit:material:L-kit:BOLT",
      "tool:WRENCH"
    ]);
  });

  it("gives one row per tool with a cell per operation and the steps that use it", () => {
    const wrench = whereUsed().rows.find((r) => r.key === "tool:WRENCH")!;
    expect(wrench.cells.get(OP20)?.steps).toEqual(["Fasten"]);
    expect(wrench.cells.get(OP30)?.steps).toEqual([]);
    expect(wrench.total).toBe(2);
  });

  it("follows the editor's unsaved links, names and quantities", () => {
    const wrench = whereUsed((m) => {
      linkStep(m, "step:L-s30", {
        entity: "toolStep",
        target: "tool:L-t30",
        quantity: null
      });
      setFields(m, "step:L-s30", { name: "Tighten" });
      setFields(m, "tool:L-t30", { quantity: 3 });
    }).rows.find((r) => r.key === "tool:WRENCH")!;
    expect(wrench.cells.get(OP30)).toEqual({
      quantity: 3,
      steps: ["Tighten"],
      sources: ["tool:L-t30"]
    });
    expect(wrench.total).toBe(4);
  });

  it("follows the editor's unsaved points of use", () => {
    const parts = whereUsed((m) => {
      setKitUseQuantity(m, "step:L-s30", "material:L-kit", "BOLT", 2);
      addKitUse(m, "step:L-s20", {
        kit: "material:L-kit",
        itemId: "NUT",
        quantity: 1
      });
    }).rows.filter((r) => r.via);
    expect(
      parts.map((r) => [
        r.itemId,
        r.total,
        [...r.cells].map(([k, c]) => [k, c.quantity])
      ])
    ).toEqual([
      [
        "BOLT",
        8,
        [
          [OP20, 4],
          [OP30, 2]
        ]
      ],
      ["NUT", null, [[OP20, 1]]]
    ]);
  });

  it("leaves deleted rows out", () => {
    const matrix = whereUsed((m) => deleteRows(m, ["material:L-glue"]));
    expect(matrix.rows.some((r) => r.itemId === "GLUE")).toBe(false);
    expect(matrix.hasNoOperation).toBe(false);
  });

  it("drops a kit part's point of use when its step is deleted", () => {
    const bolt = whereUsed((m) => deleteRows(m, ["step:L-s30"])).rows.find(
      (r) => r.itemId === "BOLT"
    )!;
    expect([...bolt.cells.keys()]).toEqual([OP20]);
  });
});

describe("cellDropKeys", () => {
  const wrench = () => whereUsed().rows.find((r) => r.key === "tool:WRENCH")!;

  it("moves each line the cell stands for", () => {
    expect(cellDropKeys(wrench().cells.get(OP20)!, OP20, OP10)).toEqual([
      "tool:L-t20"
    ]);
  });

  it("takes a part off every operation, but never a tool", () => {
    const kit = whereUsed().rows.find((r) => r.itemId === "KIT-1")!;
    expect(cellDropKeys(kit.cells.get(OP10)!, OP10, null)).toEqual([
      "material:L-kit"
    ]);
    expect(cellDropKeys(wrench().cells.get(OP20)!, OP20, null)).toEqual([]);
  });

  it("makes nothing for a drop on its own column or a kit part's use", () => {
    expect(cellDropKeys(wrench().cells.get(OP20)!, OP20, OP20)).toEqual([]);
    const bolt = whereUsed().rows.find((r) => r.itemId === "BOLT")!;
    expect(cellDropKeys(bolt.cells.get(OP20)!, OP20, OP30)).toEqual([]);
  });
});
